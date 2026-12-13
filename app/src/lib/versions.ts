import type { Doc, ID, Paragraph } from '../types.ts'

export const VERSION_NAME_MAX = 60
export class VersionBackupError extends Error {}

/** 归属由文档的存储键决定，合并导入另存副本时不会指回原文档。 */
export interface DocVersion {
  id: ID
  name: string
  savedAt: number
  title: string
  paragraphs: Paragraph[]
  activeParagraphId: ID | null
  automatic: boolean
}

/** 文字相同的段落也可能对应不同的大纲和上下文引用。 */
export function matchesVersion(doc: Doc, version: DocVersion): boolean {
  return doc.title === version.title &&
    doc.paragraphs.length === version.paragraphs.length &&
    doc.paragraphs.every((p, i) => p.id === version.paragraphs[i].id && p.text === version.paragraphs[i].text)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function uniqueId(value: unknown, seen: Set<ID>): ID {
  if (typeof value !== 'string' || !value.trim() || seen.has(value)) {
    throw new Error('版本或段落标识缺失或重复')
  }
  seen.add(value)
  return value
}

/**
 * 旧库没有版本键。已存在的版本必须能完整还原，不能过滤坏段落后把残稿当作可恢复的原稿，
 * 也不能套用普通正文导入时的段数裁剪。每个版本的光标只引用该版本自己的段落。
 */
export function normalizeDocVersions(raw: unknown): DocVersion[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('版本列表格式错误')
  const versionIds = new Set<ID>()
  const result: DocVersion[] = []
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > VERSION_NAME_MAX ||
      typeof item.savedAt !== 'number' || item.savedAt <= 0 || !Number.isFinite(new Date(item.savedAt).getTime()) ||
      typeof item.title !== 'string' ||
      !Array.isArray(item.paragraphs) || !item.paragraphs.length ||
      typeof item.automatic !== 'boolean'
    ) {
      throw new Error('版本格式错误')
    }
    const id = uniqueId(item.id, versionIds)
    const paragraphIds = new Set<ID>()
    const paragraphs: Paragraph[] = []
    for (const p of item.paragraphs) {
      if (!isRecord(p) || typeof p.text !== 'string') throw new Error('版本段落格式错误')
      paragraphs.push({ id: uniqueId(p.id, paragraphIds), text: p.text })
    }
    const cursor = item.activeParagraphId
    result.push({
      id,
      name: item.name.trim(),
      savedAt: item.savedAt,
      title: item.title,
      paragraphs,
      activeParagraphId: typeof cursor === 'string' && paragraphIds.has(cursor) ? cursor : null,
      automatic: item.automatic,
    })
  }
  return result
}
