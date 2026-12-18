// ============================================================
// prompt 组装：把「动作 + 上下文卡 + 目标段落 + 后文」拼成 messages。
// 设计目标：
// 1. 模型只输出正文（不要解释 / 代码块 / 引号）；
// 2. 上下文卡片可被用户删除/禁用，超预算时按优先级自动裁剪并告知；
// 3. promptPreview 是人能读懂、能直接复制给别的模型的完整 prompt。
// ============================================================

import type {
  AiActionId,
  AiSettings,
  ChatMessage,
  ContextCard,
  ID,
  OutlineNode,
  Paragraph,
} from '../types'
import { CUSTOM_ACTION, actionMeta } from './actions.ts'
import { defaultLabelOf, NOTE_CATEGORIES, noteCategory } from './context-cards.ts'
import { fimReserveOf, shouldUseFim } from './fim.ts'
import {
  CONTEXT_WINDOW_DEFAULT,
  CONTEXT_WINDOW_MAX,
  effectiveMaxTokens,
} from './limits.ts'
import { MESSAGE_OVERHEAD_TOKENS, estimateTokens } from './token.ts'
import { OUTLINE_MAX_LEVEL, outlineToContextText } from './outline.ts'

/** 续写/改写时，最多带几段「后文」供衔接（导出给测试引用，避免两边各抄一份） */
export const FOLLOW_MAX_PARAS = 2
/** 「后文」最多带多少字符（防止目标在文档中间时把后半篇全塞进去）；导出给测试引用 */
export const FOLLOW_MAX_CHARS = 800
const FOLLOW_CLIPPED_HINT = `后文过长，已截取开头部分（最多 ${FOLLOW_MAX_CHARS} 个字符）`
/** 裁完只剩几个字时没有足够语境，省下预算给其他卡片。 */
const MIN_EXCERPT_TOKENS = 32
const PARAGRAPH_SEPARATOR = '\n\n'
const ELLIPSIS = '…'
/** 至少给 prompt 留多少 token 空间（防止 maxTokens 比窗口还大）；导出给测试引用 */
export const MIN_USABLE_TOKENS = 256

export interface BuildPromptInput {
  actionId: AiActionId
  instruction?: string
  target: Paragraph
  targetIndex: number
  paragraphs: Paragraph[]
  contextCards: ContextCard[]
  /** 当前文档的大纲节点：outline 卡片注入时实时读它（卡片本身不存快照） */
  outlineNodes?: OutlineNode[]
  settings: AiSettings
}

export interface BuiltPrompt {
  delivery: Map<ID, Delivery>
  targetDelivery: Delivery
  messages: ChatMessage[]
  promptPreview: string
  promptTokens: number
  trimmed: string[]
}

// ---------------- 文案 ----------------

const SYSTEM_BASE = [
  '你是一位专业的中文写作助手，负责在用户已有的长文档中处理指定的段落。',
  '输出规则（必须严格遵守）：',
  '1. 只输出处理后的正文本身，不要输出任何解释、说明、前言、后记、注释，也不要写「以下是……」之类的话。',
  '2. 不要用 markdown 代码块（```）包裹结果，不要用引号把结果括起来。',
  '3. 不要添加原文没有的标题、序号或列表符号。',
  '4. 保持原文的语种和语气（除非任务明确要求改变）。',
  '5. 不要复述上下文里与任务无关的内容。',
].join('\n')

/** 内置默认系统提示词，设置面板里作为占位说明展示 */
export const DEFAULT_SYSTEM_PROMPT = SYSTEM_BASE

interface TaskCopy {
  /** 写进 user message「【任务】」段的一句话 */
  instruction: string
}

/** 当前动作的元数据（动作是用户可配置的数据，以 settings.actions 为准） */
function metaOf(input: BuildPromptInput) {
  return actionMeta(input.actionId, input.settings?.actions)
}

/**
 * 组装「【任务】」那一行。
 * 优先用动作里配的提示词（用户可以在设置里改）；「自定义」动作则用用户当场输入的那句话。
 */
function taskCopy(input: BuildPromptInput): TaskCopy {
  if (input.actionId === CUSTOM_ACTION.id) {
    const extra = (input.instruction ?? '').trim()
    return {
      instruction: extra
        ? `按用户的自定义要求处理【目标段落】：${extra}`
        : '按用户的要求修改【目标段落】，让它更符合写作需要。',
    }
  }
  const meta = metaOf(input)
  const configured = (meta.instruction ?? '').trim()
  if (configured) return { instruction: configured }
  // 用户把提示词清空了：退回按 hint 生成，别发一个没有任务的请求出去
  return { instruction: `处理【目标段落】：${meta.hint || '按通用写作要求修改这一段。'}` }
}

// ---------------- 内部结构 ----------------

interface PreparedCard {
  card: ContextCard
  label: string
  content: string
  ids: ID[]
}

export type Delivery =
  | { kind: 'disabled' | 'omitted' | 'merged' | 'full' | 'reduced' | 'target' | 'duplicate' }
  | { kind: 'head' | 'tail'; chars: number }

interface Neighbors {
  beforeIds: ID[]
  afterIds: ID[]
}

interface Prepared extends Neighbors {
  outline: string
  targetText: string
  notes: PreparedCard[]
  references: PreparedCard[]
  previousText: string
  followingText: string
  followingClipped: boolean
}

function resolveTargetIndex(input: BuildPromptInput): number {
  const paras = input.paragraphs ?? []
  const byId = paras.findIndex((p) => p.id === input.target?.id)
  if (byId >= 0) return byId
  const raw = Number.isFinite(input.targetIndex) ? Math.floor(input.targetIndex) : -1
  if (raw < 0) return 0
  if (raw > paras.length - 1) return Math.max(0, paras.length - 1)
  return raw
}

/** 把一张上下文卡解析成可读文本 */
function cardText(card: ContextCard, byId: Map<ID, string>, included: Set<ID>, used: ID[]): string {
  if (card.kind === 'note') return (card.text ?? '').trim()
  const ids = card.paragraphIds ?? []
  if (!ids.length) return (card.text ?? '').trim()
  const parts: string[] = []
  for (const id of ids) {
    if (included.has(id)) continue
    const t = byId.get(id)
    if (!t?.trim()) continue
    included.add(id)
    used.push(id)
    parts.push(t.trim())
  }
  // 老数据的一张卡可以引用多处正文，不能把它们当成相邻段落。
  return parts.join('\n\n[…]\n\n')
}

// 自动摘录也可能落入不连续的参考资料，必须在区分前后文与资料之前统一截取。
function windowInput(input: BuildPromptInput): BuildPromptInput {
  const limits = new Map<ID, number>()
  for (const card of input.contextCards ?? []) {
    const id = card.paragraphIds?.[0]
    if (id && card.enabled !== false && card.source === 'auto' && card.excerptChars) limits.set(id, card.excerptChars)
  }
  if (!limits.size) return input
  const target = resolveTargetIndex(input)
  const paragraphs = input.paragraphs.map((p, i) => {
    const limit = limits.get(p.id)
    if (!limit || i === target) return p
    const chars = Array.from(p.text.trim())
    return { ...p, text: (i < target ? chars.slice(-limit) : chars.slice(0, limit)).join('').trim() }
  })
  return { ...input, paragraphs }
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  // 省略号也算一个字符：截到 max - 1 再补「…」，保证结果长度不超过 max
  if (max <= ELLIPSIS.length) return ELLIPSIS
  return chars.slice(0, max - ELLIPSIS.length).join('').trimEnd() + ELLIPSIS
}

// 两种接口都只沿着已启用的段落向前取，缺口之外的文字不能冒充相邻正文。
function preparePrevious(paragraphs: Paragraph[], targetIndex: number, covered: ReadonlySet<ID>) {
  const texts: string[] = []
  const usedIds = new Set<ID>()
  for (let i = targetIndex - 1; i >= 0; i--) {
    const p = paragraphs[i]
    const text = p.text?.trim()
    if (!text) continue
    if (!covered.has(p.id)) break
    texts.push(text)
    usedIds.add(p.id)
  }
  return { texts: texts.reverse(), usedIds }
}

// 普通对话原来就会发送选中的后文。未开启衔接选项时只调整位置，不额外截断。
function prepareFollowing(input: BuildPromptInput, targetIndex: number, selected: ReadonlySet<ID>, mode: 'chat' | 'fim') {
  const paragraphs = input.paragraphs ?? []
  const follow = metaOf(input).useFollowing === true
  const limited = follow && !input.settings.smartWindow?.enabled
  let end = paragraphs.length
  if (limited) end = Math.min(end, targetIndex + 1 + FOLLOW_MAX_PARAS)
  else if (!follow && mode === 'fim') end = targetIndex + 1
  const followTexts: string[] = []
  const usedFollowingIds: ID[] = []
  let followingClipped = false
  let used = 0
  for (let i = targetIndex + 1; i < end; i++) {
    const p = paragraphs[i]
    const t = (p.text ?? '').trim()
    if (!t) continue
    if (!selected.has(p.id)) break
    if (!limited) {
      followTexts.push(t)
      usedFollowingIds.push(p.id)
      continue
    }
    const separator = followTexts.length ? PARAGRAPH_SEPARATOR.length : 0
    const remain = FOLLOW_MAX_CHARS - used - separator
    if (remain < 2) break
    const piece = truncateChars(t, remain)
    followTexts.push(piece)
    usedFollowingIds.push(p.id)
    used += separator + Array.from(piece).length
    if (piece !== t) {
      followingClipped = true
      break
    }
  }
  return {
    followingText: followTexts.join(PARAGRAPH_SEPARATOR),
    followingIds: usedFollowingIds,
    followingClipped,
  }
}

function prepare(input: BuildPromptInput): Prepared {
  const byId = new Map<ID, string>()
  for (const p of input.paragraphs ?? []) byId.set(p.id, p.text ?? '')
  const targetIndex = resolveTargetIndex(input)
  const targetText = (input.target?.text ?? '').trim()
  const selected = new Set<ID>()
  for (const card of input.contextCards ?? []) {
    if (card.enabled === false || card.kind === 'note' || card.kind === 'outline') continue
    for (const id of card.paragraphIds ?? []) selected.add(id)
  }
  const previous = preparePrevious(input.paragraphs ?? [], targetIndex, selected)
  const following = prepareFollowing(input, targetIndex, selected, 'chat')
  // 每张卡可能同时引用目标、紧邻正文和远处资料，只取还没用过的段落。
  const included = new Set<ID>([input.target.id, ...previous.usedIds, ...following.followingIds])
  const references: PreparedCard[] = []
  const notes: PreparedCard[] = []
  let outline = ''
  for (const card of input.contextCards ?? []) {
    if (card.enabled === false) continue
    // 大纲卡：只存引用，注入时按当前大纲实时渲染；空大纲自动跳过（不发空的【大纲】段）
    if (card.kind === 'outline') {
      outline = outlineToContextText(input.outlineNodes ?? []).text
      continue
    }
    const ids: ID[] = []
    const content = cardText(card, byId, included, ids)
    if (!content) continue
    const label = (card.label ?? '').trim() || defaultLabelOf(card.kind)
    const group = card.kind === 'note' ? notes : references
    group.push({ card, label, content, ids })
  }

  return {
    beforeIds: [...previous.usedIds],
    afterIds: following.followingIds,
    outline,
    targetText,
    // 稳定分组，组内保留手动排序。反向裁剪时写作要求最后移除。
    notes: Object.keys(NOTE_CATEGORIES).flatMap((key) => notes.filter((n) => noteCategory(n.card.category) === key)),
    references,
    previousText: previous.texts.join(PARAGRAPH_SEPARATOR),
    followingText: following.followingText,
    followingClipped: following.followingClipped,
  }
}

function buildSystem(input: BuildPromptInput): string {
  // 用户在设置里写了系统提示词就用他的（用于固定文风/身份），否则用内置默认
  const custom = input.settings?.systemPrompt?.trim()
  const base = custom ? custom : SYSTEM_BASE
  // 动作自己的附加规则（例如续写要求「不要重复已有内容」）也由用户配置
  const extra = (metaOf(input).systemExtra ?? '').trim()
  return extra ? `${base}\n${extra}` : base
}

function cardBlocks(cards: PreparedCard[]): string {
  return cards.map((c) => `[${c.label}]\n${c.content}`).join('\n\n')
}

function buildUser(input: BuildPromptInput, prepared: Prepared): string {
  const { notes, outline, references, previousText, followingText } = prepared
  const parts = [`【任务】\n${taskCopy(input).instruction}`]
  if (notes.length) {
    const groups = Object.entries(NOTE_CATEGORIES).flatMap(([key, name]) => {
      const entries = notes.filter((n) => noteCategory(n.card.category) === key)
      if (!entries.length) return []
      const hint = key === 'requirement' ? '（改写时请遵守）' : ''
      return [`【${name}】${hint}\n${cardBlocks(entries)}`]
    })
    parts.push(`【备注】\n${groups.join('\n\n')}`)
  }
  if (outline) parts.push(`【大纲】（用于把握全文结构，不要复述）\n${outline}`)
  if (references.length) parts.push(`【参考资料】（仅供参考，不要直接复述）\n${cardBlocks(references)}`)
  if (previousText) parts.push(`【前文】\n${previousText}`)

  const meta = metaOf(input)
  const emptyText = meta.allowEmptyTarget ? '（这一段还是空的，请直接开始写）' : '（这一段是空的）'
  parts.push(`【目标段落】\n${prepared.targetText || emptyText}`)
  if (followingText) {
    const hint = meta.useFollowing ? '（注意衔接，不要重写或重复后文）' : '（仅供参考，不要重写或重复后文）'
    parts.push(`【后文】${hint}\n${followingText}`)
  }
  return parts.join('\n\n')
}

function withoutContext(prepared: Prepared): Prepared {
  return { ...prepared, notes: [], outline: '', references: [], previousText: '', followingText: '' }
}

function messagesOf(system: string, user: string): ChatMessage[] {
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

function promptTokensOf(system: string, user: string): number {
  return estimateTokens(system) + estimateTokens(user) + MESSAGE_OVERHEAD_TOKENS * 2
}

function previewOf(system: string, user: string): string {
  return `【System】\n${system}\n\n【User】\n${user}`
}

/** 预算：模型窗口 - 预留输出 maxTokens（导出给测试，避免测试自己重算一份口径） */
export function budgetOf(
  settings: AiSettings,
  /** 本次请求真正要预留的输出 token；FIM 传它的 4096 上限，普通对话默认用 maxTokens */
  reserveOverride?: number,
): { total: number; usable: number } {
  const rawTotal = Number(settings?.contextWindow)
  // 不夹下界：小窗口是预算计算的合法输入（测试与极端场景都靠它验证裁剪行为），
  // 下界只属于设置面板/读回清洗那一层
  const total =
    Number.isFinite(rawTotal) && rawTotal >= 1
      ? Math.min(CONTEXT_WINDOW_MAX, Math.floor(rawTotal))
      : CONTEXT_WINDOW_DEFAULT
  // 预留输出 = 请求体真正发出的 max_tokens（含无效值回退默认值），两处口径必须一致
  const reserve = reserveOverride ?? effectiveMaxTokens(settings?.maxTokens)
  // 用 total 再兜一次底：maxTokens 配得比窗口还大时，total - reserve 会变成负数，
  // 光靠 MIN_USABLE_TOKENS 会把可用预算抬到超过真实窗口，裁剪阈值就失真了。
  const usable = Math.min(total, Math.max(MIN_USABLE_TOKENS, total - reserve))
  return { total, usable }
}

/** 按码位截取靠近目标的一端。省略号也占预算，混合中英文时按字符比例裁剪容易丢掉整段。 */
function clipToBudget(text: string, budget: number, keepEnd: boolean): string {
  if (budget <= 0) return ''
  if (estimateTokens(text) <= budget) return text
  const chars = Array.from(text)
  const piece = (n: number) => keepEnd
    ? ELLIPSIS + chars.slice(chars.length - n).join('').trimStart()
    : chars.slice(0, n).join('').trimEnd() + ELLIPSIS
  let low = 0
  let high = chars.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(piece(mid)) <= budget) low = mid
    else high = mid - 1
  }
  return low ? piece(low) : ''
}

// 两侧共用剩余预算。短的一侧用不完时，把多余空间让给另一侧。
function fitNeighbors(previousText: string, followingText: string, available: number) {
  const before = estimateTokens(previousText)
  const after = estimateTokens(followingText)
  const beforeBudget = Math.max(available - after, Math.min(before, Math.ceil(available / 2)))
  return {
    previousText: clipToBudget(previousText, beforeBudget, true),
    followingText: clipToBudget(followingText, available - beforeBudget, false),
  }
}

/** 先为相邻正文保留空间，再按最终发出的完整消息核算预算。 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const system = buildSystem(input)
  const { usable } = budgetOf(input.settings)
  const windowed = windowInput(input)
  const prepared = prepare(windowed)
  const fullOutline = prepared.outline
  const { previousText, followingText } = prepared
  const trimmed: string[] = []
  const cost = (content: Prepared) => promptTokensOf(system, buildUser(input, content))
  let user = buildUser(input, prepared)
  let tokens = promptTokensOf(system, user)

  if (tokens > usable) {
    // 先用短摘录核算标题、分隔符、指令等固定开销。不能因单独裁一侧仍超预算就放弃两侧。
    prepared.previousText = clipToBudget(previousText, MIN_EXCERPT_TOKENS, true)
    prepared.followingText = clipToBudget(followingText, MIN_EXCERPT_TOKENS, false)
    const drop = (cards: PreparedCard[], victim: PreparedCard) => {
      const index = cards.indexOf(victim)
      if (index < 0) return
      cards.splice(index, 1)
      const kind = victim.card.source === 'auto' ? '自动加入的上下文' : '你添加的上下文'
      trimmed.push(`已省略${kind}「${victim.label}」（超出模型上下文预算）`)
    }

    // 先处理连单独发送都放不下的备注，以免最后移除它时，其他上下文早已被清空。
    for (const note of prepared.notes.slice().reverse()) {
      if (cost({ ...withoutContext(prepared), notes: prepared.notes }) <= usable) break
      drop(prepared.notes, note)
    }
    const auto = prepared.references.filter((c) => c.card.source === 'auto')
    if (auto.length) {
      const index = new Map(input.paragraphs.map((p, i) => [p.id, i]))
      const target = resolveTargetIndex(input)
      const distance = (c: PreparedCard) => Math.abs((index.get(c.card.paragraphIds?.[0] ?? '') ?? Infinity) - target)
      for (const card of auto.sort((a, b) => distance(b) - distance(a))) {
        // 此时先为两侧留出摘录，剩余空间仍能容纳的资料不应被整批移除。
        if (cost(prepared) <= usable) break
        drop(prepared.references, card)
      }
    }

    let outlineLevel = OUTLINE_MAX_LEVEL
    while (prepared.outline && outlineLevel > 1 && cost(prepared) > usable) {
      outlineLevel -= 1
      const next = outlineToContextText(input.outlineNodes ?? [], outlineLevel).text
      if (next === prepared.outline) continue
      prepared.outline = next
      trimmed.push(`大纲较长，已省略第 ${outlineLevel + 1} 层条目（超出模型上下文预算）`)
    }
    for (const card of prepared.references.slice().reverse()) {
      if (cost(prepared) <= usable) break
      drop(prepared.references, card)
    }
    if (prepared.outline && cost(prepared) > usable) {
      prepared.outline = ''
      trimmed.push('大纲较长，已整体省略（超出模型上下文预算）')
    }
    if (cost(prepared) > usable) prepared.followingText = ''
    if (cost(prepared) > usable) {
      prepared.previousText = ''
      prepared.followingText = clipToBudget(followingText, MIN_EXCERPT_TOKENS, false)
      if (cost(prepared) > usable) prepared.followingText = ''
    }

    // 其他卡片省略后可能已能放下完整正文，先核算原文，避免分段取整误裁最后一个字。
    const before = prepared.previousText ? previousText : ''
    const after = prepared.followingText ? followingText : ''
    prepared.previousText = before
    prepared.followingText = after
    user = buildUser(input, prepared)
    tokens = promptTokensOf(system, user)
    if (tokens > usable && (before || after)) {
      // 占位空格保留标题与换行的开销，预算会略微向上取整。
      const base = cost({ ...prepared, previousText: before && ' ', followingText: after && ' ' })
      const neighbors = fitNeighbors(before, after, usable - base)
      prepared.previousText = neighbors.previousText
      prepared.followingText = neighbors.followingText
      user = buildUser(input, prepared)
      tokens = promptTokensOf(system, user)
    }
  }

  for (const [label, original, sent] of [
    ['前文', previousText, prepared.previousText],
    ['后文', followingText, prepared.followingText],
  ]) {
    if (original === sent) continue
    const detail = sent ? `「${label}」仅保留靠近目标段落的部分` : `已省略「${label}」`
    trimmed.push(`${detail}（超出模型上下文预算）`)
  }
  if (prepared.followingClipped && prepared.followingText === followingText) trimmed.push(FOLLOW_CLIPPED_HINT)
  if (tokens > usable) {
    trimmed.push('目标段落本身较长或指令过长，可能仍然超出模型上下文窗口，建议先精简内容')
  }
  return {
    ...deliveryOf(input, windowed, prepared, {
      prefix: previousText, suffix: followingText, sentPrefix: prepared.previousText, sentSuffix: prepared.followingText,
      chat: prepared, fullOutline,
    }),
    messages: messagesOf(system, user),
    // 卡片状态在预览收起时也要用，完整文案等展开或发送时才拼接。
    get promptPreview() { return previewOf(system, user) },
    promptTokens: tokens,
    trimmed,
  }
}

/**
 * 预算条用的估算：返回「未裁剪」的原始需求，方便 UI 显示是否超出。
 * buildPrompt 会自动裁剪到可用预算内；这里不做裁剪。
 */
export function estimateBudget(input: BuildPromptInput): {
  kind: 'chat' | 'fim'
  used: number
  total: number
  ratio: number
  segments: { context: number; target: number }
} {
  const fim = shouldUseFim(metaOf(input), input.settings)
  if (fim) {
    const windowed = windowInput(input)
    const fimPrepared = prepareFim(windowed)
    const { prefix, suffix } = fimPrepared
    const { usable: total } = budgetOf(input.settings, fimReserveOf(input.settings))
    const used = estimateTokens(prefix) + estimateTokens(suffix)
    // 极小窗口可能连最后一个字符都放不下。按裁剪后的前文判定接口，预算条仍展示裁剪前的需求。
    const prompt = used > total ? fitFim(input, windowed, fimPrepared).prompt : prefix
    if (prompt.trim()) {
      const target = estimateTokens(input.target.text.trim())
      return { kind: 'fim', used, total, ratio: used / total, segments: { context: used - target, target } }
    }
  }
  const system = buildSystem(input)
  const prepared = prepare(windowInput(input))
  const user = buildUser(input, prepared)
  const used = promptTokensOf(system, user)
  const { usable: total } = budgetOf(input.settings)
  // 只给真实消息计包装开销，合并前的卡片标题不能再算进预算。
  const target = promptTokensOf(system, buildUser(input, withoutContext(prepared)))
  const context = used - target
  return {
    kind: 'chat',
    used,
    total,
    ratio: total > 0 ? used / total : 0,
    segments: { context, target },
  }
}

// ---------------- FIM 补全的 prompt ----------------

/** FIM 请求没有 system/user 消息包装，token 估算里不加消息开销 */
export interface BuiltFimPrompt {
  delivery: Map<ID, Delivery>
  targetDelivery: Delivery
  /** 前文：紧挨续写点的连续正文（目标段落之前的段落 + 目标段落本身），可能为空 */
  prompt: string
  /** 后文：续写点之后已有的文字，可能为空（文档末尾续写） */
  suffix: string
  /** 人能读懂、能直接复制给别的工具的预览文本 */
  promptPreview: string
  promptTokens: number
  trimmed: string[]
}

/**
 * 组装 FIM 补全用的「前文 + 后文」。
 *
 * 和 buildPrompt 的根本区别：FIM 没有 system / user / 指令位，prefix 必须是紧挨着续写点的
 * 连续正文。所以这里不拼【任务】和上下文卡片，只从目标段落往前取「连续被启用卡片覆盖」的段落：
 * 中间缺一段就停（再往前的内容和续写点隔断了，塞进 prompt 反而会让模型接错地方）。
 * 备注类卡片和不相邻的段落会被省略，并在 trimmed 里如实告诉用户 —— 想带它们就关掉 FIM。
 */
function prepareFim(input: BuildPromptInput) {
  const paragraphs = input.paragraphs ?? []
  const targetIndex = resolveTargetIndex(input)
  const targetText = (input.target?.text ?? '').trim()
  const trimmed: string[] = []

  const covered = new Map<ID, ContextCard>()
  const noteLabels: string[] = []
  const outlineLabels: string[] = []
  const looseLabels: string[] = []
  for (const card of input.contextCards ?? []) {
    if (card.enabled === false) continue
    const label = (card.label ?? '').trim() || defaultLabelOf(card.kind)
    const ownIds = card.kind === 'note' || card.kind === 'outline' ? [] : card.paragraphIds ?? []
    const ids = ownIds.filter((id) => id !== input.target?.id)
    // 只覆盖目标段落的卡片：目标段落本来就是前文尾部，已经发送，不能报「已省略」
    if (ownIds.length > 0 && ids.length === 0) continue
    if (ids.length === 0) {
      if (card.kind === 'note') noteLabels.push(label)
      else if (card.kind === 'outline') outlineLabels.push(label)
      else looseLabels.push(label)
      continue
    }
    for (const id of ids) covered.set(id, card)
  }

  const selected = new Set(covered.keys())
  const { texts, usedIds } = preparePrevious(paragraphs, targetIndex, selected)
  if (targetText) texts.push(targetText)
  const prefix = texts.join(PARAGRAPH_SEPARATOR)
  const prepared = prepareFollowing(input, targetIndex, selected, 'fim')
  const suffix = prepared.followingText
  const suffixIds = new Set<ID>(prepared.followingIds)

  // 被省略的段落类上下文：既不在紧邻前文里，也不在后文里
  for (const [id, card] of covered) {
    if (usedIds.has(id) || suffixIds.has(id)) continue
    const label = (card.label ?? '').trim() || defaultLabelOf(card.kind)
    if (!looseLabels.includes(label)) looseLabels.push(label)
  }
  if (noteLabels.length > 0) {
    trimmed.push(
      `FIM 模式不发送备注「${noteLabels.join('、')}」（FIM 没有指令位，备注混进前文会破坏衔接；需要带上就关掉 FIM）`,
    )
  }
  if (outlineLabels.length > 0) {
    trimmed.push(
      `FIM 模式不发送「${outlineLabels.join('、')}」（FIM 只有前文和后文，没有指令位，无法注入结构约束；需要按大纲生成请关掉 FIM）`,
    )
  }
  if (looseLabels.length > 0) {
    trimmed.push(`FIM 只发送紧邻的连续前文/后文，已省略上下文「${looseLabels.join('、')}」`)
  }

  return { prefix, suffix, trimmed, followingClipped: prepared.followingClipped,
    beforeIds: [...usedIds], afterIds: prepared.followingIds }
}

export function buildFimPrompt(input: BuildPromptInput): BuiltFimPrompt {
  const windowed = windowInput(input)
  return fitFim(input, windowed, prepareFim(windowed))
}

function fitFim(input: BuildPromptInput, windowed: BuildPromptInput, prepared: ReturnType<typeof prepareFim>): BuiltFimPrompt {
  const { prefix, suffix, trimmed, followingClipped } = prepared
  const { usable } = budgetOf(input.settings, fimReserveOf(input.settings))
  let promptText = prefix
  let suffixText = suffix
  let tokens = estimateTokens(promptText) + estimateTokens(suffixText)
  let prefixTruncated = false
  let suffixDropped = false

  if (tokens > usable) {
    // 先保后文（接缝那几段比开头重要），把前文开头截掉
    const suffixTokens = estimateTokens(suffixText)
    promptText = clipToBudget(prefix, usable - suffixTokens, true)
    prefixTruncated = promptText !== prefix
    tokens = estimateTokens(promptText) + suffixTokens
  }
  const lostTarget = prefix && (!promptText || !promptText.endsWith(input.target.text.trim()))
  if (suffixText && (tokens > usable || lostTarget)) {
    suffixText = ''
    suffixDropped = true
    // 后文不能挤掉正在续写的目标段。释放后文的预算后，从完整前文重新裁剪。
    promptText = clipToBudget(prefix, usable, true)
    prefixTruncated = promptText !== prefix
    tokens = estimateTokens(promptText)
  }
  // 提示必须按最终状态写：先丢后文、再把前文恢复成全长的场景，
  // 不能还留着「前文过长，已省略开头部分」这句和实际发送内容矛盾的话。
  if (prefixTruncated) trimmed.push('前文过长，已省略开头部分（超出模型上下文预算）')
  if (suffixText && followingClipped) trimmed.push(FOLLOW_CLIPPED_HINT)
  if (suffixDropped) trimmed.push('已省略「后文」（超出模型上下文预算）')
  if (tokens > usable) {
    trimmed.push('目标段落本身较长，可能仍然超出模型上下文预算，建议先精简这一段')
  }

  return {
    prompt: promptText, suffix: suffixText, promptTokens: tokens, trimmed,
    get promptPreview() {
      return ['【FIM 前文】', promptText || '（空）', '', '【FIM 后文】', suffixText || '（未发送后文）'].join('\n')
    },
    ...deliveryOf(input, windowed, prepared, { prefix, suffix, sentPrefix: promptText, sentSuffix: suffixText }) }
}

// 裁剪只从两端发生。按保留下来的长度从接缝向外分配，重复句子也能归到正确的段落。
function deliveryOf(input: BuildPromptInput, windowed: BuildPromptInput, neighbors: Neighbors & { followingClipped: boolean },
  result: { prefix: string; suffix: string; sentPrefix: string; sentSuffix: string; chat?: Prepared; fullOutline?: string }) {
  const { prefix, suffix, sentPrefix, sentSuffix, chat, fullOutline } = result
  const original = new Map(input.paragraphs.map((p) => [p.id, p.text.trim()]))
  const texts = input === windowed ? original : new Map(windowed.paragraphs.map((p) => [p.id, p.text.trim()]))
  const sent = new Map<ID, Delivery>()
  const delivery = new Map<ID, Delivery>()
  const target = input.target.id
  const targetText = input.target.text.trim()
  const size = (text: string) => Array.from(text).length
  const beforeIds = [...neighbors.beforeIds]
  if (!chat && targetText) beforeIds.unshift(target)
  function allocate(ids: ID[], remaining: number, side: 'tail' | 'head') {
    for (const id of ids) {
      if (remaining <= 0) break
      const text = id === target ? targetText : texts.get(id) ?? ''
      const count = Math.min(remaining, size(text))
      const full = id === target ? targetText : original.get(id) ?? ''
      if (count < size(full)) sent.set(id, { kind: side, chars: count })
      else sent.set(id, { kind: id === target ? 'target' : 'merged' })
      remaining -= count + PARAGRAPH_SEPARATOR.length
    }
  }
  // 预算截断和固定后文上限各自可能加一个省略号，均不计入原文长度。
  const prefixClipped = sentPrefix !== prefix
  const suffixClipped = sentSuffix !== suffix || neighbors.followingClipped
  allocate(beforeIds, size(sentPrefix) - (prefixClipped ? ELLIPSIS.length : 0), 'tail')
  allocate(neighbors.afterIds, size(sentSuffix) - (suffixClipped ? ELLIPSIS.length : 0), 'head')
  if (chat || !targetText) sent.set(target, { kind: 'target' })
  for (const note of chat?.notes ?? []) delivery.set(note.card.id, { kind: 'full' })
  for (const ref of chat?.references ?? []) {
    if (!ref.ids.length) delivery.set(ref.card.id, { kind: 'full' })
    for (const id of ref.ids) {
      if (ref.card.excerptChars) {
        const side = input.paragraphs.findIndex((p) => p.id === id) < resolveTargetIndex(input) ? 'tail' : 'head'
        sent.set(id, { kind: side, chars: size(texts.get(id) ?? '') })
      } else sent.set(id, { kind: 'full' })
    }
  }
  const claimed = new Set<ID>()
  let outlineSent = false
  for (const card of input.contextCards ?? []) {
    let status: Delivery = delivery.get(card.id) ?? { kind: 'omitted' }
    if (card.enabled === false) status = { kind: 'disabled' }
    else if (card.kind === 'outline' && chat?.outline) {
      status = { kind: chat.outline === fullOutline ? 'full' : 'reduced' }
      if (outlineSent) status = { kind: 'duplicate' }
      outlineSent = true
    } else if (card.paragraphIds?.length && card.kind !== 'note' && card.kind !== 'outline') {
      const ids = [...new Set(card.paragraphIds)].filter((id) => id !== target && original.get(id))
      if (!ids.length && card.paragraphIds.includes(target)) status = sent.get(target) ?? { kind: 'omitted' }
      const parts: Delivery[] = []
      for (const id of ids) {
        const part = sent.get(id)
        if (!part) continue
        parts.push(claimed.has(id) ? { kind: 'duplicate' } : part)
        claimed.add(id)
      }
      if (parts.length) {
        status = parts[0]
        if (parts.length !== ids.length || parts.some((p) => p.kind === 'head' || p.kind === 'tail')) {
          if (ids.length > 1) status = { kind: 'reduced' }
        } else if (parts.some((p) => p.kind !== status.kind)) status = { kind: 'full' }
      }
    }
    delivery.set(card.id, status)
  }
  return { delivery, targetDelivery: sent.get(target) ?? { kind: 'omitted' } as Delivery }
}

/** 发送前预览与实际请求必须使用同一份动作配置、回退规则和裁剪结果。 */
export function buildPromptPlan(input: BuildPromptInput):
  | ({ kind: 'fim' } & BuiltFimPrompt)
  | ({ kind: 'chat' } & BuiltPrompt) {
  const candidate = shouldUseFim(metaOf(input), input.settings) ? buildFimPrompt(input) : null
  // 展开对象会提前读取 promptPreview。只给本次新建的结果添加接口类型。
  if (candidate?.prompt.trim()) return Object.assign(candidate, { kind: 'fim' as const })
  const chat = buildPrompt(input)
  if (candidate) chat.trimmed.push('FIM 需要至少一段前文，当前没有可用前文，已改用普通对话接口')
  return Object.assign(chat, { kind: 'chat' as const })
}
