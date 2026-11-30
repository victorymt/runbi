// ============================================================
// token 估算。没有 tokenizer 依赖（纯浏览器、零依赖），用启发式：
// - CJK 字符（中日韩文字 + 全角标点）：约 0.9 token/字
//   （本机用 gpt-tokenizer o200k_base 实测 125 字中文 → 111 token，即 1.13 字/token；
//    不同厂商分词器有 ±15% 偏差，取 0.9 略偏保守，宁可高估不撑爆窗口）
// - 其它字符（拉丁字母、数字、半角标点）：约 4 字符/token
// 结果用于「上下文预算提示 / 自动裁剪」，宁可略高估，避免把模型窗口撑爆。
// ============================================================

/** CJK 统一表意文字、扩展 A、兼容表意文字、CJK 标点、全角字符 */
const CJK_RE =
  /[\u1100-\u11ff\u2e80-\u2eff\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u3130-\u318f\u31a0-\u31bf\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/

/** 单个码位是否按「一个汉字 ≈ 0.9 token」计 */
function isCjkCodePoint(cp: string): boolean {
  return CJK_RE.test(cp)
}

/**
 * 估算一段文本的 token 数。
 * - 空文本 / 纯空白 → 0
 * - 非空文本至少返回 1
 */
export function estimateTokens(text: string): number {
  if (!text || !text.trim()) return 0
  let cjk = 0
  let other = 0
  // 用 for...of 按码位遍历，避免 emoji / 生僻字被拆成两个代理对字符
  for (const ch of text) {
    if (ch === '\n' || ch === '\r' || ch === '\t' || ch === ' ') {
      other += 1
      continue
    }
    if (isCjkCodePoint(ch)) cjk += 1
    else other += 1
  }
  if (cjk === 0 && other === 0) return 0
  const tokens = cjk * 0.9 + other / 4
  return Math.max(1, Math.ceil(tokens))
}

/** 段落列表的 token 估算（不含每条消息的固定开销）。 */
export function estimateTokensOfParagraphs(paras: { text: string }[]): number {
  let n = 0
  for (const p of paras) n += estimateTokens(p?.text ?? '')
  return n
}

/** 每条 chat message 的固定包装开销（role 标记等），用于整体 prompt 估算。 */
export const MESSAGE_OVERHEAD_TOKENS = 4
