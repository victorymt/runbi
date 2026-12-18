import type { ID, Paragraph, SmartWindow, StoredOutline } from '../types.ts'

export const SMART_BEFORE_LIMIT = 15
export const SMART_AFTER_LIMIT = 6
export const SMART_CHAR_MAX = 20000
const DEFAULT_BEFORE_CHARS = 1200
const DEFAULT_AFTER_CHARS = 500

export function normalizeSmartWindow(raw: unknown): SmartWindow {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<SmartWindow>
  const limit = (n: unknown, fallback: number) => typeof n === 'number' && Number.isInteger(n)
    ? Math.max(0, Math.min(SMART_CHAR_MAX, n)) : fallback
  return {
    enabled: value.enabled === true,
    before: limit(value.before, DEFAULT_BEFORE_CHARS),
    after: limit(value.after, DEFAULT_AFTER_CHARS),
    stopAtChapter: value.stopAtChapter !== false,
  }
}

// 只认独立标题，避免把正文中的「第三章里写道」当成分章。
const heading = /^(?:#\s+|(?:#{2,6}\s*)?(?:第[零〇一二两三四五六七八九十百千万\d]+[章卷回部]|序章|楔子|尾声|终章|番外|chapter\s+\d+)(?:$|[\s：:·、.\-—]))/iu

export function smartNeighbors(
  paragraphs: Paragraph[], target: number, outline: StoredOutline,
  excluded: ReadonlySet<ID>, config: SmartWindow,
) {
  if (!Number.isInteger(target) || target < 0 || target >= paragraphs.length) return []
  const starts = new Set<ID>()
  if (config.stopAtChapter && outline.adopted && outline.nodes.length) {
    const positions = new Map(paragraphs.map((p, i) => [p.id, i]))
    for (const node of outline.nodes) {
      if (node.level !== 1) continue
      let first = Infinity
      for (const id of node.paragraphIds) first = Math.min(first, positions.get(id) ?? Infinity)
      if (Number.isFinite(first)) starts.add(paragraphs[first].id)
    }
  }
  const boundary = (p: Paragraph) => starts.has(p.id) || heading.test((p.text ?? '').trim().split('\n', 1)[0])
  function scan(step: -1 | 1, remaining: number, max: number) {
    const result: { index: number; excerptChars?: number }[] = []
    for (let i = target + step; paragraphs[i] && remaining > 0 && result.length < max; i += step) {
      // 标题属于新章，向前可包含本章标题，向后在下一章标题之前停下。
      if (config.stopAtChapter && boundary(paragraphs[step === 1 ? i : i + 1])) break
      const p = paragraphs[i]
      const text = (p.text ?? '').trim()
      if (!text || excluded.has(p.id)) continue
      const size = Array.from(text).length
      if (size > remaining) {
        if (!result.length) result.push({ index: i, excerptChars: remaining })
        break
      }
      result.push({ index: i })
      remaining -= size
    }
    return result
  }
  return [...scan(-1, config.before, SMART_BEFORE_LIMIT).reverse(), ...scan(1, config.after, SMART_AFTER_LIMIT)]
}
