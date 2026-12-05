// ============================================================
// 正文内查找与替换的纯逻辑：字面正则匹配、偏移追踪、单处/批量替换。
// 不依赖 DOM / React / store，可直接由 Node 运行 test-lib 单元测试。
// ============================================================

import type { ID, Paragraph } from '../types.ts'

export const FIND_MAX_MATCHES = 5000
export const FIND_DEBOUNCE_PARAS = 200
export const FIND_DEBOUNCE_CHARS = 15_000
export const FIND_DEBOUNCE_MS = 120

export function shouldDebounceFind(paragraphCount: number, totalChars: number): boolean {
  return paragraphCount >= FIND_DEBOUNCE_PARAS || totalChars >= FIND_DEBOUNCE_CHARS
}

export interface FindOptions {
  caseSensitive?: boolean
}

export interface FindMatch {
  paragraphId: ID
  paragraphIndex: number
  start: number
  end: number
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findMatches(
  paragraphs: Paragraph[],
  query: string,
  opts?: FindOptions,
): { matches: FindMatch[]; capped: boolean } {
  if (!query) return { matches: [], capped: false }
  const flags = opts?.caseSensitive ? 'g' : 'gi'
  const re = new RegExp(escapeRegExp(query), flags)
  const matches: FindMatch[] = []

  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
    const para = paragraphs[paragraphIndex]
    re.lastIndex = 0
    let hit = re.exec(para.text)
    while (hit !== null) {
      if (hit[0].length === 0) break
      matches.push({
        paragraphId: para.id,
        paragraphIndex,
        start: hit.index,
        end: hit.index + hit[0].length,
      })
      if (matches.length >= FIND_MAX_MATCHES) {
        return { matches, capped: true }
      }
      hit = re.exec(para.text)
    }
  }

  return { matches, capped: false }
}

export function replaceSingleMatch(
  paragraphs: Paragraph[],
  match: FindMatch,
  replacement: string,
): { paragraphs: Paragraph[]; replaced: boolean } {
  const idx = paragraphs.findIndex((p) => p.id === match.paragraphId)
  if (idx < 0) return { paragraphs, replaced: false }
  const para = paragraphs[idx]
  if (match.start < 0 || match.end <= match.start || match.end > para.text.length) {
    return { paragraphs, replaced: false }
  }
  const cleanReplacement = replacement.replace(/\r\n?/g, '\n')
  const nextText = `${para.text.slice(0, match.start)}${cleanReplacement}${para.text.slice(match.end)}`
  if (nextText === para.text) return { paragraphs, replaced: false }
  const next = paragraphs.slice()
  next[idx] = { ...para, text: nextText }
  return { paragraphs: next, replaced: true }
}

export function replaceAllInParagraphs(
  paragraphs: Paragraph[],
  query: string,
  replacement: string,
  opts?: FindOptions,
): { paragraphs: Paragraph[]; count: number } {
  if (!query) return { paragraphs, count: 0 }
  const cleanReplacement = replacement.replace(/\r\n?/g, '\n')
  const flags = opts?.caseSensitive ? 'g' : 'gi'
  const re = new RegExp(escapeRegExp(query), flags)
  let count = 0
  let anyChanged = false

  const next = paragraphs.map((para) => {
    let paraChanged = false
    // 用回调返回替换文本，防止 $& / $1 / $$ 被正则替换语法展开
    const updated = para.text.replace(re, (matched) => {
      if (matched === cleanReplacement) return matched
      paraChanged = true
      count += 1
      return cleanReplacement
    })
    if (!paraChanged) return para
    anyChanged = true
    return { ...para, text: updated }
  })

  return anyChanged ? { paragraphs: next, count } : { paragraphs, count: 0 }
}

export function stepMatchIndex(current: number, total: number, delta: -1 | 1): number {
  if (total <= 0) return -1
  if (current < 0 || current >= total) {
    return delta === 1 ? 0 : total - 1
  }
  return (current + delta + total) % total
}

export function nearestMatchIndex(
  matches: FindMatch[],
  activeParagraphId: ID | null,
  currentIndex: number,
): number {
  if (matches.length === 0) return -1
  if (currentIndex >= 0 && currentIndex < matches.length) return currentIndex
  if (activeParagraphId) {
    const idx = matches.findIndex((m) => m.paragraphId === activeParagraphId)
    if (idx >= 0) return idx
  }
  return 0
}

/**
 * 单处替换后定位下一处：跳过刚写入的新内容（offsetAfterReplace），
 * 防止「把 A 换成 AB」时停在刚生成的 A 上陷入原地死循环。
 */
export function nextMatchIndexAfterReplace(
  nextMatches: FindMatch[],
  paragraphIndex: number,
  offsetAfterReplace: number,
): number {
  if (nextMatches.length === 0) return -1
  const next = nextMatches.findIndex(
    (m) =>
      m.paragraphIndex > paragraphIndex ||
      (m.paragraphIndex === paragraphIndex && m.start >= offsetAfterReplace),
  )
  return next >= 0 ? next : 0
}
