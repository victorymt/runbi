// ============================================================
// 大纲的纯逻辑层：清洗、增删改、层级约束、正文指纹、派生状态。
//
// 全部纯函数、不碰 IndexedDB / fetch / 状态管理，方便在 Node 里直接测
// （scripts/test-lib.mjs）。store 只负责把结果写回。
//
// 核心设计（详见 01-大纲功能需求.md）：
// 1. 大纲是正文的「结构契约」：改大纲要标正文待同步，改正文要标大纲可能过期，
//    任何一方都不自动覆盖另一方。
// 2. 节点 ↔ 正文是多对多映射（一个节点覆盖若干段落）。
// 3. 「草稿 / 待同步 / 未写 / 游离」这些状态**派生计算**，不落盘 —— 否则撤销、
//    删段之后标记会残留。
// ============================================================

import type { ID, OutlineNode, Paragraph, StoredOutline } from '../types.ts'
import { newId } from './paragraphs.ts'

/** 层级上限：章 / 节 / 条。手机上 4 级缩进后基本不可读 */
export const OUTLINE_MAX_LEVEL = 3

/**
 * 每深一级的缩进步长（px）。组件把它写成 CSS 变量 --outline-indent，
 * 样式侧的 padding-left 与拖拽热区都用这个变量，避免同一个数字在两处各写一份。
 */
export const OUTLINE_INDENT_PX = 18
/** 节点标题长度上限（与动作按钮同一量级） */
export const OUTLINE_TITLE_MAX = 60
/** 节点要点长度上限 */
export const OUTLINE_NOTE_MAX = 500
/** 单次提取最多接受多少个节点：防止模型返回几百条把 UI 和预算拖爆 */
export const OUTLINE_MAX_NODES = 200

export function emptyOutline(): StoredOutline {
  return { version: 1, nodes: [], sourceSig: '', extractedAt: 0, adopted: false }
}

export function createOutlineNode(init?: Partial<OutlineNode>): OutlineNode {
  return {
    id: init?.id?.trim() || `ol-${newId()}`,
    title: (init?.title ?? '').trim().slice(0, OUTLINE_TITLE_MAX) || '新条目',
    level: clampLevel(init?.level),
    paragraphIds: cleanIds(init?.paragraphIds),
    note: (init?.note ?? '').trim().slice(0, OUTLINE_NOTE_MAX) || undefined,
    editedAt: init?.editedAt,
  }
}

/** 层级夹到 [1, OUTLINE_MAX_LEVEL]；非整数按 1 处理 */
export function clampLevel(level: unknown): number {
  if (typeof level !== 'number' || !Number.isInteger(level)) return 1
  return Math.min(OUTLINE_MAX_LEVEL, Math.max(1, level))
}

function cleanIds(raw: unknown): ID[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * 正文指纹：判断「提取之后正文有没有变」。
 *
 * 必须是廉价的（不能每次编辑都拼全文做 hash）：这里只做整数与短字符串运算。
 * 允许漏报——只改中间某段的个别字可能不触发过期提示，大纲本来就是粗粒度的。
 */
export function sourceSignature(paragraphs: Paragraph[]): string {
  if (!paragraphs.length) return '0:'
  const lengths = paragraphs.map((p) => (p.text ?? '').length).join(',')
  // 只对首段头部切片按码点取前 20 字：避免万字正文全篇 Array.from 分配，同时不劈断代理对
  const head = Array.from((paragraphs[0]?.text ?? '').slice(0, 40)).slice(0, 20).join('')
  return `${paragraphs.length}:${lengths}:${head}`
}

/**
 * 大纲的轻量指纹：只含「结构 + 标题」，不含正文。
 * 用来判断检查结论是否还配得上当前大纲（改个标题就算变），O(n) 只做字符串拼接。
 */
export function outlineSignature(nodes: OutlineNode[]): string {
  return nodes.map((n) => `${n.level}:${n.title}`).join('|')
}

/** 大纲是否需要提示「正文已变」 */
export function isOutlineStale(outline: StoredOutline, paragraphs: Paragraph[]): boolean {
  if (!outline.nodes.length) return false
  return outline.sourceSig !== sourceSignature(paragraphs)
}

// ============================================================
// 清洗：把 IndexedDB / 模型返回的脏数据洗干净
// ============================================================

/**
 * 把外部数据（持久化读回 / 模型返回）清洗成合法的大纲节点数组。
 * 坏数据直接丢，绝不抛错；层级不合法就夹到 [1,3]。
 */
export function normalizeOutlineNodes(raw: unknown): OutlineNode[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: OutlineNode[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Partial<OutlineNode>
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `ol-${newId()}`
    if (seen.has(id)) continue
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, OUTLINE_TITLE_MAX) : ''
    // 标题是大纲唯一的必需内容：空的没意义，丢掉
    if (!title) continue
    seen.add(id)
    out.push({
      id,
      title,
      level: clampLevel(r.level),
      paragraphIds: cleanIds(r.paragraphIds),
      note: typeof r.note === 'string' && r.note.trim() ? r.note.trim().slice(0, OUTLINE_NOTE_MAX) : undefined,
      editedAt: typeof r.editedAt === 'number' && Number.isFinite(r.editedAt) ? r.editedAt : undefined,
    })
    if (out.length >= OUTLINE_MAX_NODES) break
  }
  return normalizeLevels(out)
}

/**
 * 规范化层级跳跃：模型或手工数据可能从 level 1 直接跳到 level 3（中间没有 2），
 * 渲染时会看起来像丢了父级。这里把跳跃压平，保证「每个 level N 之前一定有 level N-1」。
 */
export function normalizeLevels(nodes: OutlineNode[]): OutlineNode[] {
  const out: OutlineNode[] = []
  for (const node of nodes) {
    const prevLevel = out.length ? out[out.length - 1].level : 0
    // 第一个节点必须从 1 起；之后最多比前一个深一级
    const maxAllowed = out.length ? Math.min(OUTLINE_MAX_LEVEL, prevLevel + 1) : 1
    const level = Math.min(node.level, maxAllowed)
    out.push(level === node.level ? node : { ...node, level })
  }
  return out
}

export function normalizeStoredOutline(raw: unknown): StoredOutline {
  if (!raw || typeof raw !== 'object') return emptyOutline()
  const r = raw as Partial<StoredOutline>
  const nodes = normalizeOutlineNodes(r.nodes)
  const prev = r.previous
  return {
    version: 1,
    nodes,
    sourceSig: typeof r.sourceSig === 'string' ? r.sourceSig : '',
    extractedAt: typeof r.extractedAt === 'number' && Number.isFinite(r.extractedAt) ? r.extractedAt : 0,
    // 没有节点就不算「已采纳」，否则空大纲会挂着一个无意义的采纳态
    adopted: nodes.length > 0 && r.adopted === true,
    clippedParagraphIds: Array.isArray(r.clippedParagraphIds) ? cleanIds(r.clippedParagraphIds) : undefined,
    previous:
      prev && typeof prev === 'object'
        ? {
            nodes: normalizeOutlineNodes((prev as { nodes?: unknown }).nodes),
            sourceSig: typeof (prev as { sourceSig?: unknown }).sourceSig === 'string' ? ((prev as { sourceSig: string }).sourceSig) : '',
            extractedAt:
              typeof (prev as { extractedAt?: unknown }).extractedAt === 'number'
                ? ((prev as { extractedAt: number }).extractedAt)
                : 0,
            adopted: (prev as { adopted?: unknown }).adopted === true,
            clippedParagraphIds: Array.isArray(prev.clippedParagraphIds) ? cleanIds(prev.clippedParagraphIds) : undefined,
          }
        : undefined,
  }
}

// ============================================================
// 增删改与层级调整
// ============================================================

/**
 * 新增节点：插在 fromIndex 之后（同级），或追加到末尾。
 * 新节点继承插入位置的层级，避免用户刚加完就看到一个层级跳变。
 */
export function insertNode(
  nodes: OutlineNode[],
  init: Partial<OutlineNode>,
  afterIndex?: number,
): OutlineNode[] {
  const anchorIndex =
    typeof afterIndex === 'number' && afterIndex >= 0 && afterIndex < nodes.length ? afterIndex : null
  // 没指定插入点时「锚点」是最后一个节点：在末尾追加应该和它同级
  // （跟在第 1.2 节后面再加一条，用户想要的是「又一个 1.x」，不是跳回一级）
  const fallback = nodes.length ? nodes[nodes.length - 1] : null
  const anchor = anchorIndex === null ? fallback : nodes[anchorIndex]
  const node = createOutlineNode({
    ...init,
    level: init.level ?? anchor?.level ?? 1,
  })
  const out = nodes.slice()
  const at = anchorIndex === null ? nodes.length : anchorIndex + 1
  out.splice(at, 0, node)
  return normalizeLevels(out)
}

/**
 * 删除节点：**连同它的子树一起删**（与 countWithDescendants 的语义一致）。
 *
 * 只删根节点会留下没有父级的子节点，破坏「level N 之前必有 level N-1」的不变量，
 * 后续 countWithDescendants / changeLevel / 缩进渲染都会算错。
 * 注意：只删大纲节点，绝不连带删正文（正文由用户决定）。
 */
export function removeNode(nodes: OutlineNode[], id: ID): OutlineNode[] {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return nodes
  const level = nodes[index].level
  let end = index + 1
  while (end < nodes.length && nodes[end].level > level) end += 1
  return normalizeLevels([...nodes.slice(0, index), ...nodes.slice(end)])
}

/** 只删单个节点并把它后面的子节点整体上提一级（用于「删掉这一层但保留内容」的场景） */
export function removeNodeKeepChildren(nodes: OutlineNode[], id: ID): OutlineNode[] {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return nodes
  const { end } = subtreeRange(nodes, index)
  const out = nodes.filter((_, i) => i !== index)
  // 原子树整体升一级，接替被删节点的位置
  for (let i = index; i < end - 1; i++) {
    const current = out[i]
    if (current) out[i] = { ...current, level: clampLevel(current.level - 1) }
  }
  return normalizeLevels(out)
}

/** 计算某节点「连同子节点」一共会删掉多少个（用于删除确认文案） */
export function countWithDescendants(nodes: OutlineNode[], id: ID): number {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return 0
  return subtreeRange(nodes, index).end - index
}

/** 改标题 / 要点：会刷新 editedAt（这是「待同步」判定的依据） */
export function updateNode(
  nodes: OutlineNode[],
  id: ID,
  patch: { title?: string; note?: string },
  now: number,
): OutlineNode[] {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return nodes
  const node = nodes[index]
  let title = node.title
  if (typeof patch.title === 'string') {
    const trimmed = patch.title.trim().slice(0, OUTLINE_TITLE_MAX)
    // 空标题不接受：标题是大纲的唯一必需内容
    if (!trimmed) return nodes
    title = trimmed
  }
  let note = node.note
  if (typeof patch.note === 'string') {
    const trimmed = patch.note.trim().slice(0, OUTLINE_NOTE_MAX)
    note = trimmed || undefined
  }
  if (title === node.title && note === node.note) return nodes
  return nodes.map((n) => (n.id === id ? { ...n, title, note, editedAt: now } : n))
}

/** 判断某个目标层级放在 index 位置是否合法：T>=2 时前面必须有一个 T-1 级的节点当父级 */
function canPlaceAt(nodes: OutlineNode[], index: number, targetLevel: number): boolean {
  if (targetLevel < 1 || targetLevel > OUTLINE_MAX_LEVEL) return false
  if (targetLevel === 1) return true
  for (let i = 0; i < index; i++) {
    if (nodes[i].level === targetLevel - 1) return true
  }
  return false
}

/**
 * 这个节点能不能升 / 降一级。
 *
 * changeLevel 与 UI 的按钮置灰共用这一份判定 —— 之前在组件里重写了一遍规则，
 * 漏掉「子树整体位移后会超上限」这条，导致按钮可点但点了完全没反应。
 */
export function canChangeLevel(nodes: OutlineNode[], id: ID, delta: -1 | 1): boolean {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return false
  const node = nodes[index]
  const target = node.level + delta
  if (!canPlaceAt(nodes, index, target)) return false
  const { end } = subtreeRange(nodes, index)
  const shift = target - node.level
  // 位移后子树会超出层级上限：整体拒绝（与「到边界不动」同一语义）
  for (let i = index + 1; i < end; i++) {
    if (nodes[i].level + shift > OUTLINE_MAX_LEVEL) return false
  }
  return true
}

/**
 * 升 / 降级。
 *
 * 关键语义：**带着子树一起动**。把一节从 2 级升到 1 级时，它下面的 3 级条目会跟着变成 2 级，
 * 否则会出现「3 级条目的父级还是原来那个 1 级节点」这种错乱结构。
 * 所以位移是按整棵子树统一算的，改完再跑一次 normalizeLevels 把树压平。
 *
 * 到边界（已在 1 级还想升、没有可当父级的前置节点、子树位移会超上限）时原样返回同一引用，
 * 调用方据此跳过写盘。判定见 canChangeLevel。
 */
export function changeLevel(nodes: OutlineNode[], id: ID, delta: -1 | 1, now: number): OutlineNode[] {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return nodes
  if (!canChangeLevel(nodes, id, delta)) return nodes
  const node = nodes[index]
  const target = node.level + delta
  const { end } = subtreeRange(nodes, index)

  // 整棵子树统一位移（保持相对深度），而不是只改根节点再压平 ——
  // 后者会把子节点按「逐级 +1」重新压平，结构被压扁。
  const shift = target - node.level
  const changed = nodes.map((n, i) => {
    if (i === index) return { ...n, level: target, editedAt: now }
    if (i > index && i < end) {
      return { ...n, level: n.level + shift }
    }
    return n
  })
  return normalizeLevels(changed)
}

/**
 * 移动节点到新下标（同级排序用；不改变层级、不重排正文）。
 *
 * **连同子树一起搬**：只搬根节点会让子节点留在原地挂到别的父级下面。
 * 落点越界会被夹到合法范围；搬完统一压平层级，避免出现「数组开头就是一个二级节点」。
 */
export function moveNode(nodes: OutlineNode[], id: ID, toIndex: number): OutlineNode[] {
  const from = nodes.findIndex((n) => n.id === id)
  if (from < 0) return nodes
  const { end } = subtreeRange(nodes, from)
  const block = nodes.slice(from, end)
  const rest = [...nodes.slice(0, from), ...nodes.slice(end)]
  // 目标下标按「移走之后」的数组算（与拖拽落点语义一致）
  const target = Math.max(0, Math.min(rest.length, toIndex))
  if (from === target) return nodes
  const out = [...rest.slice(0, target), ...block, ...rest.slice(target)]
  return normalizeLevels(out)
}

/**
 * 节点子树的范围 [start, end)：包含它自己和所有比它深的后续节点。
 * 删除 / 移动 / 升降级都要按这个范围整块处理，只改根节点会留下结构错乱的孤儿。
 */
export function subtreeRange(nodes: OutlineNode[], index: number): { start: number; end: number } {
  if (index < 0 || index >= nodes.length) return { start: index, end: index }
  const level = nodes[index].level
  let end = index + 1
  while (end < nodes.length && nodes[end].level > level) end += 1
  return { start: index, end }
}

/**
 * 同级兄弟的区间 [start, end)：所有这些节点的层级都 >= 目标层级。
 *
 * 注意区间里既有同级兄弟（== level），也有它们的子孙（> level）—— 后者属于「区间内」，
 * 因为一个兄弟连同它的整棵子树在数组里是连续的一段。
 */
export function siblingRange(nodes: OutlineNode[], id: ID): { start: number; end: number; level: number } | null {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return null
  const level = nodes[index].level
  let start = index
  while (start > 0 && nodes[start - 1].level >= level) start -= 1
  // 同级区间向右延伸到下一个更浅的节点之前；复用子树边界的那套扫描口径
  let end = subtreeRange(nodes, index).end
  while (end < nodes.length && nodes[end].level >= level) end = subtreeRange(nodes, end).end
  return { start, end, level }
}

/** 区间内所有同级兄弟的起始下标（可以插在它们前面的位置），外加末尾的 end */
export function siblingAnchors(nodes: OutlineNode[], id: ID): number[] {
  const range = siblingRange(nodes, id)
  if (!range) return []
  const anchors: number[] = []
  for (let i = range.start; i < range.end; i++) {
    if (nodes[i].level === range.level) anchors.push(i)
  }
  anchors.push(range.end)
  return anchors
}

/**
 * 把「同级内拖拽」的落点吸附到最近的合法插入位置，返回 moveNode 需要的前缀下标。
 *
 * 为什么必须吸附而不是直接用落点：把二级条目丢到「另一个兄弟的子树中间」会被
 * normalizeLevels 静默改写成「成了那个兄弟的子节点」—— 用户以为在排序，实际改了父子关系。
 * 所以落点只在同级锚点里选最近的；跨级拖动一律被夹回同一父级下。
 *
 * @param dropTo useDragSort 给的落点（「移走一个元素后」的数组下标，与 moveNode 的 toIndex 同一语义）
 * @returns 可直接传给 moveNode 的下标；返 null 表示不该移动（同级只有它自己 / 落回原位）
 */
export function siblingDropTarget(nodes: OutlineNode[], id: ID, dropTo: number): number | null {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return null
  const { start: blockStart, end: blockEnd } = subtreeRange(nodes, index)
  const blockLen = blockEnd - blockStart
  const anchors = siblingAnchors(nodes, id)
  // 只剩自己一个兄弟：没有可排序的对象，拖拽直接不生效
  // （anchors = 兄弟数 + 1，所以 <= 2 就是没有第二个兄弟；直接复用上面算好的结果，别再扫一遍）
  if (anchors.length <= 2) return null

  // 落点是「移走一个元素」语义，先还原成原数组里的插入锚点
  const anchor = dropTo <= index ? dropTo : dropTo + 1

  // 等距时按拖动方向取：向下拖要落到「跨过的那个兄弟的整棵子树之后」，
  // 否则两个候选等距时会永远取靠前的那个，结果等于原位、拖拽静默失效
  // （落点线画了但什么都没发生）。
  const preferLater = anchor > index
  let best = anchors[0]
  for (const candidate of anchors) {
    const distance = Math.abs(candidate - anchor)
    const bestDistance = Math.abs(best - anchor)
    if (distance < bestDistance || (preferLater && distance === bestDistance)) best = candidate
  }
  // 插回原位：不产生新数组，也不写盘
  if (best === index) return null
  return best < index ? best : best - blockLen
}

/**
 * 这个节点能不能参与同级拖拽排序。
 * 只有它自己一个同级时拖了也没有意义（不论拖多远都夹回原位），UI 直接把手柄置灰。
 */
export function canReorder(nodes: OutlineNode[], id: ID): boolean {
  // anchors = 兄弟数 + 1（末尾那个锚点），所以 > 2 才表示至少有第二个兄弟
  return siblingAnchors(nodes, id).length > 2
}

/**
 * 注入用的大纲文本：带层级编号（1 / 1.1 / 1.1.1），只保留到 maxLevel。
 *
 * 编号比纯缩进更好用：模型可以直接引用「1.2 节」，用户也能在 prompt 预览里对上。
 * 返回 droppedLevels，让调用方把「省略了第几层」如实告诉用户。
 */
export function outlineToContextText(
  nodes: OutlineNode[],
  maxLevel: number = OUTLINE_MAX_LEVEL,
  opts: { includeNotes?: boolean } = {},
): { text: string; droppedLevels: number[] } {
  const numbers = outlineNumbers(nodes)
  const lines: string[] = []
  const dropped = new Set<number>()
  for (const [index, node] of nodes.entries()) {
    if (node.level > maxLevel) {
      dropped.add(node.level)
      continue
    }
    const path = numbers[index]
    const indent = '  '.repeat(node.level - 1)
    lines.push(`${indent}${path} ${node.title}`)
    if (opts.includeNotes !== false && node.note) lines.push(`${indent}    · ${node.note}`)
  }
  return { text: lines.join('\n'), droppedLevels: [...dropped].sort((a, b) => a - b) }
}

export function outlineNumbers(nodes: OutlineNode[]): string[] {
  const counters: number[] = []
  return nodes.map(({ level }) => {
    counters[level - 1] = (counters[level - 1] ?? 0) + 1
    counters.length = level
    return counters.join('.')
  })
}

/** 覆盖检查独立于模型，采纳和手工修改之后也能重新计算。 */
export function outlineCoverage(nodes: OutlineNode[], paragraphs: Paragraph[]) {
  const nonblank = new Set(paragraphs.filter((p) => (p.text ?? '').trim()).map((p) => p.id))
  const order = new Map([...nonblank].map((id, i) => [id, i]))
  const lastStart = new Map<number, number>()
  let gaps = 0
  let outOfOrder = 0
  const existing = new Set(paragraphs.map((p) => p.id))
  const mapped = new Set<ID>()
  const byLevel = new Map<number, Set<ID>>()
  const overlaps = new Set<ID>()
  const empty: OutlineNode[] = []
  const missingParents = new Set<string>()
  const parents: Set<ID>[] = []
  for (const node of nodes) {
    const covered = new Set(node.paragraphIds.filter((id) => nonblank.has(id)))
    if (!node.paragraphIds.some((id) => existing.has(id))) empty.push(node)
    const peers = byLevel.get(node.level) ?? new Set<ID>()
    let first = Infinity
    let last = -1
    let reversed = false
    parents.length = node.level - 1
    for (const id of covered) {
      const pos = order.get(id)!
      if (pos < last) reversed = true
      first = Math.min(first, pos)
      last = Math.max(last, pos)
      mapped.add(id)
      if (peers.has(id)) overlaps.add(id)
      peers.add(id)
      if (parents.some((parent) => !parent.has(id))) missingParents.add(node.id)
    }
    if (covered.size && last - first + 1 !== covered.size) gaps++
    if (reversed || first < (lastStart.get(node.level) ?? -1)) outOfOrder++
    if (covered.size) lastStart.set(node.level, first)
    byLevel.set(node.level, peers)
    parents.push(covered)
  }
  return {
    total: nonblank.size,
    mapped: mapped.size,
    missing: paragraphs.flatMap((p, i) => nonblank.has(p.id) && !mapped.has(p.id) ? [i + 1] : []),
    overlaps: overlaps.size,
    missingParents: missingParents.size,
    gaps,
    outOfOrder,
    empty,
  }
}

/** 仅替换一个一级章节。新插入的段落随相邻正文送出，前提是它们未归到其他章节。 */
export function outlineChapterScope(nodes: OutlineNode[], paragraphs: Paragraph[], activeId: ID | null) {
  const index = paragraphIndex(paragraphs)
  const position = activeId ? index.get(activeId) : undefined
  if (position === undefined) return null
  for (let start = 0; start < nodes.length;) {
    const { end } = subtreeRange(nodes, start)
    const chapter = nodes.slice(start, end)
    const ids = mappedParagraphIds(chapter)
    let from = Infinity
    let to = -1
    for (const id of ids) {
      const pos = index.get(id)
      if (pos === undefined) continue
      from = Math.min(from, pos)
      to = Math.max(to, pos)
    }
    if (position >= from && position <= to) {
      const body = paragraphs.slice(from, to + 1)
      const outside = mappedParagraphIds([...nodes.slice(0, start), ...nodes.slice(end)])
      if (body.some((p) => outside.has(p.id))) return null
      return { start, end, title: nodes[start].title, paragraphs: body }
    }
    start = end
  }
  return null
}

/** 优先用相同映射识别改名，再用同名识别范围调整。重复标题依序配对。 */
export function outlineChanges(before: OutlineNode[], after: OutlineNode[]) {
  const remaining = new Set(before)
  const matches = new Map<OutlineNode, OutlineNode>()
  const sameIds = (a: OutlineNode, b: OutlineNode) =>
    a.paragraphIds.length === b.paragraphIds.length && a.paragraphIds.every((id, i) => b.paragraphIds[i] === id)
  const match = (compare: (a: OutlineNode, b: OutlineNode) => boolean) => {
    for (const node of after) {
      if (matches.has(node)) continue
      const previous = [...remaining].find((old) => compare(old, node))
      if (!previous) continue
      remaining.delete(previous)
      matches.set(node, previous)
    }
  }
  match((a, b) => a.id === b.id)
  match((a, b) => a.title === b.title && sameIds(a, b))
  match((a, b) => a.level === b.level && a.paragraphIds.length > 0 && sameIds(a, b))
  match((a, b) => a.title === b.title)
  const matchedBefore = before.filter((node) => !remaining.has(node))
  const matchedAfter = after.filter((node) => matches.has(node))
  return {
    added: after.filter((node) => !matches.has(node)),
    removed: [...remaining],
    changed: matchedAfter.flatMap((node, index) => {
      const previous = matches.get(node)!
      const changes: string[] = []
      if (matchedBefore[index] !== previous) changes.push('顺序调整')
      if (node.title !== previous.title) changes.push(`原名「${previous.title}」`)
      if (node.level !== previous.level) changes.push('层级调整')
      if (!sameIds(node, previous)) changes.push('段落映射调整')
      if ((node.note ?? '') !== (previous.note ?? '')) changes.push('要点变更')
      return changes.length ? [{ node, changes }] : []
    }),
  }
}

/** 段落的标注状态：待同步（所属节点被改过）或大纲外（不属于任何节点） */
export type ParagraphMark = 'stale' | 'orphan'

/**
 * 段落侧栏的标注：每段一个状态，没标记的段不出现在结果里。
 *
 * 全部**派生计算**、不落盘：撤销大纲编辑后标记自动回退，正文删了标记也跟着消失。
 * 草稿态（未采纳）一律不标 —— 否则用户点一次提取就满屏标记，会学会无视所有提示。
 */
export function paragraphOutlineMarks(
  nodes: OutlineNode[],
  outline: StoredOutline,
  paragraphs: Paragraph[],
): Map<ID, ParagraphMark> {
  const marks = new Map<ID, ParagraphMark>()
  if (!outline.adopted || nodes.length === 0) return marks
  // 节点状态只算一次；同一段可能被多个节点映射（章覆盖 1-3 段、节又覆盖第 2 段），
  // 用「后写覆盖」的单 owner 会让标记结果取决于节点顺序，被改的节点若是先出现的那个就漏标。
  const staleNodeIds = new Set<ID>()
  const ownersOf = new Map<ID, ID[]>()
  for (const node of nodes) {
    if (nodeSyncState(node, outline) === 'stale') staleNodeIds.add(node.id)
    for (const id of node.paragraphIds) {
      const list = ownersOf.get(id)
      if (list) list.push(node.id)
      else ownersOf.set(id, [node.id])
    }
  }
  // 复用上面已经建好的映射，不再单独扫一遍节点
  const mapped = new Set(ownersOf.keys())
  for (const paragraph of paragraphs) {
    const owners = ownersOf.get(paragraph.id)
    if (!owners) {
      if (isOrphanParagraph(paragraph, mapped)) marks.set(paragraph.id, 'orphan')
      continue
    }
    if (owners.some((id) => staleNodeIds.has(id))) marks.set(paragraph.id, 'stale')
  }
  return marks
}

/**
 * 判断只改了正文时能否复用上一轮的段落标记（stale / orphan）。
 *
 * 段落增删改顺序会改变归属或新增未挂载段；而在大纲与映射都没动的前提下，
 * 已挂载段无论怎么打字都保持原有 stale/非 stale，未挂载的非空段也只在
 * 「空白 <-> 非空」跨边界时才切换 orphan。
 */
export function canReuseOutlineMarks(
  prev: readonly Paragraph[],
  next: readonly Paragraph[],
  mappedIds: ReadonlySet<ID>,
): boolean {
  if (prev === next) return true
  if (prev.length !== next.length) return false
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i]
    const b = next[i]
    if (a.id !== b.id) return false
    if (a.text === b.text) continue
    if (mappedIds.has(a.id)) continue
    const aEmpty = a.text.trim().length === 0
    const bEmpty = b.text.trim().length === 0
    if (aEmpty !== bEmpty) return false
  }
  return true
}

/**
 * 标记节点「已同步」：清掉 editedAt。
 *
 * 对应需求 5.3 的两条手动收敛路径（改完正文后确认、或有意保留现状）——
 * 两者对数据的影响一样，都是「这一轮不同步的提示到此为止」。
 * 用户再次编辑该节点会重新打上 editedAt，标记随之回来。
 */
export function markNodeSynced(nodes: OutlineNode[], id: ID): OutlineNode[] {
  const index = nodes.findIndex((n) => n.id === id)
  if (index < 0) return nodes
  const node = nodes[index]
  if (node.editedAt === undefined) return nodes
  const next = nodes.slice()
  const { editedAt: _drop, ...rest } = node
  next[index] = rest
  return next
}

/** 大纲节点覆盖的段落位置（1-based，闭区间） */
export interface ParagraphRange {
  from: number
  to: number
  /** 实际覆盖的段落数（可能少于 to-from+1，若中间有段未被任何节点覆盖） */
  count: number
}

/** 段落 id → 下标。批量算多个节点时先建一次传进来，避免每个节点重建一遍（O(节点数 × 段数)） */
export function paragraphIndex(paragraphs: Paragraph[]): Map<ID, number> {
  const index = new Map<ID, number>()
  paragraphs.forEach((p, i) => index.set(p.id, i))
  return index
}

/**
 * 节点覆盖了正文的第几段到第几段。
 *
 * 用一个按钮把「大纲条目 → 正文位置」这层关系显式呈现出来：
 * 用户看得到 `paragraphIds` 的映射结果，才可能相信侧栏那些红点灰点的含义。
 */
export function paragraphRangeOf(
  node: OutlineNode,
  paragraphs: Paragraph[],
  indexOf?: Map<ID, number>,
): ParagraphRange | null {
  if (!node.paragraphIds.length) return null
  const index = indexOf ?? paragraphIndex(paragraphs)
  let from = Number.POSITIVE_INFINITY
  let to = -1
  let count = 0
  for (const id of node.paragraphIds) {
    const idx = index.get(id)
    if (idx === undefined) continue
    count += 1
    if (idx < from) from = idx
    if (idx > to) to = idx
  }
  if (count === 0) return null
  return { from: from + 1, to: to + 1, count }
}

/** 范围的人类可读标签：「第 3 段」「第 3–5 段」「第 3、5 段」 */
export function rangeLabel(range: ParagraphRange): string {
  if (range.from === range.to) return `第 ${range.from} 段`
  if (range.count === range.to - range.from + 1) return `第 ${range.from}–${range.to} 段`
  return `第 ${range.from}–${range.to} 段（${range.count} 处）`
}

/**
 * 某个段落属于哪个大纲条目。一段可能被多个节点覆盖（父级覆盖子级），取**层级最深**的那个：
 * 用户在看「第 3 段」时想知道的是「它写在第二节里」，不是「它属于第一章」。
 */
export function nodeForParagraph(nodes: OutlineNode[], paragraphId: ID | null): OutlineNode | null {
  if (!paragraphId) return null
  let best: OutlineNode | null = null
  for (const node of nodes) {
    if (!node.paragraphIds.includes(paragraphId)) continue
    if (!best || node.level > best.level) best = node
  }
  return best
}

/** 节点对应的正文段落 id 集合（所有节点） */
export function mappedParagraphIds(nodes: OutlineNode[]): Set<ID> {
  const set = new Set<ID>()
  for (const node of nodes) for (const id of node.paragraphIds) set.add(id)
  return set
}

// ============================================================
// 派生状态（不落盘）
// ============================================================

export type NodeSyncState = 'ok' | 'stale' | 'unwritten'

/**
 * 节点的一致性状态。
 * - unwritten：没有任何对应正文
 * - stale：节点在提取之后被编辑过（对应正文还没跟上）
 * - ok：有映射且没被改过
 *
 * 只看 adopted 之后的编辑：草稿态不参与标注（避免「一提取就满屏标记」）。
 */
export function nodeSyncState(node: OutlineNode, outline: StoredOutline): NodeSyncState {
  if (node.paragraphIds.length === 0) return 'unwritten'
  if (!outline.adopted) return 'ok'
  if (typeof node.editedAt === 'number' && node.editedAt > outline.extractedAt) return 'stale'
  return 'ok'
}

/**
 * 「这一段的正文不在大纲覆盖范围内」——侧栏标注与游离段落集合共用这一份判定。
 * 空段落一律不算：用户刚按回车新起一段、还没写内容时不该被当成「大纲外内容」，
 * 否则批量动作（把游离段落加进大纲）也会把空段一起拉进去。
 */
export function isOrphanParagraph(paragraph: Paragraph, mapped: Set<ID>): boolean {
  return paragraph.text.trim() !== '' && !mapped.has(paragraph.id)
}

/** 不属于任何节点的正文段落（游离内容） */
export function orphanParagraphIds(nodes: OutlineNode[], paragraphs: Paragraph[]): Set<ID> {
  const mapped = mappedParagraphIds(nodes)
  const orphans = new Set<ID>()
  for (const p of paragraphs) {
    if (isOrphanParagraph(p, mapped)) orphans.add(p.id)
  }
  return orphans
}

/** 大 copy 用：渲染时按层级缩进 */
export function indentOf(level: number): number {
  return Math.max(0, clampLevel(level) - 1)
}

/** 大纲非空时，作为上下文注入的纯文本骨架（只含标题与要点，不含正文内容） */
export function outlineToText(nodes: OutlineNode[], opts: { includeNotes?: boolean } = {}): string {
  const lines: string[] = []
  for (const node of nodes) {
    const indent = '  '.repeat(indentOf(node.level))
    lines.push(`${indent}${node.level}. ${node.title}`)
    if (opts.includeNotes && node.note) lines.push(`${indent}   要点：${node.note}`)
  }
  return lines.join('\n')
}
