// ============================================================
// 一次性（非流式）chat 请求。
//
// 为什么单独一层：大纲提取和语义检查都需要「发一次 chat 请求、拿完整回复」，
// 两者的超时 / 主动取消 / HTTP 错误分类 / 响应体解析逻辑完全相同。
// 各写一份必然漂移（一处改了 temperature 或错误文案，另一处忘了），
// 而且取消行为是踩过坑的地方（已 abort 的 signal 不会再次触发事件）。
// ============================================================

import type { AiErrorInfo, AiSettings, ChatMessage } from '../types.ts'
import { chatCompletionsUrl, classifyHttpError, normalizeBaseUrl } from './ai.ts'

export interface ChatOnceOptions {
  settings: AiSettings
  messages: ChatMessage[]
  /**
   * 输出温度。结构化任务要稳定：提取 0.2、检查 0.1，都不要创意。
   */
  temperature: number
  /** 超时时间（毫秒） */
  timeoutMs: number
  /** 超时/取消提示里的动作名，例如「提取」「检查」 */
  label: string
  /** 请求体里真正发出的 max_tokens；不传就用厂商默认值（结构化任务一般应该传） */
  maxTokens?: number
  /** 「输出被截断」时给用户的提示；不传则只标记 finishReason */
  truncationHint?: string
  signal?: AbortSignal
}

/**
 * 判别联合而不是「bool + 全可选字段」：后者会让「失败分支忘了带 error」在类型层面完全合法，
 * 上层只能兜底成「提取失败 / 检查失败」，真实原因静默丢失。
 */
export type ChatOnceResult =
  | { ok: true; content: string; finishReason: string | null }
  | { ok: false; error: AiErrorInfo }

/** 接口是否配置齐全。调用方先判它，可以在跑截断 / 拼提示词之前就短路掉 */
export function isAiConfigured(settings: AiSettings): boolean {
  return Boolean(normalizeBaseUrl(settings.baseUrl) && settings.apiKey.trim() && settings.model.trim())
}

/**
 * 发一次非流式 chat 请求。永不 throw，失败通过 result.error 返回。
 */
export async function requestChatOnce(opts: ChatOnceOptions): Promise<ChatOnceResult> {
  const { settings, messages, temperature, timeoutMs, label, maxTokens } = opts

  const controller = new AbortController()
  // 区分「超时」和「用户主动取消」：都走 AbortError，但提示语完全不同
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  // 外部取消（切标签 / 关面板）也要能中断。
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
        temperature,
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
      }),
      signal: controller.signal,
    })
    const body = await res.text()
    if (!res.ok) return { ok: false, error: classifyHttpError(res.status, body) }

    try {
      const json = JSON.parse(body) as {
        choices?: { message?: { content?: unknown }; text?: unknown; finish_reason?: unknown }[]
      }
      const first = json.choices?.[0]
      const finishReason = typeof first?.finish_reason === 'string' ? first.finish_reason : null
      // 输出被截断必须单独说：否则调用方只会拿到半截 JSON，报「解析失败」，
      // 用户以为模型不行，真实原因是 max_tokens 不够 / 文章太长一次装不下
      // 'length' 是 OpenAI 的说法，'max_tokens' 是 Anthropic 的 stop_reason，
      // 有些中转会原样透传 —— 两种都算截断，否则又退化成「解析失败」
      if ((finishReason === 'length' || finishReason === 'max_tokens') && opts.truncationHint) {
        return {
          ok: false,
          error: { kind: 'context', message: opts.truncationHint, detail: `finish_reason=${finishReason}` },
        }
      }
      if (typeof first?.message?.content === 'string') return { ok: true, content: first.message.content, finishReason }
      if (typeof first?.text === 'string') return { ok: true, content: first.text, finishReason }
      return { ok: true, content: '', finishReason }
    } catch {
      return {
        ok: false,
        error: { kind: 'parse', message: '返回的不是 OpenAI 兼容格式，检查 baseURL。', detail: body.slice(0, 400) },
      }
    }
  } catch (e) {
    // 按 name 判断而不是 instanceof DOMException：部分实现（老 Safari / fetch polyfill /
    // 包装过的 fetch）中断时抛的是普通 Error，instanceof 会漏，取消会被误报成「网络不通」
    if (e instanceof Error && e.name === 'AbortError') {
      if (timedOut) {
        return {
          ok: false,
          error: {
            kind: 'network',
            message: `${label}超时（${Math.round(timeoutMs / 1000)} 秒），重试一次或换个更快的模型。`,
          },
        }
      }
      return { ok: false, error: { kind: 'aborted', message: `${label}被取消了。` } }
    }
    const raw = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      error: { kind: 'network', message: '网络不通，检查接口地址和网络。', detail: raw.slice(0, 400) },
    }
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onAbort)
  }
}
