// ============================================================
// 上下文卡片的纯逻辑：持久化数据清洗、段落引用裁剪、手动卡片排序。
//
// 为什么单独一层：上下文卡片会从 IndexedDB 读回来（可能是旧版本/被手改坏的数据），
// 也可能因为删段/撤销而指向不存在的段落。这些规则必须能脱离 store 单测，
// 否则只能在浏览器里碰运气发现脏数据把候选卡变成空卡。
// ============================================================

import type { ContextCard, ContextKind, ID, NoteCategory, StoredContext } from '../types.ts'

export const NOTE_CATEGORIES: Record<NoteCategory, string> = {
  requirement: '写作要求', character: '人物设定', background: '背景资料', reference: '普通参考',
}

// 提示与落盘共用规则。固定模式移除手动段落不阻止它日后作为相邻正文出现。
export function excludeOnRemove(card: ContextCard, smartEnabled = false): boolean {
  return Boolean(card.paragraphIds?.length) && (card.source === 'auto' || smartEnabled)
}

export function noteCategory(raw: unknown): NoteCategory {
  return typeof raw === 'string' && Object.hasOwn(NOTE_CATEGORIES, raw) ? raw as NoteCategory : 'reference'
}

/** 卡片标题的长度上限：上下文标题只是 prompt 里的一行标记，超长会让卡片列表和 prompt 一起变难读 */
export const CARD_LABEL_MAX = 60
/** 一张段落卡最多引用多少段：正常场景一张卡就是一段，留一点余量兼容旧数据 */
export const CARD_PARAGRAPHS_MAX = 50
/** 备注正文的长度上限（和导入/分段逻辑无关，纯粹是别让一条笔记顶掉整次预算） */
export const CARD_TEXT_MAX = 20000
/**
 * 自动排除列表的独立上限（不复用 CARD_PARAGRAPHS_MAX）：
 * 排除项会跨段落累积，50 条很容易到；被截掉的段刷新后会作为自动卡片重新出现，
 * 和「删掉的自动段不再加回」的承诺冲突。
 */
export const AUTO_EXCLUDED_MAX = 500

/** 卡片标题的默认值：清空标题（内存态）与读回清洗共用同一套规则，避免两处文案漂移 */
export function defaultLabelOf(kind: ContextKind): string {
  if (kind === 'note') return '备注'
  if (kind === 'outline') return '大纲'
  return '上下文'
}

const KINDS: ContextKind[] = ['paragraphs', 'document', 'note', 'outline']

export function emptyStoredContext(): StoredContext {
  return { version: 1, cards: [], autoExcluded: [] }
}

/**
 * 排除列表保留「最近的」limit 条：store 是向后追加的，最早排除的在头部。
 * 丢头部才对（丢尾部会把用户刚删掉的段又放回来）。
 */
function cleanExcludedIds(raw: unknown): ID[] {
  if (!Array.isArray(raw)) return []
  // 倒序去重 + 截断再翻回来：cleanIds 保留「首次出现」，倒序才能留下最近排除的条目。
  // 直接正序去重 + slice(-N) 会先保留头部老记录、再把它剪掉，最近排除的段反而回来了。
  return cleanIds(raw.slice().reverse(), AUTO_EXCLUDED_MAX).reverse()
}

function cleanIds(raw: unknown, limit: number): ID[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= limit) break
  }
  return out
}

function normalizeCard(raw: unknown): ContextCard | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ContextCard>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (!id) return null
  const kind = KINDS.includes(r.kind as ContextKind) ? (r.kind as ContextKind) : 'note'
  const label = (typeof r.label === 'string' ? r.label.trim() : '').slice(0, CARD_LABEL_MAX)
  const text = (typeof r.text === 'string' ? r.text : '').slice(0, CARD_TEXT_MAX)
  const paragraphIds = cleanIds(r.paragraphIds, CARD_PARAGRAPHS_MAX)
  if (kind === 'note') {
    if (!text.trim()) return null
    return { id, kind, label: label || defaultLabelOf(kind), text, category: noteCategory(r.category), source: 'user', enabled: r.enabled !== false }
  }
  // 大纲卡片只做引用、不带内容：注入时从当前文档实时读大纲，所以不需要段落引用
  if (kind === 'outline') {
    return { id, kind, label: label || defaultLabelOf(kind), source: 'user', enabled: r.enabled !== false }
  }
  // 段落类卡片没有段落引用就是一张永远发不出内容的空卡
  if (paragraphIds.length === 0) return null
  return {
    id,
    kind,
    label: label || defaultLabelOf(kind),
    paragraphIds,
    source: 'user',
    enabled: r.enabled !== false,
  }
}

/**
 * 把 IndexedDB 里读出来的上下文配置洗干净。
 * 任何一条坏数据都不该让应用崩，也不该变成「看起来有、实际发不出去」的空卡。
 */
export function normalizeStoredContext(raw: unknown): StoredContext {
  if (!raw || typeof raw !== 'object') return emptyStoredContext()
  const r = raw as Partial<StoredContext>
  const seen = new Set<string>()
  const cards: ContextCard[] = []
  for (const item of Array.isArray(r.cards) ? r.cards : []) {
    const card = normalizeCard(item)
    if (!card || seen.has(card.id)) continue
    seen.add(card.id)
    cards.push(card)
  }
  return { version: 1, cards, autoExcluded: cleanExcludedIds(r.autoExcluded) }
}

/**
 * 清掉指向不存在段落的引用（文档被删过段、撤销过、或者上下文存下来之后段落又变了）。
 * 段落卡引用全没了就整张丢弃；备注卡没有段落引用，原样保留。
 */
export function pruneStoredContext(ctx: StoredContext, exists: (id: ID) => boolean): StoredContext {
  const cards: ContextCard[] = []
  for (const card of ctx.cards) {
    // 备注与大纲都不引用段落 id：没有「悬空引用」要裁，必须原样保留，
    // 否则刷新/切回文档时这张卡会被静默丢掉（大纲卡尤其明显：用户加了却不见了）
    if (card.kind === 'note' || card.kind === 'outline') {
      cards.push(card)
      continue
    }
    const ids = (card.paragraphIds ?? []).filter((id) => exists(id))
    if (ids.length === 0) continue
    cards.push({ ...card, paragraphIds: ids })
  }
  return { version: 1, cards, autoExcluded: ctx.autoExcluded.filter((id) => exists(id)) }
}

/**
 * 手动卡片上移 / 下移。自动卡片始终排在前面（它们由 rebuildAutoContext 重建，顺序由文档位置决定），
 * 这里只在手动卡片之间交换，并返回「自动卡 + 新顺序手动卡」，避免调用方再拼一次。
 */
export function moveUserCard(cards: ContextCard[], id: ID, dir: -1 | 1): ContextCard[] {
  const auto = cards.filter((c) => c.source === 'auto')
  const users = cards.filter((c) => c.source !== 'auto')
  const index = users.findIndex((c) => c.id === id)
  if (index < 0) return cards
  const target = index + dir
  if (target < 0 || target >= users.length) return cards
  const next = users.slice()
  const moved = next[index]
  next[index] = next[target]
  next[target] = moved
  return [...auto, ...next]
}

/** 从当前卡片列表里取出要持久化的部分（只存手动卡） */
export function userCardsOf(cards: ContextCard[]): ContextCard[] {
  return cards.filter((c) => c.source === 'user')
}
