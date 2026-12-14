// ============================================================
// 整库备份与恢复：序列化、严格校验清洗、同 ID 冲突解决与设置合并。
// 全部保持纯函数（仅 downloadBackupFile 碰 DOM），方便 Node 直跑测试。
// ============================================================

import type {
  AiSettings,
  Doc,
  ID,
  OutlineNode,
  Paragraph,
  StoredContext,
  StoredOutline,
} from '../types.ts'
import { normalizeStoredContext, pruneStoredContext } from './context-cards.ts'
import { normalizeStoredOutline } from './outline.ts'
import { makeParagraph, newId } from './paragraphs.ts'
import { sanitizeSettings } from './storage.ts'
import { normalizeDocVersions, VersionBackupError, type DocVersion } from './versions.ts'

export const BACKUP_APP = 'runbi'
export const BACKUP_VERSION = 1
export const BACKUP_MAX_DOCS = 2000
export const BACKUP_MAX_PARAS_PER_DOC = 20000
export const BACKUP_MAX_VERSIONS_PER_DOC = 1000
export const BACKUP_MAX_PARAS_PER_VERSION = 50000
export const BACKUP_MAX_VERSION_PARAS = 500000

export interface BackupDocEntry {
  doc: Doc
  context: StoredContext
  outline: StoredOutline
  /** 早期 v1 备份没有这一项，覆盖导入时视作无历史版本。 */
  versions?: DocVersion[]
}

export interface LibraryBackup {
  app: typeof BACKUP_APP
  version: typeof BACKUP_VERSION
  exportedAt: number
  includesApiKey: boolean
  settings?: AiSettings
  docs: BackupDocEntry[]
}

export type BackupImportMode = 'merge' | 'replace'

export type BackupParseResult =
  | { ok: true; backup: LibraryBackup; skippedDocs: number }
  | { ok: false; error: string }

export interface BackupSummary {
  docCount: number
  totalChars: number
  withOutlineCount: number
  withContextCount: number
  versionCount: number
  hasSettings: boolean
  actionCount: number
  includesApiKey: boolean
  exportedAt: number
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/** 进出备份共用同一组上限，在复制历史正文前只检查数组长度。日常存稿不受限制。 */
function versionLimitError(entries: unknown[]): string | null {
  let total = 0
  for (const entry of entries) {
    if (!isPlainObject(entry) || !Array.isArray(entry.versions)) continue
    if (entry.versions.length > BACKUP_MAX_VERSIONS_PER_DOC) {
      return `每篇文档最多备份 ${BACKUP_MAX_VERSIONS_PER_DOC} 个历史版本`
    }
    for (const version of entry.versions) {
      if (!isPlainObject(version) || !Array.isArray(version.paragraphs)) continue
      if (version.paragraphs.length > BACKUP_MAX_PARAS_PER_VERSION) {
        return `单个历史版本最多备份 ${BACKUP_MAX_PARAS_PER_VERSION} 段`
      }
      total += version.paragraphs.length
      if (total > BACKUP_MAX_VERSION_PARAS) {
        return `整库历史版本合计最多备份 ${BACKUP_MAX_VERSION_PARAS} 段`
      }
    }
  }
  return null
}

function validTimestamp(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback
}

function allocateUniqueId(preferred: unknown, used: Set<ID>, idGen: () => ID): ID {
  const raw = typeof preferred === 'string' ? preferred.trim() : ''
  if (raw && !used.has(raw)) {
    used.add(raw)
    return raw
  }
  let candidate = idGen()
  while (!candidate || used.has(candidate)) {
    candidate = idGen()
  }
  used.add(candidate)
  return candidate
}

function filterOutlineNodeIds(nodes: OutlineNode[], paraIds: Set<ID>): OutlineNode[] {
  return nodes.map((node) => ({
    ...node,
    paragraphIds: node.paragraphIds.filter((pid) => paraIds.has(pid)),
  }))
}

function pruneOutlineParagraphIds(outline: StoredOutline, paraIds: Set<ID>): StoredOutline {
  return {
    ...outline,
    nodes: filterOutlineNodeIds(outline.nodes, paraIds),
    previous: outline.previous
      ? {
          ...outline.previous,
          nodes: filterOutlineNodeIds(outline.previous.nodes, paraIds),
        }
      : undefined,
  }
}

function cloneBackupDocEntry(entry: BackupDocEntry): BackupDocEntry {
  const paragraphs: Paragraph[] = entry.doc.paragraphs.map((p) => ({ id: p.id, text: p.text }))
  const paraIds = new Set(paragraphs.map((p) => p.id))
  const context = pruneStoredContext(normalizeStoredContext(entry.context), (pid) => paraIds.has(pid))
  const outline = pruneOutlineParagraphIds(normalizeStoredOutline(entry.outline), paraIds)
  return {
    doc: {
      id: entry.doc.id,
      title: entry.doc.title,
      paragraphs,
      createdAt: entry.doc.createdAt,
      updatedAt: entry.doc.updatedAt,
    },
    context,
    outline,
    versions: normalizeDocVersions(entry.versions),
  }
}

function normalizeBackupDocEntry(
  raw: unknown,
  usedDocIds: Set<ID>,
  fallbackTime: number,
): BackupDocEntry | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.doc)) return null
  const docRaw = raw.doc
  if (!Array.isArray(docRaw.paragraphs)) return null

  const id = allocateUniqueId(docRaw.id, usedDocIds, newId)
  const title = typeof docRaw.title === 'string' && docRaw.title.trim() ? docRaw.title.trim() : '未命名文档'
  const createdAt = validTimestamp(docRaw.createdAt, fallbackTime)
  const updatedAt = validTimestamp(docRaw.updatedAt, createdAt)

  const usedParaIds = new Set<ID>()
  const paragraphs: Paragraph[] = []
  const rawParas = docRaw.paragraphs.slice(0, BACKUP_MAX_PARAS_PER_DOC)
  for (const item of rawParas) {
    if (!isPlainObject(item) || typeof item.text !== 'string') continue
    const pid = allocateUniqueId(item.id, usedParaIds, newId)
    paragraphs.push({ id: pid, text: item.text })
  }
  if (paragraphs.length === 0) {
    const empty = makeParagraph('')
    usedParaIds.add(empty.id)
    paragraphs.push(empty)
  }

  const context = pruneStoredContext(normalizeStoredContext(raw.context), (pid) => usedParaIds.has(pid))
  const outline = pruneOutlineParagraphIds(normalizeStoredOutline(raw.outline), usedParaIds)

  return {
    doc: { id, title, paragraphs, createdAt, updatedAt },
    context,
    outline,
  }
}

/** 构造整库备份快照。默认剥离 API Key，避免导出的 JSON 被顺手分享或上传时泄露密钥。 */
export function buildLibraryBackup(opts: {
  docs: BackupDocEntry[]
  settings: AiSettings
  includeApiKey?: boolean
  now?: number
}): LibraryBackup {
  const limitError = versionLimitError(opts.docs)
  if (limitError) throw new VersionBackupError(limitError)
  const cleanSettings = sanitizeSettings(opts.settings)
  const hasKey = Boolean(cleanSettings.apiKey.trim())
  const keepKey = Boolean(opts.includeApiKey && hasKey)
  const exportedSettings: AiSettings = {
    ...cleanSettings,
    apiKey: keepKey ? cleanSettings.apiKey : '',
  }
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: validTimestamp(opts.now, Date.now()),
    includesApiKey: keepKey,
    settings: exportedSettings,
    docs: opts.docs.map(cloneBackupDocEntry),
  }
}

export function serializeLibraryBackup(backup: LibraryBackup): string {
  return JSON.stringify(backup, null, 2)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function backupFileName(exportedAt: number): string {
  const ts = validTimestamp(exportedAt, Date.now())
  const d = new Date(ts)
  const datePart = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
  const timePart = `${pad2(d.getHours())}${pad2(d.getMinutes())}`
  return `runbi-backup-${datePart}-${timePart}.json`
}

/** 解析并清洗外部 JSON 备份：坏记录按篇跳过，悬空段落引用当场裁掉，保证落盘即合法。 */
export function parseLibraryBackup(raw: string): BackupParseResult {
  if (!raw.trim()) return { ok: false, error: '备份文件内容为空' }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: '不是有效的 JSON 文件' }
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: '备份文件格式不正确' }
  }
  if (parsed.app !== BACKUP_APP) {
    return { ok: false, error: '不是润笔导出的整库备份文件' }
  }
  if (parsed.version !== BACKUP_VERSION) {
    const msg =
      typeof parsed.version === 'number' && parsed.version > BACKUP_VERSION
        ? '备份版本较新，请升级润笔后再导入'
        : '不支持的备份版本'
    return { ok: false, error: msg }
  }
  if (!Array.isArray(parsed.docs)) {
    return { ok: false, error: '备份缺少文档列表' }
  }

  const entries = parsed.docs.slice(0, BACKUP_MAX_DOCS)
  const limitError = versionLimitError(entries)
  if (limitError) return { ok: false, error: limitError }
  const now = Date.now()
  const exportedAt = validTimestamp(parsed.exportedAt, now)
  const usedDocIds = new Set<ID>()
  const docs: BackupDocEntry[] = []
  let skippedDocs = Math.max(0, parsed.docs.length - BACKUP_MAX_DOCS)

  for (const item of entries) {
    const entry = normalizeBackupDocEntry(item, usedDocIds, exportedAt)
    if (!entry) {
      skippedDocs += 1
      continue
    }
    try {
      entry.versions = normalizeDocVersions(item.versions)
    } catch {
      // 覆盖模式会清空旧版本，不能拿一份缺稿的备份去替换它。
      return { ok: false, error: `《${entry.doc.title}》的历史版本数据损坏，请检查备份文件` }
    }
    docs.push(entry)
  }

  const settings = isPlainObject(parsed.settings) ? sanitizeSettings(parsed.settings) : undefined
  if (docs.length === 0 && !settings) {
    return { ok: false, error: '备份里没有可恢复的文档或设置' }
  }

  return {
    ok: true,
    backup: {
      app: BACKUP_APP,
      version: BACKUP_VERSION,
      exportedAt,
      // 不盲信文件里写的布尔标记，按清洗后真实是否存在非空 Key 派生
      includesApiKey: Boolean(settings?.apiKey.trim()),
      settings,
      docs,
    },
    skippedDocs,
  }
}

export function summarizeLibraryBackup(backup: LibraryBackup): BackupSummary {
  let totalChars = 0
  let withOutlineCount = 0
  let withContextCount = 0
  let versionCount = 0
  for (const entry of backup.docs) {
    for (const p of entry.doc.paragraphs) totalChars += p.text.length
    if (entry.outline.nodes.length > 0) withOutlineCount += 1
    if (entry.context.cards.length > 0) withContextCount += 1
    versionCount += entry.versions?.length ?? 0
  }
  return {
    docCount: backup.docs.length,
    totalChars,
    withOutlineCount,
    withContextCount,
    versionCount,
    hasSettings: Boolean(backup.settings),
    actionCount: backup.settings?.actions.length ?? 0,
    includesApiKey: Boolean(backup.settings?.apiKey.trim()),
    exportedAt: backup.exportedAt,
  }
}

/**
 * 解决导入时的文档 ID 冲突。
 * 合并模式下把同 ID 备份文档另存为「（导入）」新副本，绝不静默覆盖本机正在写的那一篇；
 * 段落 ID 按文档独立存储（`doc` / `doc-context` / `doc-outline`），无需重映射段落 ID。
 */
export function resolveBackupImportEntries(
  entries: BackupDocEntry[],
  existingIds: ReadonlySet<ID>,
  mode: BackupImportMode,
  idGen: () => ID = newId,
): { entries: BackupDocEntry[]; renamedCount: number } {
  const usedIds = mode === 'merge' ? new Set<ID>(existingIds) : new Set<ID>()
  const resolved: BackupDocEntry[] = []
  let renamedCount = 0

  for (const entry of entries) {
    const cloned = cloneBackupDocEntry(entry)
    const originalId = cloned.doc.id
    const collided = usedIds.has(originalId)
    const nextId = allocateUniqueId(originalId, usedIds, idGen)

    if (mode === 'merge' && collided) {
      renamedCount += 1
      const baseTitle = cloned.doc.title.trim() || '未命名文档'
      const nextTitle = baseTitle.endsWith('（导入）') ? baseTitle : `${baseTitle}（导入）`
      resolved.push({
        ...cloned,
        doc: { ...cloned.doc, id: nextId, title: nextTitle },
      })
    } else {
      resolved.push({
        ...cloned,
        doc: { ...cloned.doc, id: nextId },
      })
    }
  }

  return { entries: resolved, renamedCount }
}

/** 恢复设置时：若备份未带 Key 而本机已配置 Key，保留本机 Key，避免恢复一份脱敏备份后把现有接口搞断。 */
export function mergeImportedSettings(current: AiSettings, imported: AiSettings): AiSettings {
  // 对当前站点的信任只由本机决定，导入备份不能替用户开启中转。
  const next = { ...sanitizeSettings(imported), useProxy: current.useProxy }
  if (!next.apiKey.trim() && current.apiKey.trim()) {
    return { ...next, apiKey: current.apiKey }
  }
  return next
}

/** 触发浏览器下载整库备份 JSON 文件（参考 downloadDocFile 在 finally 中清理节点）。 */
export function downloadBackupFile(backup: LibraryBackup): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  const content = serializeLibraryBackup(backup)
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  let a: HTMLAnchorElement | null = null
  try {
    a = document.createElement('a')
    a.href = url
    a.download = backupFileName(backup.exportedAt)
    a.hidden = true
    document.body.appendChild(a)
    a.click()
    return true
  } catch {
    return false
  } finally {
    if (a && a.parentNode) a.parentNode.removeChild(a)
    globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
