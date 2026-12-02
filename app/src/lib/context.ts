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
import { defaultLabelOf } from './context-cards.ts'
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
  /** 这张卡在 prompt 里占的 token（含标题行） */
  tokens: number
}

interface Prepared {
  /** 大纲单独成段（结构指令，不能混进【上下文】否则会被当素材复述）；空大纲为 null */
  outline: { label: string; content: string } | null
  targetIndex: number
  targetText: string
  cards: PreparedCard[]
  followingText: string
  /** 真正拼进 followingText 的段落 id（可能因为空段落 / 800 字上限而被跳过） */
  followingIds: ID[]
  hasMoreFollowing: boolean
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
function cardText(card: ContextCard, byId: Map<ID, string>): string {
  if (card.kind === 'note') return (card.text ?? '').trim()
  const ids = card.paragraphIds ?? []
  const parts: string[] = []
  for (const id of ids) {
    const t = byId.get(id)
    if (t && t.trim()) parts.push(t.trim())
  }
  if (parts.length) return parts.join('\n\n')
  // document 类卡片没有 paragraphIds 时，允许直接用 text 字段
  return (card.text ?? '').trim()
}

function truncateChars(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  // 省略号也算一个字符：截到 max - 1 再补「…」，保证结果长度不超过 max
  if (max <= 1) return '…'
  return chars.slice(0, max - 1).join('').trimEnd() + '…'
}

/**
 * @param outlineLevel 大纲注入到第几层（超预算时从最深层开始往下砍）
 */
function prepare(input: BuildPromptInput, outlineLevel: number = OUTLINE_MAX_LEVEL): Prepared {
  const paragraphs = input.paragraphs ?? []
  const byId = new Map<ID, string>()
  for (const p of paragraphs) byId.set(p.id, p.text ?? '')

  const targetIndex = resolveTargetIndex(input)
  const targetText = (input.target?.text ?? '').trim()

  const wantsFollowing = metaOf(input).useFollowing === true
  const followParas = wantsFollowing ? paragraphs.slice(targetIndex + 1, targetIndex + 1 + FOLLOW_MAX_PARAS) : []
  const followWindowIds = new Set<ID>(followParas.map((p) => p.id))

  // 后文最多 FOLLOW_MAX_CHARS 字符
  const followTexts: string[] = []
  const usedFollowingIds: ID[] = []
  let used = 0
  for (const p of followParas) {
    const t = (p.text ?? '').trim()
    if (!t) continue
    if (used >= FOLLOW_MAX_CHARS) break
    const remain = FOLLOW_MAX_CHARS - used
    const piece = truncateChars(t, remain)
    followTexts.push(piece)
    usedFollowingIds.push(p.id)
    used += Array.from(piece).length
  }
  const followingText = followTexts.join('\n\n')
  const hasMoreFollowing = paragraphs.length > targetIndex + 1 + followParas.length

  const cards: PreparedCard[] = []
  let outline: Prepared['outline'] = null
  for (const card of input.contextCards ?? []) {
    if (card.enabled === false) continue
    // 大纲卡：只存引用，注入时按当前大纲实时渲染；空大纲自动跳过（不发空的【大纲】段）
    if (card.kind === 'outline') {
      const rendered = outlineToContextText(input.outlineNodes ?? [], outlineLevel)
      if (!rendered.text.trim()) continue
      outline = { label: (card.label ?? '').trim() || defaultLabelOf(card.kind), content: rendered.text }
      continue
    }
    // 后文已经单独成段，避免和上下文卡重复
    if (
      wantsFollowing &&
      card.kind === 'paragraphs' &&
      (card.paragraphIds?.length ?? 0) > 0 &&
      card.paragraphIds!.every((id) => followWindowIds.has(id))
    ) {
      continue
    }
    const content = cardText(card, byId)
    if (!content) continue
    const label = (card.label ?? '').trim() || defaultLabelOf(card.kind)
    cards.push({
      card,
      label,
      content,
      tokens: estimateTokens(content) + estimateTokens(label) + MESSAGE_OVERHEAD_TOKENS,
    })
  }

  return {
    outline,
    targetIndex,
    targetText,
    cards,
    followingText,
    followingIds: usedFollowingIds,
    hasMoreFollowing,
  }
}

const OUTLINE_SECTION_HEAD = '【大纲】（全文结构，用于把握整体走向与各节边界；不要把它当正文复述）'

/** 大纲段在 prompt 里的完整文本（buildUser 与预算估算共用同一份拼装） */
function outlineSectionText(content: string): string {
  return `${OUTLINE_SECTION_HEAD}\n${content}`
}

function targetSectionLabel(input: BuildPromptInput, prepared: Prepared): string {
  const no = prepared.targetIndex + 1
  if (metaOf(input).allowEmptyTarget) {
    return `【目标段落】（第 ${no} 段，是当前文档已经写到的地方，请从这里接着往下写）`
  }
  return `【目标段落】（第 ${no} 段，需要处理的就是这一段）`
}

function buildSystem(input: BuildPromptInput): string {
  // 用户在设置里写了系统提示词就用他的（用于固定文风/身份），否则用内置默认
  const custom = input.settings?.systemPrompt?.trim()
  const base = custom ? custom : SYSTEM_BASE
  // 动作自己的附加规则（例如续写要求「不要重复已有内容」）也由用户配置
  const extra = (metaOf(input).systemExtra ?? '').trim()
  return extra ? `${base}\n${extra}` : base
}

function buildUser(input: BuildPromptInput, prepared: Prepared, followingText: string, hasMoreFollowing: boolean): string {
  const parts: string[] = []
  parts.push(`【任务】\n${taskCopy(input).instruction}`)

  // 大纲紧跟任务之后、上下文之前，单独成段：它是结构指令，混进【上下文】会被当成素材复述
  if (prepared.outline) {
    parts.push(outlineSectionText(prepared.outline.content))
  }

  if (prepared.cards.length > 0) {
    const blocks = prepared.cards.map((c, i) => `[上下文 ${i + 1}｜${c.label}]\n${c.content}`)
    parts.push(`【上下文】（按顺序提供，用于理解和衔接；不要直接复述）\n${blocks.join('\n\n')}`)
  }

  const emptyText = metaOf(input).allowEmptyTarget ? '（这一段还是空的，请直接开始写）' : '（这一段是空的）'
  const targetText = prepared.targetText || emptyText
  parts.push(`${targetSectionLabel(input, prepared)}\n${targetText}`)

  if (followingText) {
    const more = hasMoreFollowing ? '，后面还有内容未列出' : ''
    parts.push(`【后文】（目标段落之后已有的文字，只用于衔接${more}；不要重写、不要重复）\n${followingText}`)
  }

  return parts.join('\n\n')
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
    Number.isFinite(rawTotal) && rawTotal > 0
      ? Math.min(CONTEXT_WINDOW_MAX, Math.floor(rawTotal))
      : CONTEXT_WINDOW_DEFAULT
  // 预留输出 = 请求体真正发出的 max_tokens（含无效值回退默认值），两处口径必须一致
  const reserve = reserveOverride ?? effectiveMaxTokens(settings?.maxTokens)
  // 用 total 再兜一次底：maxTokens 配得比窗口还大时，total - reserve 会变成负数，
  // 光靠 MIN_USABLE_TOKENS 会把可用预算抬到超过真实窗口，裁剪阈值就失真了。
  const usable = Math.min(total, Math.max(MIN_USABLE_TOKENS, total - reserve))
  return { total, usable }
}

/**
 * 组装本次请求的 prompt。
 * 超出预算时自动裁剪：先裁 source === 'auto' 的卡（离目标最远的先裁），
 * 再裁用户手动添加的卡（后加的卡先裁），最后省略「后文」。
 * 裁掉的内容写进 trimmed，UI 可以提示用户。
 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const system = buildSystem(input)
  // 普通对话按 maxTokens 预留；FIM 才用 4096 的专用上限（见 buildFimPrompt）
  const { usable } = budgetOf(input.settings)

  let outlineLevel = OUTLINE_MAX_LEVEL
  let prepared = prepare(input, outlineLevel)
  let cards = prepared.cards
  let followingText = prepared.followingText
  const trimmed: string[] = []

  let user = buildUser(input, { ...prepared, cards }, followingText, prepared.hasMoreFollowing)
  let tokens = promptTokensOf(system, user)

  // 超预算时先砍大纲的最深层（第 3 层 → 第 2 层），再动上下文卡片。
  // 顺序有讲究：大纲是结构约束，砍掉一层比整张卡被丢弃的损失小得多，
  // 而卡片里可能有用户特意挑的素材。
  while (tokens > usable && prepared.outline && outlineLevel > 1) {
    const before = prepared.outline.content
    outlineLevel -= 1
    prepared = prepare(input, outlineLevel)
    // 大纲被砍空（或砍到第 1 层仍没变化）：不再重复裁剪。
    // 必须先按新 prepared 重建 user/tokens —— 否则后面用「没有大纲」的 prepared
    // 重建 prompt 时，大纲会无声消失，trimmed 里却没有任何说明。
    if (!prepared.outline) {
      user = buildUser(input, { ...prepared, cards }, followingText, prepared.hasMoreFollowing)
      tokens = promptTokensOf(system, user)
      trimmed.push('大纲较长，已整体省略（超出模型上下文预算）')
      break
    }
    if (prepared.outline.content === before) continue
    trimmed.push(`大纲较长，已省略第 ${outlineLevel + 1} 层条目（超出模型上下文预算）`)
    user = buildUser(input, { ...prepared, cards }, followingText, prepared.hasMoreFollowing)
    tokens = promptTokensOf(system, user)
  }

  // 自动卡按「离目标段落越远越先裁」排序（与下方注释的承诺一致）。
  // 卡上只有段落 id，这里换算成与目标段落的位置距离。
  const paragraphIndex = new Map<ID, number>()
  ;(input.paragraphs ?? []).forEach((p, i) => paragraphIndex.set(p.id, i))
  const distanceOf = (c: PreparedCard): number => {
    const pid = c.card.paragraphIds?.[0]
    const idx = pid === undefined ? undefined : paragraphIndex.get(pid)
    return idx === undefined ? Number.POSITIVE_INFINITY : Math.abs(idx - prepared.targetIndex)
  }
  const autoIds = cards
    .filter((c) => c.card.source === 'auto')
    .sort((a, b) => {
      const da = distanceOf(a)
      const db = distanceOf(b)
      if (da === db) return 0
      return da > db ? -1 : 1
    })
    .map((c) => c.card.id)
  const userIds = cards
    .filter((c) => c.card.source !== 'auto')
    .map((c) => c.card.id)
    .reverse()

  for (const id of [...autoIds, ...userIds]) {
    if (tokens <= usable) break
    const victim = cards.find((c) => c.card.id === id)
    if (!victim) continue
    cards = cards.filter((c) => c.card.id !== id)
    const kindText = victim.card.source === 'auto' ? '自动加入的上下文' : '你添加的上下文'
    trimmed.push(`已省略${kindText}「${victim.label}」（超出模型上下文预算）`)
    user = buildUser(input, { ...prepared, cards }, followingText, prepared.hasMoreFollowing)
    tokens = promptTokensOf(system, user)
  }

  if (tokens > usable && followingText) {
    followingText = ''
    trimmed.push('已省略「后文」（超出模型上下文预算）')
    user = buildUser(input, { ...prepared, cards }, followingText, false)
    tokens = promptTokensOf(system, user)
  }

  if (tokens > usable) {
    trimmed.push('目标段落本身较长，可能仍然超出模型上下文窗口，建议先精简这一段')
  }

  return {
    messages: messagesOf(system, user),
    promptPreview: previewOf(system, user),
    promptTokens: tokens,
    trimmed,
  }
}

/**
 * 预算条用的估算：返回「未裁剪」的原始需求，方便 UI 显示是否超出。
 * buildPrompt 会自动裁剪到可用预算内；这里不做裁剪。
 */
export function estimateBudget(input: BuildPromptInput): {
  used: number
  total: number
  ratio: number
  segments: { context: number; target: number }
} {
  const system = buildSystem(input)
  const prepared = prepare(input)
  const user = buildUser(input, prepared, prepared.followingText, prepared.hasMoreFollowing)
  const used = promptTokensOf(system, user)
  // total 用「可用 prompt 预算」（窗口 - 预留输出），与真实裁剪阈值一致；
  // 否则 UI 判超预算会比实际裁剪更宽松，用户会看到「没超」但生成时却被裁。
  // FIM 动作实际按 4096 预留输出，估算也要用同一口径，否则预算条会误报超预算。
  // 用 metaOf(input) 而不是 actionMeta(actionId)：必须看用户改过的动作配置
  // （动作编辑器可以把「续写」的 FIM 关掉或改成替换本段），否则预算口径又和实际 run 分叉。
  // 已知偏差：FIM 前文为空（空文档第一段续写）时 startRun 会回退普通对话，这里仍按 FIM 估算；
  // 那种情况下用户面前也没有可裁的上下文，误差只影响提示数字。当前 UI 的调用方固定传 'polish'，
  // 走的是普通对话口径；这个分支是给「按真实动作估算」的调用方准备的。
  // 另一处已知偏差：used / segments 仍按普通对话拼装（含 system 提示词、【任务】指令与消息开销），
  // 而 FIM 请求只发前文/后文，所以对真实 FIM 动作估算的 used 会偏高（偏保守，只会多提示超预算）。
  const fim = shouldUseFim(metaOf(input), input.settings)
  const { usable: total } = budgetOf(input.settings, fim ? fimReserveOf(input.settings) : undefined)
  // 大纲是结构约束、属于「上下文」这一块，token 要计进 context 段：
  // 否则它会落进 target 段，用户看到「目标段落很占 token」而实际是大纲占的。
  const outlineTokens = prepared.outline
    ? estimateTokens(outlineSectionText(prepared.outline.content)) + MESSAGE_OVERHEAD_TOKENS
    : 0
  const context = prepared.cards.reduce((n, c) => n + c.tokens, 0) + outlineTokens
  // target 段 = 「除上下文卡之外的全部开销」：任务指令、目标段落、后文、系统提示词、
  // 段落标签与消息开销。用 used 减去 context 得到，保证两段之和恒等于 used，
  // 否则分段条会比实际用量偏小（UI 上看起来没超预算，生成时却被裁）。
  const target = Math.max(0, used - context)
  return {
    used,
    total,
    ratio: total > 0 ? used / total : 0,
    segments: { context, target },
  }
}

// ---------------- FIM 补全的 prompt ----------------

/** FIM 请求没有 system/user 消息包装，token 估算里不加消息开销 */
export interface BuiltFimPrompt {
  /** 前文：紧挨续写点的连续正文（目标段落之前的段落 + 目标段落本身），可能为空 */
  prompt: string
  /** 后文：续写点之后已有的文字，可能为空（文档末尾续写） */
  suffix: string
  /** 人能读懂、能直接复制给别的工具的预览文本 */
  promptPreview: string
  promptTokens: number
  trimmed: string[]
}

/** 截断回退系数：按 token 估算裁一次后仍超预算时，每次再缩 10% */
const TRUNCATE_SHRINK_RATIO = 0.9
/** 截断回退的最大次数：防止估算永不到位时死循环 */
const TRUNCATE_MAX_RETRY = 24

/**
 * 从头部截到预算内，保留离续写点最近的尾部。
 * 越靠后的字越重要：FIM 的 prompt 是「紧挨着光标的前文」，开头是离得最远的那几段。
 */
function truncateHeadToBudget(text: string, budget: number): string {
  const total = estimateTokens(text)
  if (total <= budget) return text
  const chars = Array.from(text)
  let keep = Math.max(1, Math.floor((chars.length * budget) / Math.max(1, total)))
  let out = keep >= chars.length ? text : chars.slice(chars.length - keep).join('')
  // 估算本身不精确，按比例回退几次直到真的进预算；最多 24 次，避免死循环
  let guard = 0
  while (estimateTokens(out) > budget && keep > 1 && guard < TRUNCATE_MAX_RETRY) {
    keep = Math.max(1, Math.floor(keep * TRUNCATE_SHRINK_RATIO))
    out = chars.slice(chars.length - keep).join('')
    guard++
  }
  return `…${out.replace(/^\s+/, '')}`
}

/**
 * 组装 FIM 补全用的「前文 + 后文」。
 *
 * 和 buildPrompt 的根本区别：FIM 没有 system / user / 指令位，prefix 必须是紧挨着续写点的
 * 连续正文。所以这里不拼【任务】和上下文卡片，只从目标段落往前取「连续被启用卡片覆盖」的段落：
 * 中间缺一段就停（再往前的内容和续写点隔断了，塞进 prompt 反而会让模型接错地方）。
 * 备注类卡片和不相邻的段落会被省略，并在 trimmed 里如实告诉用户 —— 想带它们就关掉 FIM。
 */
export function buildFimPrompt(input: BuildPromptInput): BuiltFimPrompt {
  const paragraphs = input.paragraphs ?? []
  const targetIndex = resolveTargetIndex(input)
  const targetText = (input.target?.text ?? '').trim()
  const prepared = prepare(input)
  const trimmed: string[] = []

  const covered = new Map<ID, ContextCard>()
  const noteLabels: string[] = []
  const outlineLabels: string[] = []
  const looseLabels: string[] = []
  for (const card of input.contextCards ?? []) {
    if (card.enabled === false) continue
    const label = (card.label ?? '').trim() || defaultLabelOf(card.kind)
    const ownIds = card.paragraphIds ?? []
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

  // 从目标段落往前取连续覆盖的段落；空段落跳过（空行不构成「缺口」）
  const prefixTexts: string[] = []
  const usedIds = new Set<ID>()
  for (let i = targetIndex - 1; i >= 0; i--) {
    const p = paragraphs[i]
    if (!p) break
    const text = (p.text ?? '').trim()
    if (!text) continue
    if (!covered.has(p.id)) break
    prefixTexts.unshift(text)
    usedIds.add(p.id)
  }
  if (targetText) prefixTexts.push(targetText)
  const prefix = prefixTexts.join('\n\n')

  // 后文沿用 prepare 的裁剪结果（最多 2 段 / 800 字），它已经是紧挨续写点的连续正文。
  // 用 prepare 记录的「真正拼进去的 id」而不是重新按窗口切片：空段落和 800 字截断
  // 会让窗口内的段落实际没进 suffix，按窗口推会把它们误当成「已发送」而漏掉省略提示。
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

  const { usable } = budgetOf(input.settings, fimReserveOf(input.settings))
  let promptText = prefix
  let suffixText = suffix
  let tokens = estimateTokens(promptText) + estimateTokens(suffixText)
  let prefixTruncated = false
  let suffixDropped = false

  if (tokens > usable) {
    // 先保后文（接缝那几段比开头重要），把前文开头截掉
    const suffixTokens = estimateTokens(suffixText)
    promptText = truncateHeadToBudget(prefix, Math.max(1, usable - suffixTokens))
    prefixTruncated = promptText !== prefix
    tokens = estimateTokens(promptText) + suffixTokens
  }
  if (tokens > usable && suffixText) {
    suffixText = ''
    suffixDropped = true
    // 后文丢掉后预算变宽：必须按完整可用预算重裁前文，
    // 否则会保留上一轮按「usable - suffixTokens」截出的一小截，等于白丢后文。
    promptText = truncateHeadToBudget(prefix, usable)
    prefixTruncated = promptText !== prefix
    tokens = estimateTokens(promptText)
  }
  // 提示必须按最终状态写：先丢后文、再把前文恢复成全长的场景，
  // 不能还留着「前文过长，已省略开头部分」这句和实际发送内容矛盾的话。
  if (prefixTruncated) trimmed.push('前文过长，已省略开头部分（超出模型上下文预算）')
  if (suffixDropped) trimmed.push('已省略「后文」（超出模型上下文预算）')
  if (tokens > usable) {
    trimmed.push('目标段落本身较长，可能仍然超出模型上下文预算，建议先精简这一段')
  }

  const promptPreview = [
    '【FIM 前文】',
    promptText || '（空）',
    '',
    '【FIM 后文】',
    suffixText || '（空：续写点之后没有文字）',
  ].join('\n')

  return { prompt: promptText, suffix: suffixText, promptPreview, promptTokens: tokens, trimmed }
}
