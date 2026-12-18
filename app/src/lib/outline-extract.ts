// ============================================================
// 从正文分批提取结构化大纲，每批返回完整 JSON。
//
// 为什么非流式：大纲是一棵小树，需要一次性拿到完整 JSON 才能校验结构。
// 流式反而要自己做"半截 JSON"的容错，收益为零。
//
// 为什么要求模型一并返回段落映射：没有「节点覆盖第几段」这个信息，
// 「正文待同步 / 游离段落」这些标注根本算不出来，是本功能的技术地基。
// ============================================================

import type { AiErrorInfo, AiSettings, ChatMessage, OutlineNode, Paragraph } from '../types.ts'
import { effectiveMaxTokens } from './limits.ts'
import { budgetOf } from './context.ts'
import { isAiConfigured, requestChatOnce } from './chat-once.ts'
import { MESSAGE_OVERHEAD_TOKENS, estimateTokens } from './token.ts'
import { parseModelJson } from './model-json.ts'
import { normalizeOutlineNodes, OUTLINE_MAX_NODES } from './outline.ts'

/** 提取请求的超时：大纲请求比普通生成短，超时给 60s 足够 */
export const OUTLINE_TIMEOUT_MS = 60_000
/** 每批正文的字符上限，余下段落另起一批 */
export const OUTLINE_INPUT_MAX_CHARS = 24_000
/** 算不出窗口时的 token 兜底（约等于 24k 字中文） */
export const OUTLINE_INPUT_MAX_TOKENS_FALLBACK = 21_600

export interface ExtractOutlineOptions {
  settings: AiSettings
  paragraphs: Paragraph[]
  signal?: AbortSignal
  /** 仅重提一章时，其他章节的条目仍占用大纲总额度。 */
  retainedNodes?: number
  /** 超时时间，默认 OUTLINE_TIMEOUT_MS；测试里压小以便驱动超时分支 */
  timeoutMs?: number
  onProgress?: (progress: { batch: number; total: number }) => void
}

export interface ExtractOutlineResult {
  ok: boolean
  nodes?: OutlineNode[]
  /** 是否有单段正文只能发送开头 */
  truncated?: boolean
  /** 实际送入模型的非空段落数 / 本次范围内的非空段落数 */
  covered?: { used: number; total: number }
  clippedParagraphIds?: string[]
  error?: AiErrorInfo
}

/** 组装提取用的对话消息。导出给测试直接断言提示词内容。 */
export function buildOutlineMessages(paragraphs: Paragraph[]): ChatMessage[] {
  const numbered = paragraphs.map((p, i) => `【第 ${i + 1} 段】${p.text ?? ''}`).join('\n\n')
  const system = [
    '你是一位中文写作结构编辑。任务是从给定正文里提炼出一份能当「结构契约」用的大纲。',
    '切分原则（最重要，先想清楚怎么切再动手）：',
    '- 按**内容的自然断点**切，不要一段一条：场景换了、话题转了、时间跳了、人物换了，才算一个新条目。',
    '- 相邻几段讲同一件事时，合成一个条目（用 paragraphs 把这几段都列进去），不要拆开。',
    '- 篇幅决定条目数：3–6 段通常 2–3 个条目；7–15 段通常 3–5 个；更长的按思想层次给，不要超过 10 个。',
    '- 有明显总分关系时才分两层（章下面再分节），不要为了凑层级硬造；三层极少用。',
    // 不写死这条，模型会给父级留空 paragraphs：侧栏每个章都显示「尚无正文 / 0 段」，
    // 「跳到正文」按钮也消失，层级大纲等于把新增的定位能力废掉
    '- 父级必须覆盖它下面所有子级的段落（父级与子级允许重叠），子级只覆盖自己那几段。',
    '标题要求：',
    '- 写「这一节实际讲了什么」：带上具体的人/物/地点/事件，让人只看标题就知道内容。',
    '- 例：写「豆浆摊的清晨与老周」而不是「第一部分」；写「老周码报纸、绳子缠三圈」而不是「细节描写」。',
    '- 禁止空话套话：「开头」「结尾」「内容概括」「场景描写」「人物介绍」「第 X 部分」「（第 1–2 段）」都不允许出现在标题里。',
    '- 不超过 20 个汉字，不要照抄整句原文；不要写段落序号或标点收尾。',
    '输出规则（必须严格遵守）：',
    '1. 只输出一个 JSON 对象，不要输出解释、注释、代码块标记。',
    '2. JSON 形状：{"nodes":[{"title":"...","level":1,"paragraphs":[1,2],"note":"..."}]}',
    '3. level 只能是 1、2、3，第一项必须是 1，且层级只能逐级加深（不能从 1 直接跳到 3）。',
    '4. paragraphs 是该条覆盖的段落序号数组（从 1 起，升序）；同一层的条目之间不重叠、不遗漏，父级则重复列出子级的段落。',
    '5. note 可选：一句话说明这一节的作用或写法要求（不超过 40 字）。',
    '6. 不要新增正文里没有的内容。',
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: `【正文】（共 ${paragraphs.length} 段）\n\n${numbered}` },
  ]
}

/**
 * 单段最多占多少预算：首段就是几十万字时不能整段发出去（会直接超模型窗口）。
 * 取总预算的一半，保证至少还能带上后面几段的结构信息。
 */
export const OUTLINE_PARA_MAX_CHARS = Math.floor(OUTLINE_INPUT_MAX_CHARS / 2)
/** 每段在提示词里的额外开销：`【第 N 段】` 前缀 + 段间空行，按 12 字符估 */
const PARA_WRAPPER_CHARS = 12
/** 同一份开销按 token 估（`【第 N 段】` 里全是汉字与数字，给 10 足够） */
const PARA_WRAPPER_TOKENS = 10

/**
 * 系统提示词 + 消息包装的固定开销，从可用预算里先扣掉。
 * 由提示词本身估算而不是写死数字：提示词加几条规则就会变长，写死的话预算会静默多算给正文。
 */
export const OUTLINE_RESERVE_TOKENS = buildOutlineMessages([]).reduce(
  (total, message) => total + estimateTokens(message.content) + MESSAGE_OVERHEAD_TOKENS, 0,
)

/**
 * 这次提取最多能送多少 token 正文：按设置里的上下文窗口折算，扣掉系统提示词与输出预留。
 * 只按固定字符数发的话，窗口配成 8k / 16k 的模型每次必然 400 上下文超长，
 * 而用户看到的是「模型名不对」，跟真实原因完全对不上。
 */
export function outlineTokenBudget(settings: AiSettings, reserveTokens?: number): number {
  const output = effectiveMaxTokens(settings.maxTokens)
  const { total } = budgetOf(settings, output)
  return Math.max(0, total - output - (reserveTokens ?? OUTLINE_RESERVE_TOKENS))
}

/**
 * 按预算截断正文（按段落截，不切半个段落；单段超长时截断该段）。
 *
 * 两道闸门同时生效：字符闸门（窗口很大也别敞开发，24k 字够提炼出结构了）
 * 与 token 闸门（小窗口模型不能爆）。
 */
export function fitParagraphs(
  paragraphs: Paragraph[],
  /** 可用 token 预算；缺省按默认窗口算，测试可直接注入小预算 */
  budgetTokens: number = OUTLINE_INPUT_MAX_TOKENS_FALLBACK,
  start = 0,
): { used: Paragraph[]; truncated: boolean } {
  let totalChars = 0
  let totalTokens = 0
  let truncated = false
  const used: Paragraph[] = []
  for (let i = start; i < paragraphs.length; i++) {
    const p = paragraphs[i]
    let text = p.text ?? ''
    // 只取足够容纳上限个码点的 UTF-16 单元，避免对超长粘贴内容分配整段数组。
    let chars = Array.from(text.slice(0, OUTLINE_PARA_MAX_CHARS * 2 + 1))
    // 单段超长：截断这一段（保留开头，结构信息通常在前面）
    if (chars.length > OUTLINE_PARA_MAX_CHARS) {
      text = chars.slice(0, OUTLINE_PARA_MAX_CHARS).join('') + '…'
      chars = Array.from(text)
      truncated = true
    }
    const cost = chars.length + PARA_WRAPPER_CHARS
    const tokens = estimateTokens(text) + PARA_WRAPPER_TOKENS
    if (totalChars + cost > OUTLINE_INPUT_MAX_CHARS || totalTokens + tokens > budgetTokens) {
      truncated = true
      // 单段也可能超出小模型窗口，按 token 估算找能容纳省略号的最长前缀。
      if (!used.length) {
        let low = 0
        let high = chars.length
        while (low < high) {
          const mid = Math.ceil((low + high) / 2)
          if (estimateTokens(`${chars.slice(0, mid).join('')}…`) + PARA_WRAPPER_TOKENS <= budgetTokens) low = mid
          else high = mid - 1
        }
        used.push({ ...p, text: `${chars.slice(0, low).join('')}…` })
      }
      break
    }
    used.push(text === (p.text ?? '') ? p : { ...p, text })
    totalChars += cost
    totalTokens += tokens
  }
  return { used, truncated }
}

/** 模型返回的 paragraphs 是「第几段」序号数组 → 转成段落 id */
export function mapParagraphIndexes(raw: unknown, paragraphs: Paragraph[]): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<number>()
  for (const item of raw) {
    // 只接受 number 或纯数字字符串：Number(true)===1、Number(['2'])===2 会把脏输入
    // 误解释成合法序号，映射出不存在的段落
    let n: number
    if (typeof item === 'number') {
      n = item
    } else if (typeof item === 'string' && /^\d+$/.test(item.trim())) {
      n = Number(item.trim())
    } else {
      continue
    }
    if (!Number.isInteger(n) || n < 1 || n > paragraphs.length || seen.has(n)) continue
    seen.add(n)
    out.push(paragraphs[n - 1].id)
  }
  return out
}

/**
 * 把模型返回的原始 JSON 转成合法节点数组。
 * 序号 → 段落 id 的换算必须用「实际发给模型的那批段落」，否则截断时会错位。
 */
export function nodesFromModelJson(parsed: unknown, usedParagraphs: Paragraph[]): OutlineNode[] {
  if (!parsed || typeof parsed !== 'object') return []
  const source = Array.isArray(parsed) ? parsed : (parsed as { nodes?: unknown }).nodes
  const rawNodes = Array.isArray(source) ? source : []
  const shaped = rawNodes.slice(0, OUTLINE_MAX_NODES).map((item) => {
    if (!item || typeof item !== 'object') return null
    const r = item as { title?: unknown; level?: unknown; paragraphs?: unknown; note?: unknown }
    return {
      title: typeof r.title === 'string' ? r.title : '',
      level: typeof r.level === 'number' ? r.level : 1,
      paragraphIds: mapParagraphIndexes(r.paragraphs, usedParagraphs),
      note: typeof r.note === 'string' ? r.note : undefined,
    }
  })
  return normalizeOutlineNodes(shaped.filter(Boolean))
}

/**
 * 从正文提取大纲。永不 throw，失败通过 result.error 返回。
 */
async function extractBatch(opts: ExtractOutlineOptions, paragraphs: Paragraph[]): Promise<ExtractOutlineResult> {
  const { settings } = opts
  const res = await requestChatOnce({
    settings,
    messages: buildOutlineMessages(paragraphs),
    temperature: 0.2,
    timeoutMs: opts.timeoutMs ?? OUTLINE_TIMEOUT_MS,
    label: '提取',
    // 不传 max_tokens 就由厂商默认（常见 4096）决定输出上限；大纲是长 JSON，
    // 文章一大就容易被截断成半截 JSON，报「解析失败」而真因是输出长度
    maxTokens: effectiveMaxTokens(settings.maxTokens),
    truncationHint:
      '模型的输出被截断了（还没输出完就到了长度上限）。把设置里的「max_tokens」调大，或把文章分成几段分别提取大纲。',
    signal: opts.signal,
  })
  if (!res.ok) return { ok: false, error: res.error }
  const content = res.content ?? ''
  const parsed = parseModelJson(content)
  if (!parsed) {
    return {
      ok: false,
      error: { kind: 'parse', message: '模型没有返回可解析的大纲，重试一次或换一个模型。', detail: content.slice(0, 400) },
    }
  }
  const raw = Array.isArray(parsed) ? parsed : (parsed as { nodes?: unknown }).nodes
  if (Array.isArray(raw) && raw.length > OUTLINE_MAX_NODES) return tooManyNodes()
  const nodes = nodesFromModelJson(parsed, paragraphs)
  if (!nodes.length) {
    return { ok: false, error: { kind: 'parse', message: '没能从这段正文里识别出结构，可以先手动加几条。' } }
  }
  return { ok: true, nodes }
}

function tooManyNodes(retained = 0): { ok: false; error: AiErrorInfo } {
  if (retained >= OUTLINE_MAX_NODES) {
    return { ok: false, error: { kind: 'context', message: '其他章节已占满大纲条目额度，请先精简其他章节再重提本章。' } }
  }
  const message = retained
    ? `其他章节已占用 ${retained} 个条目，本章最多可容纳 ${OUTLINE_MAX_NODES - retained} 个。请精简大纲后重试。`
    : `提取结果超过 ${OUTLINE_MAX_NODES} 个条目，可以分章提取。`
  return { ok: false, error: { kind: 'context', message } }
}

// 预计请求数与发送共用分批逻辑，避免小窗口或单段超长时低估费用。
function planBatches(paragraphs: Paragraph[], settings: AiSettings, retained: number) {
  const batches: Paragraph[][] = []
  const clippedParagraphIds: string[] = []
  const budget = outlineTokenBudget(settings)
  if (budget < 128) {
    return { ok: false, error: { kind: 'context' as const, message: '提取大纲的上下文不足，请调小 max_tokens 或增大上下文窗口。' } }
  }
  for (let start = 0; start < paragraphs.length;) {
    // 每个成功的批次至少有一个条目，超过上限的任务不应再产生请求费用。
    if (batches.length + retained >= OUTLINE_MAX_NODES) return tooManyNodes(retained)
    const { used } = fitParagraphs(paragraphs, budget, start)
    used.forEach((p, i) => {
      if (p !== paragraphs[start + i]) clippedParagraphIds.push(p.id)
    })
    batches.push(used)
    start += used.length
  }

  return { batches, clippedParagraphIds }
}

function prepareExtraction(input: Paragraph[], settings: AiSettings, retained: number) {
  const paragraphs = input.filter((p) => (p.text ?? '').trim())
  if (!paragraphs.length) {
    return { error: { kind: 'unknown' as const, message: '正文还是空的，先写几段再提取。' } }
  }
  if (!isAiConfigured(settings)) {
    return { error: { kind: 'unknown' as const, message: '还没有配置 AI 接口，先去设置里填地址和 Key。' } }
  }
  const plan = planBatches(paragraphs, settings, retained)
  if (plan.error) return { error: plan.error }
  return { ...plan, paragraphs }
}

export function outlineRequestEstimate(paragraphs: Paragraph[], settings: AiSettings, retained = 0) {
  const plan = prepareExtraction(paragraphs, settings, retained)
  if (plan.error) return { count: 0, issue: plan.error.message }
  return { count: plan.batches.length, issue: '' }
}

export async function extractOutline(opts: ExtractOutlineOptions): Promise<ExtractOutlineResult> {
  const { settings, signal } = opts
  const retained = opts.retainedNodes ?? 0
  const plan = prepareExtraction(opts.paragraphs, settings, retained)
  if (plan.error) return { ok: false, error: plan.error }
  const { paragraphs, batches, clippedParagraphIds } = plan
  const nodes: OutlineNode[] = []
  for (const [index, batch] of batches.entries()) {
    if (signal?.aborted) return { ok: false, error: { kind: 'aborted', message: '提取被取消了。' } }
    opts.onProgress?.({ batch: index + 1, total: batches.length })
    const result = await extractBatch(opts, batch)
    if (!result.ok || !result.nodes) {
      const error = result.error
      if (error && batches.length > 1 && error.kind !== 'aborted') {
        return { ok: false, error: { ...error, message: `第 ${index + 1}/${batches.length} 批提取失败。${error.message}` } }
      }
      return result
    }
    nodes.push(...result.nodes)
    if (retained + nodes.length + batches.length - index - 1 > OUTLINE_MAX_NODES) return tooManyNodes(retained)
  }
  return {
    ok: true,
    nodes,
    covered: { used: paragraphs.length, total: paragraphs.length },
    truncated: clippedParagraphIds.length > 0,
    clippedParagraphIds,
  }
}
