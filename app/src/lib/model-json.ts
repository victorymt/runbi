// ============================================================
// 从模型回复里抠 JSON 的通用工具。
//
// 为什么单独一层：大纲提取和语义偏离检查都要解析「本该是 JSON」的回复，
// 而真实模型经常在前后带说明文字或 ```json 代码块。两处各写一份必然漂移
// （一处放宽了、另一处没放宽），解析口径必须只有一份。
// ============================================================

/**
 * 从模型返回里抠出 JSON 值。
 * 抠不出来就返回 null（调用方给出「没能识别出结构」）。
 *
 * 尝试顺序：整段 → 代码块内容 → 最外层 {} → 最外层 []。
 * 先试整段是因为纯 JSON 直接解析最准；括号兜底会从「前面的说明里」误切片段。
 */
export function parseModelJson(raw: string): unknown | null {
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
