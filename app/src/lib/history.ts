// ============================================================
// 撤销 / 重做：纯逻辑部分（快照、入栈、连续输入合并、栈的推进）。
//
// 用「文档快照」而不是记录逆操作：所有编辑都是不可变更新（改段落就换一个新对象），
// 所以一份快照 = 标题 + 段落数组的浅拷贝，没改过的段落对象在快照之间共享，
// 100 步历史的内存增量只有真正改动过的那几段文本。
//
// 边界：
// - 只覆盖「正在编辑的这篇文档」：新建/导入/删除文档、切换标签不在撤销范围内；
// - 历史只存在内存里，刷新页面后从零开始（持久化收益低、隐私风险高，见 README 已知限制）。
// ============================================================

import type { Doc, DocSnapshot, EditHistory, ID } from '../types'

/** 最多保留多少步。快照共享未修改的段落对象，真正的内存增量只有改动的文本。 */
export const HISTORY_LIMIT = 100

/**
 * 连续输入的合并窗口（ms）：同一个段落里这段时间内的连续改动算一步撤销。
 * 太短会让每敲一个字都变成一步（手机上撤销要点几十下），太长会把停笔后又写的一大段并成一步。
 */
export const HISTORY_COALESCE_MS = 700

export function emptyHistory(): EditHistory {
  return { past: [], future: [] }
}

/**
 * 栈深裁剪的两个方向。两个栈的「老」不在同一端：
 * - past 栈顶在末尾，超限要从开头丢（丢最老的一步撤销）；
 * - future 栈顶在开头，超限要从末尾丢（丢最老的一步重做）。
 * 方向搞反会先丢掉栈顶，撤销/重做直接错位（本轮测试抓到过）。
 */
function capPast<T>(list: T[]): T[] {
  return list.length > HISTORY_LIMIT ? list.slice(list.length - HISTORY_LIMIT) : list
}

function capFuture<T>(list: T[]): T[] {
  return list.length > HISTORY_LIMIT ? list.slice(0, HISTORY_LIMIT) : list
}

/**
 * 当前状态的快照。
 * 段落数组必须复制一份（之后整个数组会被替换），段落对象直接共享：
 * 更新逻辑都是「替换段落对象」而不是原地改，所以快照不会被后续编辑污染。
 */
export function snapshotOf(doc: Doc, activeParagraphId: ID | null): DocSnapshot {
  return { doc: { ...doc, paragraphs: doc.paragraphs.slice() }, activeParagraphId }
}

/** 记一步历史。新操作会清空重做栈；超过上限丢掉最老的一条。 */
export function pushSnapshot(history: EditHistory, snap: DocSnapshot): EditHistory {
  return { past: capPast([...history.past, snap]), future: [] }
}

/** 最近一次历史操作的合并键（存在 store 里，便于切换文档时复位） */
export interface CaptureMeta {
  docId: ID
  /** 合并粒度：段落 id / 'title' / 结构操作 */
  key: string
  kind: 'text' | 'structural'
  at: number
}

/**
 * 这次改动能不能并进上一条历史。
 * 只有「同一个文档、同一个输入目标、同一类文本改动、间隔在窗口内」才合并；
 * 结构操作（切段/合并/接受 AI 结果）永远单独成一步。
 */
export function shouldCoalesce(prev: CaptureMeta | null, next: CaptureMeta): boolean {
  if (!prev) return false
  if (next.kind !== 'text' || prev.kind !== 'text') return false
  if (prev.docId !== next.docId || prev.key !== next.key) return false
  // 要求非负：系统时间被校时/用户改表回拨时，差值会变负数，不能趁机把两段无关输入并成一步
  return next.at >= prev.at && next.at - prev.at < HISTORY_COALESCE_MS
}

/** 取一步撤销；没有可撤销的返回 null。撤销掉的状态转进 future 栈顶。 */
export function undoStep(
  history: EditHistory,
  current: DocSnapshot,
): { applied: DocSnapshot; history: EditHistory } | null {
  if (history.past.length === 0) return null
  const past = history.past.slice()
  const applied = past.pop() as DocSnapshot
  const future = capFuture([current, ...history.future])
  return { applied, history: { past, future } }
}

/** 取一步重做；没有可重做的返回 null。重做掉的状态压回 past 栈顶。 */
export function redoStep(
  history: EditHistory,
  current: DocSnapshot,
): { applied: DocSnapshot; history: EditHistory } | null {
  if (history.future.length === 0) return null
  const [applied, ...rest] = history.future
  return { applied, history: { past: capPast([...history.past, current]), future: rest } }
}
