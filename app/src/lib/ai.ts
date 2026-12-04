// ============================================================
// OpenAI 兼容的流式客户端。浏览器直连（BYOK，无服务端）。
//
// 关键约束：请求头只允许 Content-Type 和 Authorization。
// 智谱 / together / groq 等严格厂商的 CORS 预检只放行
// `authorization, content-type`，多加任何 X-* 头都会导致整个请求失败。
//
// 错误必须分类到可操作的中文提示（CORS / Key / 地址 / 模型 / 限流 / 服务端）。
// ============================================================

import {
  effectiveMaxTokens,
  TEMPERATURE_DEFAULT,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
} from './limits.ts'
import type { AiErrorInfo, AiSettings, FimStreamOptions, StreamOptions } from '../types'
import { DEEPSEEK_FIM_ENDPOINT, fimModelOf, fimReserveOf, isFimActive } from './fim.ts'

/** 「测试连接」的超时：厂商/中转不响应时不能让设置页一直转圈 */
const TEST_TIMEOUT_MS = 15000

/** 清洗用户填的 baseURL：补协议、去空白/引号、去末尾斜杠、去误粘贴的 /chat/completions */
export function normalizeBaseUrl(raw: string): string {
  if (!raw) return ''
  let s = raw.trim()
  // 用户可能连引号一起复制进来
  s = s.replace(/^[`"'\s]+/, '').replace(/[`"'\s]+$/, '')
  // URL 里不该有空白（换行、空格）
  s = s.replace(/\s+/g, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  s = s.replace(/\/+$/, '')
  // 用户可能直接把完整 endpoint 填进 baseURL
  s = s.replace(/\/chat\/completions$/i, '')
  s = s.replace(/\/+$/, '')
  return s
}

/**
 * baseURL → 完整的 chat completions 地址。
 * 用 URL 拼 pathname 而不是字符串相加：baseURL 上带查询串时（如 Azure 的
 * `.../openai/deployments/y?api-version=2024-02-01`）字符串相加会拼出
 * `...?api-version=2024-02-01/chat/completions` 这种非法地址。
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return ''
  try {
    const url = new URL(base)
    url.hash = ''
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`
    return url.toString()
  } catch {
    // URL 不合法时退回字符串拼接，保持旧行为
    return `${base}/chat/completions`
  }
}

/**
 * FIM 端点的完整地址。
 * 用户填的应该就是端点本身（DeepSeek 是 https://api.deepseek.com/beta/completions，
 * 自建服务一般是 http://host:port/v1/completions），这里只做清洗：
 * 补协议、去引号/空白/末尾斜杠；末尾不是 /completions 时补上（少打一截也能用）。
 * 和 chatCompletionsUrl 一样用 URL 拼 pathname，保留查询串（Azure 风格）。
 */
export function fimCompletionsUrl(raw: string): string {
  if (!raw) return ''
  let s = raw.trim()
  s = s.replace(/^[`"'\s]+/, '').replace(/[`"'\s]+$/, '')
  s = s.replace(/\s+/g, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  try {
    const url = new URL(s)
    url.hash = ''
    // 用户可能把聊天端点整段粘进来（.../v1/chat/completions）：先去掉 chat 段再补 /completions，
    // 否则会把 prompt/suffix 发到 chat 端点，报错也看不出真正原因是「填了聊天地址」。
    const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
    url.pathname = /\/completions$/i.test(path) ? path : `${path}/completions`
    return url.toString()
  } catch {
    const base = s.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
    return /\/completions$/i.test(base) ? base : `${base}/completions`
  }
}

// ---------------- 错误分类 ----------------

function isAbortError(e: unknown): boolean {
  if (!e) return false
  const name = (e as { name?: unknown }).name
  return name === 'AbortError'
}

/** AbortSignal.timeout() 触发时抛的是 TimeoutError，不是 AbortError */
function isTimeoutError(e: unknown): boolean {
  if (!e) return false
  const name = (e as { name?: unknown }).name
  return name === 'TimeoutError'
}

function abortedError(): AiErrorInfo {
  return { kind: 'aborted', message: '已停止生成' }
}

/** 测试连接超时：和「连不上」区分开，用户才知道是对方不响应而不是自己网络不通 */
function testTimeoutError(e: unknown): AiErrorInfo {
  return {
    kind: 'network',
    message: `测试连接超时（${TEST_TIMEOUT_MS / 1000} 秒）。请检查 baseURL 是否能访问、网络是否正常，或换一个厂商。`,
    detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
  }
}

function networkError(e: unknown): AiErrorInfo {
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
  return {
    kind: 'cors',
    message:
      '无法连接接口（浏览器直连被拒绝，通常是 CORS 跨域限制或网络问题）。可换一个支持浏览器跨域的厂商，或自建一个允许跨域的中转。',
    detail,
  }
}

function parseError(detail: string): AiErrorInfo {
  return {
    kind: 'parse',
    message: '返回内容无法解析，接口可能不是 OpenAI 兼容格式。请检查 baseURL 是否指向 /v1 这类兼容地址。',
    detail,
  }
}

/** 流已经建立、读到一半断开：属于网络问题，不是 CORS */
function streamBrokenError(e: unknown): AiErrorInfo {
  const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
  return {
    kind: 'network',
    message: '生成过程中连接中断（网络不稳定或服务端主动断开）。请检查网络后重试。',
    detail,
  }
}

/** 把 HTTP 状态码 + 响应体翻译成用户能照着操作的提示 */
export function classifyHttpError(status: number, bodyText: string): AiErrorInfo {
  const detail = (bodyText || `HTTP ${status}`).slice(0, 800)

  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      message: 'API Key 无效或没有权限（401/403）。请检查 Key 是否填对、是否过期，或换一个有权限的 Key。',
      detail,
    }
  }
  if (status === 404) {
    return {
      kind: 'notfound',
      message: '接口地址不对（404）。请检查 baseURL：多数厂商需要带 /v1，末尾不要多写路径。',
      detail,
    }
  }
  if (status === 429) {
    return {
      kind: 'ratelimit',
      message: '请求太频繁或额度用完（429）。等几秒再试，或换一个 Key / 厂商。',
      detail,
    }
  }
  if (status === 402) {
    return {
      kind: 'unknown',
      message: '账户额度不足（402）。请到厂商后台充值，或换一个 Key。',
      detail,
    }
  }
  if (status >= 500) {
    return {
      kind: 'server',
      message: '服务端出错（5xx），不是你这边的问题。稍等再试，或换一个厂商。',
      detail,
    }
  }
  if (status === 400 || status === 422) {
    // 上下文超长必须排在「模型名」判断之前：OpenAI 的原文是
    // "This model's maximum context length is N tokens"，里面的 model 字样会让
    // isModelNameError 误判成「模型名不对」—— 用户拿着大文章却被告知去改模型名。
    if (isContextOverflowError(detail)) return contextOverflowInfo(detail)
    if (isModelNameError(detail)) {
      return {
        kind: 'model',
        message: '模型名不对（400）。请检查模型名是否与厂商提供的完全一致（大小写、版本号），或换一个模型。',
        detail,
      }
    }
    return {
      kind: 'unknown',
      message: '请求被拒绝了（400），可能是参数不被该模型支持。请检查模型名、max_tokens，或换一个厂商。',
      detail,
    }
  }
  return {
    kind: 'unknown',
    message: `请求失败（HTTP ${status}）。请检查接口配置后重试。`,
    detail,
  }
}

/** 上下文超长的统一回复：换窗口 / 换模型 / 少喂点上下文，三选一都是可操作的 */
function contextOverflowInfo(detail: string): AiErrorInfo {
  return {
    kind: 'context',
    message:
      '输入超出了模型的上下文窗口。可以在设置里调大「上下文窗口」并确认模型真的支持这么大，或换一个长上下文模型；也可以少带一点前文/后文，或把长文分成几段分别处理。',
    detail,
  }
}

/** 各家的「上下文超长」说法：OpenAI / DeepSeek / Anthropic / 国内中转都会回显其中一种 */
function isContextOverflowError(bodyText: string): boolean {
  const t = (bodyText || '').toLowerCase()
  return (
    /context[ _-]?length/.test(t) ||
    /maximum context/.test(t) ||
    /context[ _-]?window/.test(t) ||
    /too many tokens/.test(t) ||
    /reduce the length/.test(t) ||
    /input is too long/.test(t) ||
    /prompt is too long/.test(t) ||
    // 必须紧跟 context/length/token 才认："max_tokens exceeds the maximum allowed value"
    // 是输出长度超限，不该被提示成「输入超出上下文窗口」
    /exceeds? (?:the )?(?:maximum|model)[^.]{0,24}(?:context|length|tokens?)/.test(t) ||
    /(超出|超过).{0,8}(上下文|窗口|最大长度|上限)/.test(bodyText || '') ||
    /(输入|prompt|正文).{0,4}(过长|太长)/.test(bodyText || '')
  )
}

/**
 * 400/422 到底是「模型名错」还是「参数不被支持」。
 * 不能只对整段响应体做 /model/ 匹配：网关回显请求参数时常见
 * `unsupported_parameter: suffix is not supported for model xxx` —— 里面带 model，
 * 但真问题是接口不支持该参数。有结构化字段（code / param / type）时先看它们，
 * 没有才退回整串启发式。
 */
function isModelNameError(bodyText: string): boolean {
  // 明确「不支持这个参数」的结构化标记优先于 model 字样（suffix/prompt/temperature 都是参数）。
  // 但 param 本身就是 model 时，哪怕 code 是 invalid_value，也确实是模型名的问题。
  const structured = (bodyText.match(/"(?:code|param|type)"\s*:\s*"([^"]*)"/g) ?? []).join(' ').toLowerCase()
  if (structured) {
    if (/param"\s*:\s*"model"/.test(structured)) return true
    if (/unsupported_parameter|unsupported_value|invalid_value|suffix|prompt/.test(structured)) return false
    if (/model_not_found|model_name|invalid_model|unknown_model/.test(structured)) return true
  }
  // 只在「描述性字段」里找 model：整串匹配会被回显的请求参数
  // （如 {"error":"unsupported parameter: suffix","request":{"model":"xxx"}}）带偏
  const described = (bodyText.match(/"(?:message|detail|error)"\s*:\s*"[^"]*"/g) ?? []).join(' ')
  if (described) return /model/i.test(described)
  return /model/.test(bodyText.toLowerCase())
}

/**
 * FIM 请求的错误翻译：和 chat 分开一套，因为排查动作不一样。
 * 用户是「显式填了一个 FIM 端点」才走到这里的，404 多半是端点写错（DeepSeek 在 /beta
 * 而不是 /v1），400 则常见于「这个模型/网关不支持 prompt+suffix」。
 */
function classifyFimHttpError(status: number, bodyText: string): AiErrorInfo {
  const detail = (bodyText || `HTTP ${status}`).slice(0, 800)

  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      message: 'FIM 接口的 API Key 无效或没有权限（401/403）。FIM 端点和普通接口用同一个 Key，请检查 Key 是否填对。',
      detail,
    }
  }
  if (status === 404) {
    return {
      kind: 'notfound',
      message: `FIM 接口地址不对（404）。DeepSeek 的 FIM 端点是 ${DEEPSEEK_FIM_ENDPOINT}（不是 /v1/chat/completions）；自建服务一般是 /v1/completions。`,
      detail,
    }
  }
  if (status === 402) {
    return {
      kind: 'unknown',
      message: 'FIM 账户额度不足（402）。FIM 和聊天接口用同一个账户，请到厂商后台充值，或换一个 Key。',
      detail,
    }
  }
  if (status === 429) {
    return {
      kind: 'ratelimit',
      message: 'FIM 接口被限流或额度用完（429）。等几秒再试，或在设置里先关掉 FIM 走普通接口。',
      detail,
    }
  }
  if (status >= 500) {
    return {
      kind: 'server',
      message: 'FIM 服务端出错（5xx），不是你这边的问题。稍等再试，或在设置里先关掉 FIM 走普通接口。',
      detail,
    }
  }
  if (status === 400 || status === 422) {
    if (isContextOverflowError(detail)) return contextOverflowInfo(detail)
    if (isModelNameError(detail)) {
      return {
        kind: 'model',
        message: 'FIM 模型名不对（400）。检查「FIM 模型名」是否与厂商文档一致；留空则沿用上面的模型名。',
        detail,
      }
    }
    return {
      kind: 'unknown',
      message:
        'FIM 请求被拒绝（400）。这个接口可能不支持 prompt + suffix 形式的 FIM 补全，或 max_tokens 超出该端点限制。可以换一个支持 FIM 的端点，或在设置里关掉 FIM。',
      detail,
    }
  }
  return {
    kind: 'unknown',
    message: `FIM 请求失败（HTTP ${status}）。请检查 FIM 接口地址后重试。`,
    detail,
  }
}

// ---------------- 请求 ----------------

function headersOf(apiKey: string): Record<string, string> {
  // 只允许这两个头：严格厂商的 CORS 预检只放行 authorization, content-type
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey.trim()}`,
  }
}

/** temperature 和 max_tokens 的清洗两套请求共用，避免 FIM 和 chat 的取值规则各走各的 */
function temperatureOf(settings: AiSettings): number {
  const rawTemp = Number(settings.temperature)
  if (!Number.isFinite(rawTemp)) return TEMPERATURE_DEFAULT
  return Math.min(TEMPERATURE_MAX, Math.max(TEMPERATURE_MIN, rawTemp))
}

function maxTokensOf(settings: AiSettings): number {
  return effectiveMaxTokens(settings.maxTokens)
}

function requestBody(settings: AiSettings, messages: StreamOptions['messages'], stream: boolean): Record<string, unknown> {
  return {
    model: (settings.model ?? '').trim(),
    messages,
    stream,
    temperature: temperatureOf(settings),
    max_tokens: maxTokensOf(settings),
  }
}

/**
 * FIM 请求体：只有前文 + 后文，没有 messages、没有系统提示词（FIM 接口没有指令位）。
 * suffix 为空时直接省略这个字段：文档末尾续写本来就没有后文，
 * 有的网关把「显式空 suffix」当成非法参数。
 */
function fimRequestBody(
  settings: AiSettings,
  prompt: string,
  suffix: string,
  stream: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: fimModelOf(settings),
    prompt,
    stream,
    temperature: temperatureOf(settings),
    // FIM 端点（DeepSeek 等）单次输出上限比聊天低，超出会直接 400，这里统一裁到上限
    max_tokens: fimReserveOf(settings),
  }
  if (suffix) body.suffix = suffix
  return body
}

/** 聊天请求的配置检查；store 在决定走对话接口后也用它给出同样的引导文案 */
export function chatConfigError(settings: AiSettings): AiErrorInfo | null {
  if (!normalizeBaseUrl(settings.baseUrl)) {
    return { kind: 'unknown', message: '还没有填写接口地址（baseURL），请到设置里填写厂商的 OpenAI 兼容地址。' }
  }
  if (!(settings.apiKey ?? '').trim()) {
    return { kind: 'auth', message: '还没有填写 API Key，请到设置里填写。' }
  }
  if (!(settings.model ?? '').trim()) {
    return { kind: 'model', message: '还没有填写模型名，请到设置里填写厂商的模型名。' }
  }
  return null
}

/** FIM 请求的配置检查；store 在决定走 FIM 后也用它给出同样的引导文案 */
export function fimConfigError(settings: AiSettings): AiErrorInfo | null {
  if (!isFimActive(settings)) {
    return { kind: 'unknown', message: '还没有启用 FIM 补全（或没填 FIM 接口地址），请到设置里检查。' }
  }
  if (!(settings.apiKey ?? '').trim()) {
    return { kind: 'auth', message: '还没有填写 API Key，请到设置里填写（FIM 端点和普通接口用同一个 Key）。' }
  }
  if (!fimModelOf(settings)) {
    return { kind: 'model', message: '还没有填写模型名，请到设置里填写 FIM 模型名或主模型名。' }
  }
  return null
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text()
  } catch {
    return ''
  }
}

/**
 * 从普通 JSON 响应里取正文。
 * chat 接口是 choices[0].message.content；legacy completions / FIM 接口是 choices[0].text，
 * 两种都认，免得中转把响应伪装成另一种格式时误报「无法解析」。
 */
function contentFromJson(raw: string): string | null {
  try {
    const json = JSON.parse(raw) as {
      choices?: { message?: { content?: unknown }; text?: unknown }[]
    }
    const choice = json?.choices?.[0]
    const content = choice?.message?.content
    if (typeof content === 'string') return content
    const text = choice?.text
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

/** 一行 SSE 事件解析出来的内容 */
interface SseEvent {
  /** 正文增量（delta.content 或 message.content） */
  piece: string
  /** 这一行只带 reasoning_content（思考过程，没有正文） */
  reasoning: boolean
  /** 流内错误载荷（厂商会先回 200 再在流里下发 {"error":{...}}） */
  error: string | null
  /** 是否 [DONE] */
  done: boolean
}

/** 把 {"error":{message,code,type}} / "字符串错误" 归一成一句可读的错误文本 */
function errorTextOf(err: unknown): string | null {
  if (!err) return null
  if (typeof err === 'string') return err.trim() || null
  if (typeof err !== 'object') return String(err)
  const e = err as { message?: unknown; code?: unknown; type?: unknown }
  const message = typeof e.message === 'string' ? e.message : ''
  const code = typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : ''
  const type = typeof e.type === 'string' ? e.type : ''
  const text = [message, code, type].filter(Boolean).join(' / ')
  if (text) return text
  try {
    return JSON.stringify(err).slice(0, 300)
  } catch {
    return null
  }
}

/**
 * 解析一行 SSE 数据。
 * 返回 null 表示这行不是 `data:` 事件（注释 / 心跳 / 空行）。
 * 流式读取（readStream）和整段兜底解析（contentFromSseText）共用这一份，
 * 避免两处实现细节分叉导致兜底路径行为不一致。
 */
function parseSseLine(line: string): SseEvent | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (!payload) return { piece: '', reasoning: false, error: null, done: false }
  if (payload === '[DONE]') return { piece: '', reasoning: false, error: null, done: true }
  try {
    const json = JSON.parse(payload) as {
      choices?: {
        /** legacy completions / FIM 的流式增量可能直接放在 text 上，也可能在 delta.text 上 */
        text?: unknown
        delta?: { content?: unknown; text?: unknown; reasoning_content?: unknown }
        message?: { content?: unknown }
      }[]
      error?: unknown
    }
    const choice = json?.choices?.[0]
    let piece = ''
    // 按兼容性从宽到窄取：chat 的 delta.content → completions 的 delta.text / text → 整段 message
    if (typeof choice?.delta?.content === 'string') piece = choice.delta.content
    else if (typeof choice?.delta?.text === 'string') piece = choice.delta.text
    else if (typeof choice?.text === 'string') piece = choice.text
    else if (typeof choice?.message?.content === 'string') piece = choice.message.content
    return {
      piece,
      reasoning: typeof choice?.delta?.reasoning_content === 'string',
      error: errorTextOf(json?.error),
      done: false,
    }
  } catch {
    // 半行 / keep-alive，忽略
    return { piece: '', reasoning: false, error: null, done: false }
  }
}

/** 从完整文本里按 SSE 行解析（用于非流式 content-type 但实际是 SSE 的兜底） */
function contentFromSseText(raw: string): {
  content: string
  sawSse: boolean
  sawReasoning: boolean
  error: string | null
} {
  let content = ''
  let sawSse = false
  let sawReasoning = false
  let error: string | null = null
  for (const line of raw.split('\n')) {
    const event = parseSseLine(line)
    if (!event) continue
    sawSse = true
    if (event.done) continue
    if (event.reasoning) sawReasoning = true
    if (event.error) error = event.error
    if (event.piece) content += event.piece
  }
  return { content, sawSse, sawReasoning, error }
}

interface ReadResult {
  content: string
  raw: string
  sawSse: boolean
  sawReasoning: boolean
  /** 流内通过 {"error":...} 下发的错误（没有则 null） */
  error: string | null
}

/** 读流：同时支持 SSE（data: {...}）与普通 JSON（读完整段再解析） */
async function readStream(res: Response, onDelta: (d: string) => void): Promise<ReadResult> {
  if (!res.body) {
    const raw = await safeText(res)
    return { content: '', raw, sawSse: false, sawReasoning: false, error: null }
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let raw = ''
  let content = ''
  let sawSse = false
  let sawReasoning = false
  let streamError: string | null = null
  let finished = false

  /** 处理一行 SSE 数据；返回 true 表示收到 [DONE] */
  const handleLine = (line: string): boolean => {
    const event = parseSseLine(line)
    if (!event) return false
    sawSse = true
    if (event.reasoning) sawReasoning = true
    if (event.error) streamError = event.error
    if (event.done) return true
    if (event.piece) {
      content += event.piece
      onDelta(event.piece)
    }
    return false
  }

  try {
    while (!finished) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = decoder.decode(value, { stream: true })
      raw += chunk
      buffer += chunk
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        let line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        nl = buffer.indexOf('\n')
        if (handleLine(line)) {
          finished = true
          break
        }
      }
    }
    // 流结束时最后一行可能没有换行符
    if (!finished && buffer) handleLine(buffer)
  } finally {
    try {
      await reader.cancel()
    } catch {
      // 已经结束的流 cancel 会抛错，忽略
    }
  }

  raw += decoder.decode()
  return { content, raw, sawSse, sawReasoning, error: streamError }
}

/** 流式请求的回调（chat / FIM 共用） */
interface StreamCallbacks {
  onDelta: (delta: string) => void
  onDone: (full: string) => void
  onError: (err: AiErrorInfo) => void
  signal?: AbortSignal
}

/** 配置不完整时也要走 onError，且回调里的异常不能影响流程 */
function reportError(opts: StreamCallbacks, error: AiErrorInfo): void {
  try {
    opts.onError(error)
  } catch {
    // 回调里的异常不影响流程
  }
}

/**
 * 一次流式请求的公共流程：fetch → 状态码分类 → 读流 → 兜底解析 → 回调。
 *
 * chat 和 FIM 只有「地址 / 请求体 / 错误文案」不同，时序必须共用一份：
 * 尤其是「厂商在 200 的流里下发错误」和「非 SSE 的普通 JSON 兜底」这两条路径，
 * 各写一份迟早会分叉，导致同一类失败在两条路上报不同结果。
 */
async function streamRequest(
  url: string,
  init: { headers: Record<string, string>; body: string },
  callbacks: StreamCallbacks,
  httpError: (status: number, bodyText: string) => AiErrorInfo,
): Promise<void> {
  let settled = false
  const fail = (error: AiErrorInfo): void => {
    if (settled) return
    settled = true
    try {
      callbacks.onError(error)
    } catch {
      // 回调里的异常不影响流程
    }
  }
  const done = (full: string): void => {
    if (settled) return
    settled = true
    try {
      callbacks.onDone(full)
    } catch {
      // ignore
    }
  }
  const emit = (delta: string): void => {
    if (settled) return
    try {
      callbacks.onDelta(delta)
    } catch {
      // ignore
    }
  }

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: init.headers,
      body: init.body,
      signal: callbacks.signal,
    })
  } catch (e) {
    if (callbacks.signal?.aborted || isAbortError(e)) {
      fail(abortedError())
      return
    }
    fail(networkError(e))
    return
  }

  if (!res.ok) {
    fail(httpError(res.status, await safeText(res)))
    return
  }

  let result: ReadResult
  try {
    result = await readStream(res, emit)
  } catch (e) {
    if (callbacks.signal?.aborted || isAbortError(e)) {
      fail(abortedError())
      return
    }
    fail(streamBrokenError(e))
    return
  }

  // 厂商在 200 的流里下发错误（限流 / 审核中断 / 模型下线）：哪怕已经流出一部分正文也不能
  // 当成成功结果，否则用户会把半截文本接受进文档。这里优先报错并保留原文便于排查。
  if (result.error) {
    fail({
      kind: 'unknown',
      message: `生成中途被中断：${result.error}`,
      detail: result.raw.slice(0, 800),
    })
    return
  }

  if (result.content.trim()) {
    done(result.content)
    return
  }

  // 兜底：不是 SSE 的普通 JSON（部分厂商/中转会忽略 stream:true）
  const jsonContent = contentFromJson(result.raw)
  if (jsonContent && jsonContent.trim()) {
    done(jsonContent)
    return
  }

  // 兜底：content-type 不是 SSE 但 body 是 SSE
  const sse = contentFromSseText(result.raw)
  if (sse.content.trim()) {
    done(sse.content)
    return
  }

  // 走兜底解析时才发现流内错误（readStream 没读到、靠整段文本重新解析）
  if (sse.error) {
    fail({
      kind: 'unknown',
      message: `接口在生成过程中返回了错误：${sse.error}`,
      detail: result.raw.slice(0, 800),
    })
    return
  }

  if (sse.sawSse || result.sawSse) {
    if (sse.sawReasoning || result.sawReasoning) {
      fail({
        kind: 'parse',
        message: '模型只返回了思考过程、没有正文。可以重试，或换一个非推理模型（如 deepseek-chat / gpt-4o-mini）。',
        detail: result.raw.slice(0, 800),
      })
      return
    }
    fail({
      kind: 'parse',
      message: '模型没有返回内容。可以重试，或检查模型名 / 该模型是否支持当前接口。',
      detail: result.raw.slice(0, 800),
    })
    return
  }

  fail(parseError(result.raw.slice(0, 800)))
}

/**
 * 发起一次流式 chat 生成。所有结果都通过回调返回，永不 throw：
 * - 正常结束：onDelta* → onDone(full)
 * - 出错：onError(info)（含 aborted）
 */
export async function streamChat(opts: StreamOptions): Promise<void> {
  const badConfig = chatConfigError(opts.settings)
  if (badConfig) {
    reportError(opts, badConfig)
    return
  }
  await streamRequest(
    chatCompletionsUrl(opts.settings.baseUrl),
    {
      headers: headersOf(opts.settings.apiKey),
      body: JSON.stringify(requestBody(opts.settings, opts.messages, true)),
    },
    opts,
    classifyHttpError,
  )
}

/**
 * 发一次流式 FIM 补全：把前文和后文交给支持 FIM 的端点，让模型补中间。
 * 回调语义和 streamChat 完全一致（永不 throw），Retry/停止/错误展示都能复用同一套 UI。
 */
export async function streamFim(opts: FimStreamOptions): Promise<void> {
  const badConfig = fimConfigError(opts.settings)
  if (badConfig) {
    reportError(opts, badConfig)
    return
  }
  await streamRequest(
    fimCompletionsUrl(opts.settings.fim.endpoint),
    {
      headers: headersOf(opts.settings.apiKey),
      body: JSON.stringify(fimRequestBody(opts.settings, opts.prompt, opts.suffix, true)),
    },
    opts,
    classifyFimHttpError,
  )
}

/**
 * 「测试连接」的公共流程：发一个极小的非流式请求，读回响应并分类。
 * chat 和 FIM 只有地址、请求体和错误文案不同，共用一份，
 * 免得两条测试路径的超时 / 误报行为各走各的。
 */
async function testRequest(
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  httpError: (status: number, bodyText: string) => AiErrorInfo,
  addressName: string,
): Promise<{ ok: true } | { ok: false; error: AiErrorInfo }> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: headersOf(apiKey),
      body: JSON.stringify(body),
      // 没有超时的话，厂商/中转不响应时设置页的加载态会一直转下去。
      // 旧浏览器可能没有 AbortSignal.timeout，退化成不带超时，别让请求直接失败。
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(TEST_TIMEOUT_MS) : undefined,
    })
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: abortedError() }
    if (isTimeoutError(e)) return { ok: false, error: testTimeoutError(e) }
    return { ok: false, error: networkError(e) }
  }

  let text: string
  try {
    // 超时信号要到「响应体读完」才真正结束：body 的读取也必须在 try 里。
    // 否则服务端先回 200 响应头、再挂住 body 时，下面的读取会被超时打断，
    // 而 safeText 会把它吞成空串，最终误报「连接成功」。
    text = await res.text()
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: abortedError() }
    if (isTimeoutError(e)) return { ok: false, error: testTimeoutError(e) }
    return { ok: false, error: networkError(e) }
  }

  if (!res.ok) return { ok: false, error: httpError(res.status, text) }

  // 少数中转会 200 + {"error": ...}，不能只看状态码
  if (text && /"error"\s*:/.test(text) && !/"choices"\s*:/.test(text)) {
    return {
      ok: false,
      error: {
        kind: 'unknown',
        message: `接口返回了错误信息，请检查${addressName}和模型名是否与厂商一致。`,
        detail: text.slice(0, 800),
      },
    }
  }
  return { ok: true }
}

/**
 * 测试连接：发一个极小的非流式请求，确认 baseURL / Key / 模型名可用。
 * 不会 throw，结果用 { ok } 表示。
 */
export async function testConnection(
  settings: AiSettings,
): Promise<{ ok: true } | { ok: false; error: AiErrorInfo }> {
  const badConfig = chatConfigError(settings)
  if (badConfig) return { ok: false, error: badConfig }

  const body = requestBody(settings, [{ role: 'user', content: 'ping' }], false)
  // 测试连接不需要生成内容，尽量少花 token
  body.max_tokens = 8

  return testRequest(chatCompletionsUrl(settings.baseUrl), body, settings.apiKey, classifyHttpError, 'baseURL')
}

/**
 * 测试 FIM 接口：用一小段前文 + 后文真实走一遍非流式 FIM 请求。
 * 只发 8 个 token，确认端点地址、Key、模型名都对 —— 否则用户要到真正续写时才发现配错。
 */
export async function testFimConnection(
  settings: AiSettings,
): Promise<{ ok: true } | { ok: false; error: AiErrorInfo }> {
  const badConfig = fimConfigError(settings)
  if (badConfig) return { ok: false, error: badConfig }

  // 故意带上 suffix：有的网关只有收到后文才按 FIM 处理
  const body = fimRequestBody(settings, '测试', '结束', false)
  body.max_tokens = 8

  return testRequest(fimCompletionsUrl(settings.fim.endpoint), body, settings.apiKey, classifyFimHttpError, 'FIM 接口地址')
}
