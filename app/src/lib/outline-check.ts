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
import { chatCompletionsUrl, classifyHttpError, normalizeBaseUrl } from './ai.ts'
import { parseModelJson } from './model-json.ts'
import { fitParagraphs } from './outline-extract.ts'

/** 检查请求的超时：和提取同一量级（一次非流式 chat） */
export const OUTLINE_CHECK_TIMEOUT_MS = 60_000
/** 最多采纳多少条问题：模型偶尔会一次吐出几十条，全展示反而淹没了重点 */
export const OUTLINE_CHECK_MAX_ISSUES = 20
/** summary 长度上限 */
export const OUTLINE_CHECK_SUMMARY_MAX = 300
/** 单条说明长度上限 */
export const OUTLINE_CHECK_DETAIL_MAX = 200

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
  if (!normalizeBaseUrl(settings.baseUrl) || !settings.apiKey.trim() || !settings.model.trim()) {
    return { ok: false, error: { kind: 'unknown', message: '还没有配置 AI 接口，先去设置里填地址和 Key。' } }
  }

  const { used, truncated } = fitParagraphs(paragraphs)
  const covered = { used: used.length, total: paragraphs.length }
  const messages = buildOutlineCheckMessages(nodes, used)

  const controller = new AbortController()
  // 区分「超时」和「用户主动取消」：都走 AbortError，但提示语完全不同
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, opts.timeoutMs ?? OUTLINE_CHECK_TIMEOUT_MS)
  // 已经取消过的 signal 不会再触发 abort 事件，只挂监听会让请求照常发出、白烧一次额度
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
        // 检查要稳定复现，不要创意
        temperature: 0.1,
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
      return {
        ok: false,
        error: { kind: 'parse', message: '返回的不是 OpenAI 兼容格式，检查 baseURL。', detail: body.slice(0, 400) },
        covered,
        truncated,
      }
    }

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
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      if (timedOut) {
        return {
          ok: false,
          error: {
            kind: 'network',
            message: `检查超时（${Math.round((opts.timeoutMs ?? OUTLINE_CHECK_TIMEOUT_MS) / 1000)} 秒），重试一次或换个更快的模型。`,
          },
          covered,
          truncated,
        }
      }
      return { ok: false, error: { kind: 'aborted', message: '检查被取消了。' }, covered, truncated }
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
