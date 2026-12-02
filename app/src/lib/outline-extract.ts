// ============================================================
// 从正文提取结构化大纲（调一次非流式 chat 请求，解析 JSON）。
//
// 为什么非流式：大纲是一棵小树，需要一次性拿到完整 JSON 才能校验结构。
// 流式反而要自己做"半截 JSON"的容错，收益为零。
//
// 为什么要求模型一并返回段落映射：没有「节点覆盖第几段」这个信息，
// 「正文待同步 / 游离段落」这些标注根本算不出来，是本功能的技术地基。
// ============================================================

import type { AiErrorInfo, AiSettings, ChatMessage, OutlineNode, Paragraph } from '../types.ts'
import { chatCompletionsUrl, classifyHttpError, normalizeBaseUrl } from './ai.ts'
import { normalizeOutlineNodes, OUTLINE_MAX_NODES } from './outline.ts'

/** 提取请求的超时：大纲请求比普通生成短，超时给 60s 足够 */
export const OUTLINE_TIMEOUT_MS = 60_000
/** 一次最多喂给模型多少字符的正文：超出时按段落截断，并在结果里如实告知 */
export const OUTLINE_INPUT_MAX_CHARS = 24_000

export interface ExtractOutlineOptions {
  settings: AiSettings
  paragraphs: Paragraph[]
  signal?: AbortSignal
  /** 超时时间，默认 OUTLINE_TIMEOUT_MS；测试里压小以便驱动超时分支 */
  timeoutMs?: number
}

export interface ExtractOutlineResult {
  ok: boolean
  nodes?: OutlineNode[]
  /** 被截断时说明覆盖范围，UI 必须展示（禁止静默只取前一半） */
  truncated?: boolean
  /** 实际覆盖的段落数 / 总段落数 */
  covered?: { used: number; total: number }
  error?: AiErrorInfo
}

/** 组装提取用的对话消息。导出给测试直接断言提示词内容。 */
export function buildOutlineMessages(paragraphs: Paragraph[]): ChatMessage[] {
  const numbered = paragraphs.map((p, i) => `【第 ${i + 1} 段】${p.text ?? ''}`).join('\n\n')
  const system = [
    '你是一位中文写作结构编辑。任务是从给定正文里提炼出结构化大纲。',
    '输出规则（必须严格遵守）：',
    '1. 只输出一个 JSON 对象，不要输出解释、注释、代码块标记。',
    '2. JSON 形状：{"nodes":[{"title":"...","level":1,"paragraphs":[1,2],"note":"..."}]}',
    '3. level 只能是 1、2、3（章 / 节 / 条），第一项必须是 1，且层级只能逐级加深。',
    '4. paragraphs 是该条覆盖的段落序号数组（从 1 起，升序、不重叠、不遗漏）。',
    '5. title 不超过 20 个汉字，概括该部分写了什么，不要照抄原句。',
    '6. note 可选：一句话说明该部分的作用或要求（不超过 40 字）。',
    '7. 不要新增正文里没有的内容；分不清结构时就按段落顺序做平铺的一级大纲。',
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

/** 按字符预算截断正文（按段落截，不切半个段落；单段超长时截断该段） */
export function fitParagraphs(paragraphs: Paragraph[]): { used: Paragraph[]; truncated: boolean } {
  let total = 0
  let truncated = false
  const used: Paragraph[] = []
  for (const p of paragraphs) {
    let text = p.text ?? ''
    let chars = Array.from(text)
    // 单段超长：截断这一段（保留开头，结构信息通常在前面）
    if (chars.length > OUTLINE_PARA_MAX_CHARS) {
      text = chars.slice(0, OUTLINE_PARA_MAX_CHARS).join('') + '…'
      chars = Array.from(text)
      truncated = true
    }
    // 计入「前缀 + 段间分隔」的实际开销，而不是只算正文
    const cost = chars.length + PARA_WRAPPER_CHARS
    if (total + cost > OUTLINE_INPUT_MAX_CHARS) {
      truncated = true
      break
    }
    used.push(text === (p.text ?? '') ? p : { ...p, text })
    total += cost
  }
  return { used, truncated }
}

/**
 * 从模型返回里抠出 JSON 对象。
 * 真实模型经常在 JSON 前后带说明文字或 ```json 代码块，这里做宽松提取；
 * 抠不出来就返回 null（调用方给出「没能识别出结构」）。
 */
export function parseOutlineJson(raw: string): unknown | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1], text]
  for (const candidate of candidates) {
    if (!candidate) continue
    const trimmed = candidate.trim()
    // 1) 先试整个 candidate：模型经常就是纯 JSON，直接解析最准
    try {
      return JSON.parse(trimmed)
    } catch {
      // 继续尝试抠出 JSON 片段
    }
    // 2) 再按最外层括号抠：{} 优先（标准形状），模型直接返回顶层数组时用 []
    for (const [open, close] of [
      ['{', '}'],
      ['[', ']'],
    ]) {
      const start = trimmed.indexOf(open)
      const end = trimmed.lastIndexOf(close)
      if (start < 0 || end <= start) continue
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        // 试下一个边界
      }
    }
  }
  return null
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
export async function extractOutline(opts: ExtractOutlineOptions): Promise<ExtractOutlineResult> {
  const { settings, paragraphs } = opts
  if (!paragraphs.length || paragraphs.every((p) => !(p.text ?? '').trim())) {
    return { ok: false, error: { kind: 'unknown', message: '正文还是空的，先写几段再提取。' } }
  }
  if (!normalizeBaseUrl(settings.baseUrl) || !settings.apiKey.trim() || !settings.model.trim()) {
    return { ok: false, error: { kind: 'unknown', message: '还没有配置 AI 接口，先去设置里填地址和 Key。' } }
  }

  const { used, truncated } = fitParagraphs(paragraphs)
  const covered = { used: used.length, total: paragraphs.length }
  const messages = buildOutlineMessages(used)

  const controller = new AbortController()
  // 区分「超时」和「用户主动取消」：都走 AbortError，但提示语完全不同
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, opts.timeoutMs ?? OUTLINE_TIMEOUT_MS)
  // 外部取消（用户关面板 / 切文档）也要能中断。
  // 注意要检查 aborted：已经取消过的 signal 不会再触发 abort 事件，
  // 只挂监听会让请求照常发出、白烧一次额度
  const onAbort = () => controller.abort()
  if (opts.signal?.aborted) controller.abort()
  else opts.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const res = await fetch(chatCompletionsUrl(settings.baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey.trim()}` },
      body: JSON.stringify({
        model: settings.model.trim(),
        messages,
        stream: false,
        temperature: 0.2,
      }),
      signal: controller.signal,
    })
    const body = await res.text()
    if (!res.ok) return { ok: false, error: classifyHttpError(res.status, body), covered, truncated }

    let content = ''
    try {
      const json = JSON.parse(body) as {
        choices?: { message?: { content?: unknown }; text?: unknown }[]
      }
      const first = json.choices?.[0]
      if (typeof first?.message?.content === 'string') content = first.message.content
      else if (typeof first?.text === 'string') content = first.text
    } catch {
      return { ok: false, error: { kind: 'parse', message: '返回的不是 OpenAI 兼容格式，检查 baseURL。', detail: body.slice(0, 400) } }
    }

    const parsed = parseOutlineJson(content)
    if (!parsed) {
      return {
        ok: false,
        error: { kind: 'parse', message: '模型没有返回可解析的大纲，重试一次或换一个模型。', detail: content.slice(0, 400) },
        covered,
        truncated,
      }
    }
    const nodes = nodesFromModelJson(parsed, used)
    if (!nodes.length) {
      return { ok: false, error: { kind: 'parse', message: '没能从这段正文里识别出结构，可以先手动加几条。' }, covered, truncated }
    }
    return { ok: true, nodes, covered, truncated }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      if (timedOut) {
        return {
          ok: false,
          error: {
            kind: 'network',
            message: `提取超时（${Math.round((opts.timeoutMs ?? OUTLINE_TIMEOUT_MS) / 1000)} 秒），重试一次或换个更快的模型。`,
          },
          covered,
          truncated,
        }
      }
      return { ok: false, error: { kind: 'aborted', message: '提取被取消了。' }, covered, truncated }
    }
    const raw = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      error: { kind: 'network', message: '网络不通，检查接口地址和网络。', detail: raw.slice(0, 400) },
      covered,
      truncated,
    }
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}
