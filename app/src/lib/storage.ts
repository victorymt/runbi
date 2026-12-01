import { get, set, del } from 'idb-keyval'
import type { AiSettings, Doc, DocMeta, ID } from '../types'
import { DEFAULT_ACTIONS, normalizeActions } from './actions.ts'
import { EMPTY_FIM, normalizeFim } from './fim.ts'

const K_SETTINGS = 'runbi:settings'
const K_OPEN_TABS = 'runbi:open-tabs'
const K_INDEX = 'runbi:docs:index'
const docKey = (id: string) => `runbi:doc:${id}`

export const DEFAULT_SETTINGS: AiSettings = {
  baseUrl: '',
  apiKey: '',
  model: '',
  temperature: 0.8,
  maxTokens: 2000,
  contextWindow: 32000,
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

export async function loadSettings(): Promise<AiSettings> {
  try {
    const s = await get<AiSettings>(K_SETTINGS)
    // actions 可能是老版本存下的（没有提示词字段）或被手改坏的，统一过一遍校验；
    // fim 是老版本完全没有的字段，也必须补默认值，否则设置页读到 undefined 直接崩。
    if (!s) return defaultSettings()
    return { ...defaultSettings(), ...s, actions: normalizeActions(s.actions), fim: normalizeFim(s.fim) }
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

export async function loadDocMetas(): Promise<DocMeta[]> {
  try {
    const list = await get<DocMeta[]>(K_INDEX)
    return Array.isArray(list) ? list : []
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

/** 保存文档并同步索引。索引里只存轻量元信息。 */
export async function saveDoc(doc: Doc): Promise<DocMeta[]> {
  await set(docKey(doc.id), doc)
  const metas = await loadDocMetas()
  const chars = doc.paragraphs.reduce((n, p) => n + p.text.length, 0)
  const meta: DocMeta = {
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updatedAt,
    chars,
  }
  const next = metas.filter((m) => m.id !== doc.id)
  next.push(meta)
  await writeIndex(next)
  return next
}

export async function deleteDocData(id: string): Promise<DocMeta[]> {
  await del(docKey(id))
  const metas = await loadDocMetas()
  const next = metas.filter((m) => m.id !== id)
  await writeIndex(next)
  return next
}
