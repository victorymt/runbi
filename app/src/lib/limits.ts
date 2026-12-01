// ============================================================
// 数值设置与请求参数的默认值 / 边界，单一来源。
//
// 为什么单独一层：同一批数字会被三处用到——设置面板的输入框、从 IndexedDB
// 读回时的清洗、真正组装请求时的第二道夹取。任何一处各写一遍都会出现
// 「设置页允许填，但请求时被按旧上限夹掉」的静默不一致。
// ============================================================

export const TEMPERATURE_DEFAULT = 0.8
export const TEMPERATURE_MIN = 0
export const TEMPERATURE_MAX = 2

export const MAX_TOKENS_DEFAULT = 2000
export const MAX_TOKENS_MIN = 64
export const MAX_TOKENS_MAX = 32768

export const CONTEXT_WINDOW_DEFAULT = 32000
export const CONTEXT_WINDOW_MIN = 1000
export const CONTEXT_WINDOW_MAX = 2000000

export const AUTO_PREV_MIN = 0
export const AUTO_PREV_DEFAULT = 3
export const AUTO_PREV_MAX = 9
export const AUTO_NEXT_MIN = 0
export const AUTO_NEXT_DEFAULT = 1
export const AUTO_NEXT_MAX = 5

/**
 * 真正发出去的 max_tokens（含无效值回退默认值）。
 * 请求体（ai.ts）和预算预留（context.ts）必须共用这一份：各写一份会出现
 * 「预算按 0 预留、实际却发了 2000」这种口径差。
 */
export function effectiveMaxTokens(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return MAX_TOKENS_DEFAULT
  return Math.min(MAX_TOKENS_MAX, Math.max(MAX_TOKENS_MIN, Math.floor(n)))
}
