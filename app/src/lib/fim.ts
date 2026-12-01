// ============================================================
// FIM（fill-in-the-middle）补全的配置与启用判定。
//
// 为什么要有这个文件：BYOK 场景下大多数 OpenAI 兼容接口只有 chat/completions，
// 不能假设 FIM 存在，所以默认走「自然语言拼接 + 后处理」的 chat 续写。
// 但用户完全可能自己提供 FIM 端点（DeepSeek /beta/completions、自建 vLLM /
// llama.cpp 的 /v1/completions），这时候应该走真正的 FIM：只发前文和后文，
// 让模型把中间的字补出来，接缝比「叫模型不要重复」稳得多。
//
// 这里只放纯函数（不碰 IndexedDB / fetch），方便 lib 层直接用 Node 测。
// ============================================================

import type { ActionMeta, AiSettings, FimSettings } from '../types.ts'
import { effectiveMaxTokens } from './limits.ts'

/** 端点地址的长度上限：超长基本是误粘贴，存下来只会让设置页和请求都变得难用 */
export const FIM_ENDPOINT_MAX = 500
/** FIM 专用模型名的长度上限（和主模型名同一量级） */
export const FIM_MODEL_MAX = 200

/**
 * FIM 请求体真正发出的 max_tokens：FIM 端点单次输出上限比聊天低（4096）。
 * 请求体和预算预留共用这一份，避免只改一头出现「预算按大值预留、实际只发 4096」。
 */
export function fimReserveOf(settings: AiSettings): number {
  return Math.min(effectiveMaxTokens(settings?.maxTokens), FIM_MAX_TOKENS)
}

/** 按「字符」（码点）截断，而不是按 UTF-16 码元：emoji / 生僻字不会被切成孤立代理项 */
function truncateCodePoints(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

/**
 * 老版本/新安装的默认值：关掉，保证不改变原有续写行为。
 * 冻结住：DEFAULT_SETTINGS 会直接引用这个对象，防止某处写成 `settings.fim.enabled = true`
 * 把模块级默认值一起改掉（那样「恢复默认」后 FIM 还是开着的）。
 */
export const EMPTY_FIM: FimSettings = Object.freeze({ enabled: false, endpoint: '', model: '' })

/** DeepSeek 官方 FIM 端点：写在 /beta 下，且模型名和聊天模型不同。设置页和错误提示共用一份。 */
export const DEEPSEEK_FIM_ENDPOINT = 'https://api.deepseek.com/beta/completions'
export const DEEPSEEK_FIM_MODEL = 'deepseek-flash'

/**
 * FIM 单次输出上限。DeepSeek 文档写明 FIM 最多 4K tokens，超过直接 400；
 * 其它 FIM 网关大多也在这个量级。设置页的 maxTokens 可以调到 32768（聊天用），
 * 所以 FIM 请求构造时统一裁到这里，别让上限只活在提示文案里。
 */
export const FIM_MAX_TOKENS = 4096

/**
 * 把持久化层读出来的 fim 配置洗干净。
 * IndexedDB 里可能是：老版本没有这个字段、被手改坏的、字段类型不对的。
 * 任何一条都不该让应用崩，缺字段就回退到默认值（关闭）。
 */
export function normalizeFim(raw: unknown): FimSettings {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_FIM }
  const r = raw as Partial<FimSettings>
  const endpoint = typeof r.endpoint === 'string' ? truncateCodePoints(r.endpoint.trim(), FIM_ENDPOINT_MAX) : ''
  const model = typeof r.model === 'string' ? truncateCodePoints(r.model.trim(), FIM_MODEL_MAX) : ''
  return {
    // 只有显式 true 才算启用：字符串 "true"、1 之类的手改数据不当真
    enabled: r.enabled === true,
    endpoint,
    model,
  }
}

/**
 * 是否真的可以用 FIM。
 * 只打开开关但没填地址不算：设置页会提示，运行时静默退回普通对话接口
 * （比发一个必然 404 的请求好，用户还能继续写）。
 */
export function isFimActive(settings: AiSettings): boolean {
  const fim = settings?.fim
  return Boolean(fim && fim.enabled && (fim.endpoint ?? '').trim())
}

/** FIM 实际用的模型名：填了专用模型就用它，否则沿用主配置的模型 */
export function fimModelOf(settings: AiSettings): string {
  return (settings?.fim?.model ?? '').trim() || (settings?.model ?? '').trim()
}

/**
 * 这个动作这一回要不要走 FIM。
 * 三个条件缺一不可：
 * 1. 动作自己声明了 useFim（默认只有「续写」是 true，用户可以在动作编辑器里关掉）；
 * 2. 结果是「插入新段」：FIM 只能填空，替换整段的动作没有中间可填；
 * 3. 用户确实提供了可用的 FIM 端点。
 * 注意：FIM 没有指令位，动作提示词/系统提示词不会发送 —— UI 里必须说清楚。
 */
export function shouldUseFim(meta: ActionMeta | undefined, settings: AiSettings): boolean {
  if (!meta || meta.useFim !== true) return false
  if (meta.defaultMode !== 'append') return false
  return isFimActive(settings)
}
