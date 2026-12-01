// ============================================================
// 动作（润色 / 改写 / 续写 / 扩写 / 缩写）的定义与默认值。
//
// 关键设计：动作不再是写死在代码里的枚举，而是存在 AiSettings.actions 里的数据。
// 用户可以改按钮文字、改发给模型的提示词、新增自己的动作、删掉用不上的。
// 这里只负责「默认值」和「把 IndexedDB 里读出来的脏数据洗干净」。
// ============================================================

import type { ActionMeta, AiActionId, ApplyMode } from '../types'
import { newId } from './paragraphs.ts'

/** 内置的五个一键动作。用户改过之后以 settings.actions 为准，这些只是初始值。 */
export const DEFAULT_ACTIONS: ActionMeta[] = [
  {
    id: 'polish',
    label: '润色',
    hint: '保持原意，改得更通顺准确',
    instruction:
      '润色【目标段落】：保持原意、事实和语气不变，让句子更通顺、准确、自然；不要扩写，也不要缩写。',
    defaultMode: 'replace',
  },
  {
    id: 'rewrite',
    label: '改写',
    hint: '换一种说法重写这一段',
    instruction:
      '改写【目标段落】：保持原意和信息量不变，换一种表达方式重写，句式可以不同，但不要增加新的事实。',
    defaultMode: 'replace',
    useFollowing: true,
  },
  {
    id: 'continue',
    label: '续写',
    hint: '接着这一段往下写',
    instruction:
      '续写【目标段落】：接着这一段最后一句继续往下写，只输出新增的文字。不要重复已有内容，不要重写前面的句子，不要总结前文。',
    systemExtra: '续写规则：直接接在已有文字的后面往下写，不要重复已有内容，不要重写前面的句子。',
    defaultMode: 'append',
    allowEmptyTarget: true,
    useFollowing: true,
    // 续写是唯一适合 FIM 的内置动作：只给前后文、不给指令。默认关闭 FIM 时无影响。
    useFim: true,
  },
  {
    id: 'expand',
    label: '扩写',
    hint: '把这一段写得更充分',
    instruction: '扩写【目标段落】：保持原意和语气不变，补充细节、论据或描写，让内容更充分，篇幅明显增加。',
    defaultMode: 'replace',
  },
  {
    id: 'shorten',
    label: '缩写',
    hint: '保留要点，写得更短',
    instruction: '缩写【目标段落】：保留关键信息和语气，删去冗余表达，篇幅明显缩短。',
    defaultMode: 'replace',
  },
]

/**
 * 「自定义」不是列表里的动作，而是动作面板上那个临时输入框，永远存在、不可删除。
 * 保留一个常量，供 actionMeta 兜底和 context 判断使用。
 */
export const CUSTOM_ACTION: ActionMeta = {
  id: 'custom',
  label: '自定义',
  hint: '用一句话告诉 AI 怎么改',
  instruction: '',
  defaultMode: 'replace',
}

/** 各个字段的长度上限：既用于持久化清洗，也用于编辑表单的 maxLength，两处共用一份避免漂移 */
export const LABEL_MAX = 12
export const HINT_MAX = 40
export const INSTRUCTION_MAX = 2000
export const SYSTEM_EXTRA_MAX = 1000

export function createAction(init?: Partial<ActionMeta>): ActionMeta {
  return {
    id: init?.id?.trim() || `act-${newId()}`,
    label: (init?.label ?? '').trim() || '新动作',
    hint: (init?.hint ?? '').trim(),
    instruction: (init?.instruction ?? '').trim(),
    systemExtra: (init?.systemExtra ?? '').trim() || undefined,
    defaultMode: init?.defaultMode === 'append' ? 'append' : 'replace',
    allowEmptyTarget: init?.allowEmptyTarget === true,
    useFollowing: init?.useFollowing === true,
    useFim: init?.useFim === true,
  }
}

/**
 * 把持久化层读出来的动作数组洗干净。
 * IndexedDB 里的数据可能是：老版本（没有 instruction 字段）、被手改坏的、重复 id 的。
 * 任何一条都不该让应用崩，缺字段就回退到内置默认值。
 */
export function normalizeActions(raw: unknown): ActionMeta[] {
  if (!Array.isArray(raw)) return DEFAULT_ACTIONS.map((a) => ({ ...a }))
  const builtinById = new Map(DEFAULT_ACTIONS.map((a) => [a.id, a]))
  const seen = new Set<string>()
  const out: ActionMeta[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const a = item as Partial<ActionMeta>
    // 用 trim 后的 id 查：持久化数据里可能带前后空格，而下面最终采用的也是 trim 后的 id
    const builtin = typeof a.id === 'string' ? builtinById.get(a.id.trim()) : undefined
    const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `act-${newId()}`
    if (seen.has(id)) continue
    seen.add(id)
    const label = typeof a.label === 'string' && a.label.trim() ? a.label.trim().slice(0, LABEL_MAX) : (builtin?.label ?? '未命名动作')
    const hint = typeof a.hint === 'string' ? a.hint.trim().slice(0, HINT_MAX) : (builtin?.hint ?? '')
    const instruction =
      typeof a.instruction === 'string' ? a.instruction.trim().slice(0, INSTRUCTION_MAX) : (builtin?.instruction ?? '')
    const systemExtra =
      typeof a.systemExtra === 'string' ? a.systemExtra.trim().slice(0, SYSTEM_EXTRA_MAX) : (builtin?.systemExtra ?? '')
    // 老版本数据可能没有 defaultMode：内置动作要回退到自己的默认，不能一律当 replace，
    // 否则「续写」会变成「替换本段」，FIM 也会被 useFim 的 append 门控静默关掉。
    const defaultMode: ApplyMode =
      a.defaultMode === 'append' || (a.defaultMode === undefined && builtin?.defaultMode === 'append')
        ? 'append'
        : 'replace'
    out.push({
      id,
      label,
      hint,
      instruction,
      systemExtra: systemExtra || undefined,
      defaultMode,
      allowEmptyTarget:
        typeof a.allowEmptyTarget === 'boolean' ? a.allowEmptyTarget : builtin?.allowEmptyTarget === true,
      useFollowing: typeof a.useFollowing === 'boolean' ? a.useFollowing : builtin?.useFollowing === true,
      // 「替换本段」没有中间可填，FIM 永远不生效：清洗时就归零，别让脏数据绕过 UI
      useFim: defaultMode === 'append' && (typeof a.useFim === 'boolean' ? a.useFim : builtin?.useFim === true),
    })
  }
  // 空数组 / 条目全是脏数据：回退默认值。否则 dock 一个动作都没有，
  // 且 deleteAction 依赖的「至少保留一个动作」不变量会失效。
  return out.length > 0 ? out : DEFAULT_ACTIONS.map((a) => ({ ...a }))
}

/**
 * 按 id 取动作定义。
 * 找不到时（例如动作已被删除，但结果卡还挂着一个进行中的 run）退到一个安全的占位定义，
 * 保证 UI 仍然能渲染出按钮文字。
 */
export function actionMeta(id: AiActionId, actions?: ActionMeta[]): ActionMeta {
  const list = actions ?? DEFAULT_ACTIONS
  const found = list.find((a) => a.id === id)
  if (found) return found
  if (id === CUSTOM_ACTION.id) return CUSTOM_ACTION
  return { id, label: id, hint: '', instruction: '', defaultMode: 'replace' }
}
