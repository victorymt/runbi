// ============================================================
// 段落相关的纯函数：id 生成、文本清洗、分段、标题推断。
// 需要处理真实粘贴数据：Windows 换行、BOM、连续空行、行首行尾空白、
// markdown 标题符号、超长无换行文本。
// ============================================================

import type { ID, Paragraph } from '../types'

/** 生成一个稳定唯一的 id。优先 randomUUID，非安全上下文（局域网 http）下退回 getRandomValues。 */
export function newId(): string {
  const c: Crypto | undefined = typeof globalThis !== 'undefined' ? (globalThis.crypto as Crypto | undefined) : undefined
  if (c && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID()
    } catch {
      // 某些环境下 randomUUID 会抛错，继续走兜底
    }
  }
  const bytes = new Uint8Array(16)
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  // RFC 4122 v4 版本位
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex: string[] = []
  for (let i = 0; i < bytes.length; i++) hex.push(bytes[i].toString(16).padStart(2, '0'))
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  )
}

/** 新建一个段落（text 省略时为空段）。换行统一成 \n。 */
export function makeParagraph(text = ''): Paragraph {
  return { id: newId(), text: text.replace(/\r\n?/g, '\n') }
}

/**
 * 清洗原始文本：
 * - 去掉 BOM 和零宽字符
 * - CRLF / CR → LF
 * - 行尾空白去掉、行首缩进去掉（保留行内空白）
 * - 3 个以上连续换行压成 2 个（即最多保留一个空行）
 * - 去掉整体首尾空白
 */
export function normalizeText(raw: string): string {
  if (!raw) return ''
  let s = raw.replace(/^\uFEFF/, '')
  s = s.replace(/\uFEFF/g, '')
  s = s.replace(/[\u200B-\u200D\u2060]/g, '')
  s = s.replace(/\r\n?/g, '\n')
  // Word 的软换行 (\v)、分页 (\f)、NEL、Unicode 行/段分隔符，统一成换行
  s = s.replace(/[\v\f\u0085\u2028\u2029]/g, '\n')
  s = s.replace(/\u00a0/g, ' ')
  const lines = s.split('\n').map((line) => line.replace(/[ \t\u3000]+$/g, '').replace(/^[ \t\u3000]+/g, ''))
  s = lines.join('\n')
  s = s.replace(/\n{3,}/g, '\n\n')
  return s.trim()
}

/**
 * 把（建议先 normalizeText 过的）文本切成段落。
 * 规则：
 * - 有空行分隔时，按空行分段（这是最常见的文章粘贴格式）；
 *   段内如果还有单换行（PDF 的硬折行），保留为段内换行，不丢内容。
 * - 没有空行时，一行一段（纯文本粘贴最常见）。
 * - 超长无换行文本不按句号硬切，保持为一段（交给编辑器/用户处理）。
 */
export function splitIntoParagraphs(raw: string): string[] {
  if (!raw) return []
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\v\f\u0085\u2028\u2029]/g, '\n')
  const hasBlankLineSep = /\n[ \t\u3000]*\n/.test(text)
  const chunks = hasBlankLineSep ? text.split(/\n[ \t\u3000]*\n+/) : text.split('\n')
  const out: string[] = []
  for (const chunk of chunks) {
    // 段内每一行 trim，去掉行尾空白与行首缩进；整段为空则丢弃
    const para = chunk
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n')
      .trim()
    if (para) out.push(para)
  }
  return out
}

/** 从任意原始文本得到干净的段落数组（normalize + 分段）。 */
export function paragraphsFromText(raw: string): string[] {
  return splitIntoParagraphs(normalizeText(raw))
}

/** 从文本里推断文档标题：第一行有效内容，去掉 markdown 标题符号，最多 20 字。 */
export function docTitleFromText(raw: string, fallback: string): string {
  const text = normalizeText(raw)
  if (!text) return fallback
  const firstLine =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? ''
  let title = firstLine
    // markdown 标题：# 标题 / ## 标题 / 标题 ##
    .replace(/^#{1,6}\s*/, '')
    .replace(/\s*#{1,6}$/, '')
    // 引用块 / 列表符号
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    // 简单的加粗/斜体包裹
    .replace(/^\*\*(.+)\*\*$/, '$1')
    .replace(/^__(.+)__$/, '$1')
    .replace(/^\*(.+)\*$/, '$1')
    .replace(/^_(.+)_$/, '$1')
    .trim()
  if (!title) return fallback
  // 按码位截断，避免把 emoji / 生僻字切一半
  const chars = Array.from(title)
  if (chars.length > 20) title = chars.slice(0, 20).join('').trim()
  return title || fallback
}

/** 将指定段落上移（-1）或下移（1）一位；越界或找不到时返回原数组引用，方便调用方跳过无效操作。 */
export function moveParagraph(paragraphs: Paragraph[], id: ID, delta: -1 | 1): Paragraph[] {
  const idx = paragraphs.findIndex((p) => p.id === id)
  const target = idx + delta
  if (idx < 0 || target < 0 || target >= paragraphs.length) return paragraphs
  const next = paragraphs.slice()
  const swap = next[target]
  next[target] = next[idx]
  next[idx] = swap
  return next
}

/** 在指定段落之后插入新段落，返回新列表及插入下标；找不到目标段落返回 null。 */
export function insertParagraphAfter(
  paragraphs: Paragraph[],
  id: ID,
  created: Paragraph,
): { paragraphs: Paragraph[]; index: number } | null {
  const idx = paragraphs.findIndex((p) => p.id === id)
  if (idx < 0) return null
  const next = paragraphs.slice()
  next.splice(idx + 1, 0, created)
  return { paragraphs: next, index: idx + 1 }
}

export type CaretMoveDir = 'up' | 'down' | 'left' | 'right'

/**
 * 判断 textarea 光标是否落在可跨段移动的边界上。
 * 仅折叠选区（start === end）可跨段；多行折行段只在首/尾边界跨段，单行视觉段在首/尾行即可跨段。
 */
export function isCaretAtBoundary(
  text: string,
  start: number,
  end: number,
  dir: CaretMoveDir,
  visualSingleLine = false,
): boolean {
  if (start !== end) return false
  if (dir === 'left') return start === 0
  if (dir === 'right') return end === text.length
  if (dir === 'up') return start === 0 || (visualSingleLine && !text.slice(0, start).includes('\n'))
  return end === text.length || (visualSingleLine && !text.slice(end).includes('\n'))
}
