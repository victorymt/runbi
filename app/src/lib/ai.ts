// ============================================================
// OpenAI 兼容的流式客户端。浏览器直连（BYOK，无服务端）。
//
// 关键约束：请求头只允许 Content-Type 和 Authorization。
// 智谱 / together / groq 等严格厂商的 CORS 预检只放行
// `authorization, content-type`，多加任何 X-* 头都会导致整个请求失败。
//
// 错误必须分类到可操作的中文提示（CORS / Key / 地址 / 模型 / 限流 / 服务端）。
// ============================================================

import type { AiErrorInfo, AiSettings, StreamOptions } from '../types'

const DEFAULT_MAX_TOKENS = 2000
const DEFAULT_TEMPERATURE = 0.8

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

/** baseURL → 完整的 chat completions 地址 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return ''
  return `${base}/chat/completions`
}

// ---------------- 错误分类 ----------------

function isAbortError(e: unknown): boolean {
  if (!e) return false
  const name = (e as { name?: unknown }).name
  return name === 'AbortError'
}

function abortedError(): AiErrorInfo {
  return { kind: 'aborted', message: '已停止生成' }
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
function classifyHttpError(status: number, bodyText: string): AiErrorInfo {
  const detail = (bodyText || `HTTP ${status}`).slice(0, 800)
  const lower = detail.toLowerCase()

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
    if (/model/.test(lower)) {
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

// ---------------- 请求 ----------------

function headersOf(apiKey: string): Record<string, string> {
  // 只允许这两个头：严格厂商的 CORS 预检只放行 authorization, content-type
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey.trim()}`,
  }
}

function requestBody(settings: AiSettings, messages: StreamOptions['messages'], stream: boolean): Record<string, unknown> {
  const rawTemp = Number(settings.temperature)
  const temperature = Number.isFinite(rawTemp) ? Math.min(2, Math.max(0, rawTemp)) : DEFAULT_TEMPERATURE
  const rawMax = Number(settings.maxTokens)
  const maxTokens = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : DEFAULT_MAX_TOKENS
  return {
    model: (settings.model ?? '').trim(),
    messages,
    stream,
    temperature,
    max_tokens: maxTokens,
  }
}

function configError(settings: AiSettings): AiErrorInfo | null {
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

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text()
  } catch {
    return ''
  }
}

/** 从普通 JSON 响应里取 choices[0].message.content */
function contentFromJson(raw: string): string | null {
  try {
    const json = JSON.parse(raw) as {
      choices?: { message?: { content?: unknown } }[]
      error?: unknown
    }
    const content = json?.choices?.[0]?.message?.content
    if (typeof content === 'string') return content
    if (json?.error) return null
    return null
  } catch {
    return null
  }
}

/** 从完整文本里按 SSE 行解析（用于非流式 content-type 但实际是 SSE 的兜底） */
function contentFromSseText(raw: string): { content: string; sawSse: boolean; sawReasoning: boolean } {
  let content = ''
  let sawSse = false
  let sawReasoning = false
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) continue
    sawSse = true
    const payload = trimmed.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try {
      const json = JSON.parse(payload) as {
        choices?: { delta?: { content?: unknown; reasoning_content?: unknown }; message?: { content?: unknown } }[]
      }
      const choice = json?.choices?.[0]
      const delta = choice?.delta?.content
      const message = choice?.message?.content
      if (typeof delta === 'string') content += delta
      else if (typeof message === 'string') content += message
      if (typeof choice?.delta?.reasoning_content === 'string') sawReasoning = true
    } catch {
      // 半行 / keep-alive，忽略
    }
  }
  return { content, sawSse, sawReasoning }
}

interface ReadResult {
  content: string
  raw: string
  sawSse: boolean
  sawReasoning: boolean
}

/** 读流：同时支持 SSE（data: {...}）与普通 JSON（读完整段再解析） */
async function readStream(res: Response, onDelta: (d: string) => void): Promise<ReadResult> {
  if (!res.body) {
    const raw = await safeText(res)
    return { content: '', raw, sawSse: false, sawReasoning: false }
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let raw = ''
  let content = ''
  let sawSse = false
  let sawReasoning = false
  let finished = false

  /** 处理一行 SSE 数据；返回 true 表示收到 [DONE] */
  const handleLine = (line: string): boolean => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return false
    sawSse = true
    const payload = trimmed.slice(5).trim()
    if (!payload) return false
    if (payload === '[DONE]') return true
    try {
      const json = JSON.parse(payload) as {
        choices?: {
          delta?: { content?: unknown; reasoning_content?: unknown }
          message?: { content?: unknown }
        }[]
      }
      const choice = json?.choices?.[0]
      const delta = choice?.delta?.content
      const message = choice?.message?.content
      if (typeof choice?.delta?.reasoning_content === 'string') sawReasoning = true
      const piece = typeof delta === 'string' ? delta : typeof message === 'string' ? message : ''
      if (piece) {
        content += piece
        onDelta(piece)
      }
    } catch {
      // 单行 JSON 不完整 / 注释行，忽略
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
  return { content, raw, sawSse, sawReasoning }
}

/**
 * 发起一次流式生成。所有结果都通过回调返回，永不 throw：
 * - 正常结束：onDelta* → onDone(full)
 * - 出错：onError(info)（含 aborted）
 */
export async function streamChat(opts: StreamOptions): Promise<void> {
  let settled = false
  const fail = (error: AiErrorInfo): void => {
    if (settled) return
    settled = true
    try {
      opts.onError(error)
    } catch {
      // 回调里的异常不影响流程
    }
  }
  const done = (full: string): void => {
    if (settled) return
    settled = true
    try {
      opts.onDone(full)
    } catch {
      // ignore
    }
  }
  const emit = (delta: string): void => {
    if (settled) return
    try {
      opts.onDelta(delta)
    } catch {
      // ignore
    }
  }

  const settings = opts.settings
  const badConfig = configError(settings)
  if (badConfig) {
    fail(badConfig)
    return
  }

  const url = chatCompletionsUrl(settings.baseUrl)
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: headersOf(settings.apiKey),
      body: JSON.stringify(requestBody(settings, opts.messages, true)),
      signal: opts.signal,
    })
  } catch (e) {
    if (opts.signal?.aborted || isAbortError(e)) {
      fail(abortedError())
      return
    }
    fail(networkError(e))
    return
  }

  if (!res.ok) {
    fail(classifyHttpError(res.status, await safeText(res)))
    return
  }

  let result: ReadResult
  try {
    result = await readStream(res, emit)
  } catch (e) {
    if (opts.signal?.aborted || isAbortError(e)) {
      fail(abortedError())
      return
    }
    fail(streamBrokenError(e))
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
 * 测试连接：发一个极小的非流式请求，确认 baseURL / Key / 模型名可用。
 * 不会 throw，结果用 { ok } 表示。
 */
export async function testConnection(
  settings: AiSettings,
): Promise<{ ok: true } | { ok: false; error: AiErrorInfo }> {
  const badConfig = configError(settings)
  if (badConfig) return { ok: false, error: badConfig }

  const url = chatCompletionsUrl(settings.baseUrl)
  const body = requestBody(settings, [{ role: 'user', content: 'ping' }], false)
  // 测试连接不需要生成内容，尽量少花 token
  body.max_tokens = 8

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: headersOf(settings.apiKey),
      body: JSON.stringify(body),
    })
  } catch (e) {
    if (isAbortError(e)) return { ok: false, error: abortedError() }
    return { ok: false, error: networkError(e) }
  }

  const text = await safeText(res)
  if (!res.ok) return { ok: false, error: classifyHttpError(res.status, text) }

  // 少数中转会 200 + {"error": ...}，不能只看状态码
  if (text && /"error"\s*:/.test(text) && !/"choices"\s*:/.test(text)) {
    return {
      ok: false,
      error: {
        kind: 'unknown',
        message: '接口返回了错误信息，请检查 baseURL 和模型名是否与厂商一致。',
        detail: text.slice(0, 800),
      },
    }
  }
  return { ok: true }
}
