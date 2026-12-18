import { delMany, get, set, setMany, update } from 'idb-keyval'
import type { AiSettings, Doc, DocMeta, ID, StoredContext, StoredOutline } from '../types'
import type { BackupDocEntry, BackupImportMode } from './backup.ts'
import { DEFAULT_ACTIONS, normalizeActions } from './actions.ts'
import { normalizeStoredContext } from './context-cards.ts'
import { normalizeStoredOutline } from './outline.ts'
import { normalizeDocVersions, VersionBackupError, type DocVersion } from './versions.ts'
import {
  AUTO_NEXT_DEFAULT,
  AUTO_NEXT_MAX,
  AUTO_NEXT_MIN,
  AUTO_PREV_DEFAULT,
  AUTO_PREV_MAX,
  AUTO_PREV_MIN,
  CONTEXT_WINDOW_DEFAULT,
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  MAX_TOKENS_DEFAULT,
  MAX_TOKENS_MAX,
  MAX_TOKENS_MIN,
  TEMPERATURE_DEFAULT,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
} from './limits.ts'
import { EMPTY_FIM, normalizeFim } from './fim.ts'
import { normalizeSmartWindow } from './smart-window.ts'

const K_SETTINGS = 'runbi:settings'
const K_OPEN_TABS = 'runbi:open-tabs'
const K_INDEX = 'runbi:docs:index'
const docKey = (id: string) => `runbi:doc:${id}`
const ctxKey = (id: string) => `runbi:doc-context:${id}`
const outlineKey = (id: string) => `runbi:doc-outline:${id}`
const versionsKey = (id: ID) => `runbi:doc-versions:${id}`

export const DEFAULT_SETTINGS: AiSettings = {
  baseUrl: '',
  useProxy: false,
  apiKey: '',
  model: '',
  temperature: TEMPERATURE_DEFAULT,
  maxTokens: MAX_TOKENS_DEFAULT,
  contextWindow: CONTEXT_WINDOW_DEFAULT,
  autoPrev: AUTO_PREV_DEFAULT,
  autoNext: AUTO_NEXT_DEFAULT,
  smartWindow: normalizeSmartWindow(undefined),
  systemPrompt: '',
  fim: EMPTY_FIM,
  actions: DEFAULT_ACTIONS,
}

export const PROVIDER_PRESETS: { id: string; name: string; baseUrl: string; model: string }[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'moonshot', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'zhipu', name: '智谱（需中转）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
]

/** 全默认设置（新增设置字段时只改这一处，避免三处兜底分支漏改） */
function defaultSettings(): AiSettings {
  return { ...DEFAULT_SETTINGS, actions: normalizeActions(undefined), fim: normalizeFim(undefined) }
}

function pickString(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback
}

/** 浮点区间配置（温度）：非 number 回退默认值，越界夹到区间内 */
function pickFloatRange(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.min(max, Math.max(min, v))
}

/** token 类整数：0 / 负数 / 非整数（含字符串）一律回退默认值；合法值夹到区间内 */
function pickBoundedInt(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) return fallback
  return Math.min(max, Math.max(min, v))
}

/** 0 也合法的整数配置（自动上下文窗口）：越界夹到区间内，脏类型回退默认值 */
function pickRange(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) return fallback
  return Math.min(max, Math.max(min, v))
}

/**
 * 把 IndexedDB 里读出来的设置洗干净。
 * 不能直接 `{...默认, ...s}`：`s` 是任意值（可能被手改、可能是老版本结构、甚至被写成字符串），
 * `null` / 数字 / 负数这类脏字段会盖掉默认值，而设置页会直接 `settings.baseUrl.trim()`、
 * `value={settings.model}` —— 一崩就是白屏。逐字段做类型校验，未知字段一律丢弃。
 */
export function sanitizeSettings(raw: unknown): AiSettings {
  const d = defaultSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d
  const r = raw as Record<string, unknown>
  return {
    baseUrl: pickString(r.baseUrl, d.baseUrl),
    useProxy: r.useProxy === true,
    apiKey: pickString(r.apiKey, d.apiKey),
    model: pickString(r.model, d.model),
    temperature: pickFloatRange(r.temperature, d.temperature, TEMPERATURE_MIN, TEMPERATURE_MAX),
    // 读回时也夹一次上下界：导入 / 手改过的越界值不能原样进入后续请求
    maxTokens: pickBoundedInt(r.maxTokens, d.maxTokens, MAX_TOKENS_MIN, MAX_TOKENS_MAX),
    contextWindow: pickBoundedInt(r.contextWindow, d.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX),
    // 自动上下文窗口允许 0（=不自动带），但不能是负数/小数；上限防止把整篇文档塞进预算
    autoPrev: pickRange(r.autoPrev, d.autoPrev, AUTO_PREV_MIN, AUTO_PREV_MAX),
    autoNext: pickRange(r.autoNext, d.autoNext, AUTO_NEXT_MIN, AUTO_NEXT_MAX),
    smartWindow: normalizeSmartWindow(r.smartWindow),
    systemPrompt: typeof r.systemPrompt === 'string' ? r.systemPrompt : d.systemPrompt,
    // actions / fim 有各自的清洗函数（老版本没有这些字段时回退默认）
    actions: normalizeActions(r.actions),
    fim: normalizeFim(r.fim),
  }
}

export async function loadSettings(): Promise<AiSettings> {
  try {
    const raw = await get<Partial<AiSettings>>(K_SETTINGS)
    const settings = sanitizeSettings(raw)
    // 自动模式留给启动后的后台探测，读取本地数据不等待网络。
    if (raw?.useProxy === undefined) settings.useProxy = undefined
    return settings
  } catch {
    return defaultSettings()
  }
}

export async function saveSettings(s: AiSettings): Promise<void> {
  await set(K_SETTINGS, s)
}

/** 刷新后要恢复的标签页会话状态 */
export interface PersistedTabs {
  /** 打开中的文档 id，按标签栏顺序 */
  tabIds: ID[]
  /** 激活的是哪一篇 */
  activeId: ID | null
  /** 刷新时是不是停在文档列表 */
  listOpen: boolean
}

export async function loadOpenTabs(): Promise<PersistedTabs | null> {
  try {
    const saved = await get<PersistedTabs>(K_OPEN_TABS)
    if (!saved || !Array.isArray(saved.tabIds)) return null
    // 外部数据：去空、去重。重复 id 会让标签栏出现重复 key 和重复标签
    const tabIds = [
      ...new Set(saved.tabIds.filter((id): id is ID => typeof id === 'string' && id.length > 0)),
    ]
    return {
      tabIds,
      activeId: typeof saved.activeId === 'string' ? saved.activeId : null,
      listOpen: saved.listOpen === true,
    }
  } catch {
    return null
  }
}

export async function saveOpenTabs(tabs: PersistedTabs): Promise<void> {
  await set(K_OPEN_TABS, tabs)
}

/** 备份及写操作必须区分索引为空和读取失败。只有列表展示允许吞掉异常。 */
export async function readDocIndex(): Promise<DocMeta[]> {
  const list = await get<DocMeta[]>(K_INDEX)
  return Array.isArray(list) ? list : []
}

export async function loadDocMetas(): Promise<DocMeta[]> {
  try {
    return await readDocIndex()
  } catch {
    return []
  }
}

async function writeIndex(metas: DocMeta[]): Promise<void> {
  const sorted = [...metas].sort((a, b) => b.updatedAt - a.updatedAt)
  await set(K_INDEX, sorted)
}

export async function loadDoc(id: string): Promise<Doc | null> {
  try {
    const d = await get<Doc>(docKey(id))
    return d ?? null
  } catch {
    return null
  }
}

function docMetaOf(doc: Doc): DocMeta {
  const chars = doc.paragraphs.reduce((n, p) => n + p.text.length, 0)
  return {
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updatedAt,
    chars,
  }
}

/** 保存文档并同步索引。索引里只存轻量元信息。 */
export async function saveDoc(doc: Doc): Promise<DocMeta[]> {
  // 写入时读取索引失败必须中止，不能像列表展示那样降级为空数组再覆盖原索引。
  const metas = await readDocIndex()
  const next = metas.filter((m) => m.id !== doc.id)
  next.push(docMetaOf(doc))
  await setMany([
    [docKey(doc.id), doc],
    [K_INDEX, sortMetas(next)],
  ])
  return next
}

async function readDocOutline(id: string): Promise<StoredOutline> {
  return normalizeStoredOutline(await get<unknown>(outlineKey(id)))
}

/** 读某篇文档的大纲；读不到 / 数据坏了都返回空大纲，不会 throw */
export async function loadDocOutline(id: string): Promise<StoredOutline> {
  try {
    return await readDocOutline(id)
  } catch {
    return normalizeStoredOutline(undefined)
  }
}

export async function saveDocOutline(id: string, outline: StoredOutline): Promise<void> {
  await set(outlineKey(id), outline)
}

async function readDocContext(id: string): Promise<StoredContext> {
  return normalizeStoredContext(await get<unknown>(ctxKey(id)))
}

/** 读某篇文档持久化的上下文配置；读不到 / 数据坏了都返回空配置，不会 throw */
export async function loadDocContext(id: string): Promise<StoredContext> {
  try {
    return await readDocContext(id)
  } catch {
    return normalizeStoredContext(undefined)
  }
}

export async function saveDocContext(id: string, ctx: StoredContext): Promise<void> {
  await set(ctxKey(id), ctx)
}

/** 读取失败必须上报，避免界面误称历史为空或备份悄悄遗漏旧稿。 */
export async function loadDocVersions(id: ID): Promise<DocVersion[]> {
  return normalizeDocVersions(await get<unknown>(versionsKey(id)))
}

/** 同一篇稿子可能在两个浏览器标签中打开，读取和写回必须在同一事务内完成。 */
async function updateVersions(id: ID, change: (versions: DocVersion[]) => DocVersion[]): Promise<DocVersion[]> {
  let next: DocVersion[] = []
  await update<unknown>(versionsKey(id), (raw) => {
    next = change(normalizeDocVersions(raw))
    return next
  })
  return next
}

export async function addDocVersion(id: ID, version: DocVersion): Promise<DocVersion[]> {
  const [snapshot] = normalizeDocVersions([version])
  return updateVersions(id, (versions) => {
    if (versions.some((v) => v.id === snapshot.id)) throw new Error('版本标识重复')
    return [snapshot, ...versions]
  })
}

export async function deleteDocVersion(id: ID, versionId: ID): Promise<DocVersion[]> {
  return updateVersions(id, (versions) => versions.filter((v) => v.id !== versionId))
}

export async function deleteDocData(id: string): Promise<DocMeta[]> {
  const metas = await readDocIndex()
  const next = metas.filter((m) => m.id !== id)
  // 正文和附属数据一起删除，否则同 id 重建会读到旧稿。
  await delMany([docKey(id), ctxKey(id), outlineKey(id), versionsKey(id)])
  await writeIndex(next)
  return next
}

/** 读取整库全部文档及关联的上下文、大纲和历史版本（跳过已缺失正文的孤立索引条目）。 */
export async function loadAllDocEntries(): Promise<BackupDocEntry[]> {
  const metas = await readDocIndex()
  const raw = await Promise.all(
    metas.map(async (m) => {
      // 展示用的 loadDoc 会吞掉存储异常，导出时不能把这种情况当作孤立索引。
      const doc = await get<Doc>(docKey(m.id)).catch(() => {
        throw new VersionBackupError(`无法读取《${m.title}》的正文`)
      })
      if (doc === undefined) return null
      // 旧库没有笔记或大纲时仍可导出，读取异常时不能用空内容覆盖用户的数据。
      const [context, outline, versions] = await Promise.all([
        readDocContext(m.id).catch(() => {
          throw new VersionBackupError(`无法读取《${doc.title}》的上下文和笔记`)
        }),
        readDocOutline(m.id).catch(() => {
          throw new VersionBackupError(`无法读取《${doc.title}》的大纲`)
        }),
        loadDocVersions(m.id).catch(() => {
          throw new VersionBackupError(`无法读取《${doc.title}》的历史版本`)
        }),
      ])
      return { doc, context, outline, versions }
    }),
  )
  return raw.filter((item) => item !== null)
}

function sortMetas(metas: DocMeta[]): DocMeta[] {
  return [...metas].sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 把备份里的文档（及可选设置）写入 IndexedDB。
 * 覆盖模式下遵循「先写新数据，再删旧残留」：避免写入中途配额失败把旧库先清空。
 */
export async function importLibraryEntries(opts: {
  entries: BackupDocEntry[]
  mode: BackupImportMode
  settings?: AiSettings
}): Promise<DocMeta[]> {
  const oldMetas = await readDocIndex()

  const newMetas = opts.entries.map((e) => docMetaOf(e.doc))
  const newIds = new Set(newMetas.map((m) => m.id))
  const merged =
    opts.mode === 'merge'
      ? sortMetas([...oldMetas.filter((m) => !newIds.has(m.id)), ...newMetas])
      : sortMetas(newMetas)

  // 历史可能比正文大很多，写入超出配额时需让正文、历史与索引一起回滚。
  const writes: [string, unknown][] = [[K_INDEX, merged]]
  for (const { doc, context, outline, versions } of opts.entries) {
    writes.push(
      [docKey(doc.id), doc],
      [ctxKey(doc.id), context],
      [outlineKey(doc.id), outline],
      [versionsKey(doc.id), versions ?? []],
    )
  }
  if (opts.settings) writes.push([K_SETTINGS, opts.settings])
  await setMany(writes)

  if (opts.mode === 'replace') {
    await saveOpenTabs({ tabIds: [], activeId: null, listOpen: true })
    const obsoleteIds = oldMetas.map((m) => m.id).filter((id) => !newIds.has(id))
    await delMany(obsoleteIds.flatMap((id) => [docKey(id), ctxKey(id), outlineKey(id), versionsKey(id)]))
  }

  return merged
}
