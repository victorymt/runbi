// ============================================================
// 语义偏离检查：对照大纲读一遍正文，指出哪些地方写得偏离了对应条目。
//
// 为什么必须「显式触发」：结构一致性（覆盖 / 映射 / 顺序）能本地免费算，
// 语义一致性必须调模型。若做成自动检测，用户每次打开文档都是一片提示，
// 很快就会学会无视所有提示 —— 那比不提示更糟。
//
// 为什么非流式：结果要按条目结构化返回（哪一条、多严重），
// 流式反而要自己做半截 JSON 的容错，收益为零。
// ============================================================

import type {
  AiErrorInfo,
  AiSettings,
  ChatMessage,
  ID,
  OutlineCheckIssue,
  OutlineNode,
  Paragraph,
} from '../types.ts'
import { isAiConfigured, requestChatOnce } from './chat-once.ts'
import { effectiveMaxTokens } from './limits.ts'
import { MESSAGE_OVERHEAD_TOKENS, estimateTokens } from './token.ts'
import { parseModelJson } from './model-json.ts'
import { fitParagraphs, outlineTokenBudget } from './outline-extract.ts'

/**
 * 检查场景自己的固定开销：与提取的提示词长度不同，别复用同一个数。
 * 按两条消息整体估算，user 里的 `【大纲】（共 N 条）` / `【正文】（共 M 段）` 骨架自然算进来；
 * 段落的 `【第 N 段】` 由 fitParagraphs 按每段计，这里不重复。
 */
export const CHECK_RESERVE_TOKENS = buildOutlineCheckMessages([], []).reduce(
  (n, m) => n + estimateTokens(m.content) + MESSAGE_OVERHEAD_TOKENS,
  0,
)

/** 检查请求的超时：和提取同一量级（一次非流式 chat） */
export const OUTLINE_CHECK_TIMEOUT_MS = 60_000
/** 最多采纳多少条问题：模型偶尔会一次吐出几十条，全展示反而淹没了重点 */
export const OUTLINE_CHECK_MAX_ISSUES = 20
/** summary 长度上限 */
export const OUTLINE_CHECK_SUMMARY_MAX = 300
/** 单条说明长度上限 */
export const OUTLINE_CHECK_DETAIL_MAX = 200
/**
 * 至少留给正文的 token 预算；低于这个数就别发请求了。
 * 注意单位是 token，和 fitParagraphs 里 `Math.max(200, budget)` 的 200（字符）不是一回事。
 */
export const MIN_CHECK_BODY_TOKENS = 200

export interface OutlineCheckPayload {
  summary: string
  issues: OutlineCheckIssue[]
}

export interface CheckOutlineOptions {
  settings: AiSettings
  nodes: OutlineNode[]
  paragraphs: Paragraph[]
  signal?: AbortSignal
  /** 超时时间，默认 OUTLINE_CHECK_TIMEOUT_MS；测试里压小以便驱动超时分支 */
  timeoutMs?: number
}

export interface CheckOutlineResult {
  ok: boolean
  summary?: string
  issues?: OutlineCheckIssue[]
  /** 正文被截断时如实告知覆盖范围（禁止静默只查前一半） */
  covered?: { used: number; total: number }
  truncated?: boolean
  error?: AiErrorInfo
}

/** 截断到 n 个字符（按码位，不劈开 emoji / 生僻字） */
function clip(text: string, max: number): string {
  const chars = Array.from(text.trim())
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
}

/**
 * 大纲在提示词里的编号化文本：`#1 第一章` / `#2   1.1 豆浆摊`。
 *
 * 为什么要显式 `#序号`：模型必须能用同一个坐标系回指「是哪一条」。
 * 只给缩进层级，模型只能复述标题，标题一改就映射不回来。
 */
export function outlineNumberedText(nodes: OutlineNode[]): string {
  return nodes
    .map((node, index) => {
      const indent = '  '.repeat(node.level - 1)
      return `${indent}#${index + 1} ${node.title}`
    })
    .join('\n')
}

/** 组装检查用的对话消息。导出给测试直接断言提示词内容。 */
export function buildOutlineCheckMessages(nodes: OutlineNode[], paragraphs: Paragraph[]): ChatMessage[] {
  const system = [
    '你是一位中文写作结构编辑。任务是对照大纲，检查正文内容有没有写偏离。',
    '检查规则：',
    '1. 只判断「正文这一段实际写了什么」与「大纲这一条约定要写什么」是否一致，不要评判文笔、节奏、用词。',
    '2. 只报告确实偏离的地方；没有偏离就返回空数组，不要为了凑数硬找。',
    '3. 每条问题写清楚：哪里偏了、偏成什么了、大纲原本要的是什么。不要给改写稿。',
    '输出规则（必须严格遵守）：',
    '1. 只输出一个 JSON 对象，不要输出解释、注释、代码块标记。',
    '2. JSON 形状：{"summary":"一句话总体判断","issues":[{"node":3,"severity":"major","detail":"..."}]}',
    '3. node 是大纲条目的编号（上面 #后面的数字）；整体性问题用 0。',
    '4. severity 只能是 "major"（明显跑偏）或 "minor"（略有出入）。',
    '5. summary 不超过 80 字；detail 不超过 100 字。',
  ].join('\n')
  const numbered = paragraphs.map((p, i) => `【第 ${i + 1} 段】${p.text ?? ''}`).join('\n\n')
  const user = [
    `【大纲】（共 ${nodes.length} 条，#后面的数字是条目编号）`,
    outlineNumberedText(nodes),
    `【正文】（共 ${paragraphs.length} 段）`,
    numbered,
  ].join('\n\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/**
 * 把模型返回的原始 JSON 转成清洗过的问题列表。
 *
 * 脏数据全在这里拦下：序号越界/非整数直接丢（否则会把问题挂到不存在的条目上），
 * severity 只认 major/minor，说明与总体判断都截断，条数设上限。
 */
export function normalizeCheckPayload(parsed: unknown, nodes: OutlineNode[]): OutlineCheckPayload {
  if (!parsed || typeof parsed !== 'object') return { summary: '', issues: [] }
  const raw = parsed as { summary?: unknown; issues?: unknown }
  const summary = typeof raw.summary === 'string' ? clip(raw.summary, OUTLINE_CHECK_SUMMARY_MAX) : ''
  const list = Array.isArray(raw.issues) ? raw.issues : []
  const issues: OutlineCheckIssue[] = []
  for (const item of list) {
    if (issues.length >= OUTLINE_CHECK_MAX_ISSUES) break
    if (!item || typeof item !== 'object') continue
    const r = item as { node?: unknown; severity?: unknown; detail?: unknown }
    const detail = typeof r.detail === 'string' ? clip(r.detail, OUTLINE_CHECK_DETAIL_MAX) : ''
    // 没写清哪里偏了的条目没有可操作性，直接丢
    if (!detail) continue
    // node 缺省 → 整体问题（0）；给了但不像编号（小数/字符串/负数）→ 直接丢，
    // 否则脏输入会被当成「整体问题」混进结果里，用户看到的结论就错位了
    let index = 0
    if (r.node === undefined || r.node === null) index = 0
    else if (typeof r.node === 'number' && Number.isInteger(r.node) && r.node >= 0) index = r.node
    else continue
    // node 是 1-based 编号；0 表示整体问题，越界一律丢
    const node = index >= 1 && index <= nodes.length ? nodes[index - 1] : null
    if (index !== 0 && !node) continue
    issues.push({
      id: `i-${issues.length}`,
      nodeId: node?.id ?? null,
      // 标题存快照：节点之后被删掉，这条结论仍然读得懂
      nodeTitle: node?.title ?? '',
      severity: r.severity === 'major' ? 'major' : 'minor',
      detail,
    })
  }
  return { summary, issues }
}

/**
 * 对照大纲检查正文。永不 throw，失败通过 result.error 返回。
 */
export async function checkOutlineDeviation(opts: CheckOutlineOptions): Promise<CheckOutlineResult> {
  const { settings, nodes, paragraphs } = opts
  if (!nodes.length) {
    return { ok: false, error: { kind: 'unknown', message: '还没有大纲，先提取一份再检查。' } }
  }
  if (!paragraphs.length || paragraphs.every((p) => !(p.text ?? '').trim())) {
    return { ok: false, error: { kind: 'unknown', message: '正文还是空的，先写几段再检查。' } }
  }
  // 接口没配齐就别白跑截断与提示词拼装（24k 字），直接给同一句引导
  if (!isAiConfigured(settings)) {
    return { ok: false, error: { kind: 'unknown', message: '还没有配置 AI 接口，先去设置里填地址和 Key。' } }
  }
  // 大纲本身也占输入：50 条中等长度的节点就近千 token。不先扣掉，小窗口下正文按满额
  // 发出去、叠加大纲照样超窗口，用户还是完成不了一次检查
  const nodeTokens = estimateTokens(outlineNumberedText(nodes))
  const budgetTokens = outlineTokenBudget(settings, CHECK_RESERVE_TOKENS) - nodeTokens
  // 大纲自己就把窗口吃光时，正文怎么裁都发不出去：直接给能操作的结论，别再打一次必然 400 的请求
  if (budgetTokens < MIN_CHECK_BODY_TOKENS) {
    return {
      ok: false,
      error: {
        kind: 'context',
        message: '大纲太长，这次检查装不下正文了。先把大纲合并精简，或在设置里调大上下文窗口。',
      },
    }
  }
  const { used, truncated } = fitParagraphs(paragraphs, budgetTokens)
  const covered = { used: used.length, total: paragraphs.length }
  const messages = buildOutlineCheckMessages(nodes, used)

  const res = await requestChatOnce({
    settings,
    messages,
    temperature: 0.1,
    timeoutMs: opts.timeoutMs ?? OUTLINE_CHECK_TIMEOUT_MS,
    label: '检查',
    maxTokens: effectiveMaxTokens(settings.maxTokens),
    truncationHint: '模型的输出被截断了。把设置里的「max_tokens」调大，或缩短正文后重试。',
    signal: opts.signal,
  })
  if (!res.ok) return { ok: false, error: res.error, covered, truncated }
  const content = res.content ?? ''

  const parsed = parseModelJson(content)
  if (!parsed) {
    return {
      ok: false,
      error: {
        kind: 'parse',
        message: '模型没有返回可解析的检查结果，重试一次或换一个模型。',
        detail: content.slice(0, 400),
      },
      covered,
      truncated,
    }
  }
  const payload = normalizeCheckPayload(parsed, nodes)
  // 没有 summary 也没有问题：说明模型没按格式回，不能当成「一切正常」糊弄过去
  if (!payload.summary && !payload.issues.length) {
    return {
      ok: false,
      error: {
        kind: 'parse',
        message: '没能从返回里读出检查结论，重试一次或换一个模型。',
        detail: content.slice(0, 400),
      },
      covered,
      truncated,
    }
  }
  return { ok: true, summary: payload.summary, issues: payload.issues, covered, truncated }
}

/** 检查结果里「哪些节点被标了跑偏」——供节点行徽标使用 */
export function deviatingNodeIds(issues: OutlineCheckIssue[], dismissed: ID[]): Set<ID> {
  const skip = new Set(dismissed)
  const out = new Set<ID>()
  for (const issue of issues) {
    if (skip.has(issue.id)) continue
    if (issue.nodeId) out.add(issue.nodeId)
  }
  return out
}
