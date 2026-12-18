import { create } from 'zustand'
import type {
  ActionMeta,
  AiActionId,
  AiErrorInfo,
  AiRun,
  AiSettings,
  ApplyMode,
  ContextCard,
  Doc,
  DocMeta,
  DocSnapshot,
  EditHistory,
  ID,
  NoteCategory,
  Paragraph,
  ParkedTab,
  OutlineCheckResult,
  SheetKind,
  StoredContext,
  StoredOutline,
  Toast,
} from './types'
import {
  actionMeta,
  createAction,
  defaultActionOrder,
  isDefaultActionOrder,
  moveActionOrder,
  moveActionStep,
  normalizeActions,
} from './lib/actions'
import {
  docTitleFromText,
  insertParagraphAfter,
  makeParagraph,
  moveParagraph,
  newId,
  paragraphsFromText,
} from './lib/paragraphs'
import { buildPromptPlan } from './lib/context'
import { normalizeSmartWindow, smartNeighbors } from './lib/smart-window'
import { chatConfigError, fimConfigError, streamChat, streamFim } from './lib/ai'
import { startProxyProbe } from './lib/ai-request'
import {
  changeLevel,
  emptyOutline,
  insertNode,
  isOutlineStale,
  OUTLINE_NOTE_MAX,
  OUTLINE_MAX_NODES,
  outlineSignature,
  outlineChapterScope,
  paragraphRangeOf,
  markNodeSynced,
  moveNode,
  removeNode,
  siblingDropTarget,
  sourceSignature,
  updateNode,
} from './lib/outline'
import { extractOutline } from './lib/outline-extract'
import { checkOutlineDeviation as runOutlineCheck } from './lib/outline-check'
import {
  excludeOnRemove,
  CARD_LABEL_MAX,
  CARD_TEXT_MAX,
  defaultLabelOf,
  moveUserCard,
  noteCategory,
  pruneStoredContext,
  userCardsOf,
} from './lib/context-cards'
import {
  emptyHistory,
  pushSnapshot,
  redoStep,
  shouldCoalesce,
  snapshotOf,
  undoStep,
  type CaptureMeta,
} from './lib/history'
import {
  AUTO_NEXT_DEFAULT,
  AUTO_NEXT_MAX,
  AUTO_NEXT_MIN,
  AUTO_PREV_DEFAULT,
  AUTO_PREV_MAX,
  AUTO_PREV_MIN,
} from './lib/limits'
import {
  addDocVersion,
  DEFAULT_SETTINGS,
  deleteDocData,
  deleteDocVersion,
  importLibraryEntries,
  loadAllDocEntries,
  loadDoc,
  loadDocContext,
  loadDocMetas,
  loadDocOutline,
  loadDocVersions,
  loadOpenTabs,
  loadSettings,
  readDocIndex,
  saveDoc,
  saveDocContext,
  saveDocOutline,
  saveOpenTabs,
  saveSettings,
} from './lib/storage'
import { matchesVersion, VERSION_NAME_MAX, VersionBackupError, type DocVersion } from './lib/versions'
import {
  buildLibraryBackup,
  mergeImportedSettings,
  resolveBackupImportEntries,
  type BackupImportMode,
  type LibraryBackup,
} from './lib/backup'
import {
  replaceAllInParagraphs,
  replaceSingleMatch,
  type FindMatch,
  type FindOptions,
} from './lib/find'

interface OutlinePreview {
  paragraphs: Paragraph[]
  base: StoredOutline
  next: StoredOutline
  chapterTitle?: string
}

interface AppState {
  // ---- data ----
  ready: boolean
  checkingProxy: boolean
  docMetas: DocMeta[]
  doc: Doc | null
  settings: AiSettings

  // ---- editor ----
  activeParagraphId: ID | null

  // ---- context ----
  contextCards: ContextCard[]
  /** 当前文档的大纲（正文的结构契约）；空大纲 = 还没提取过 */
  outline: StoredOutline
  /** 正在提取大纲（用于面板按钮的 loading 态） */
  outlineLoading: boolean
  outlineProgress: { batch: number; total: number } | null
  outlinePreview: OutlinePreview | null
  /** 最近一次语义偏离检查的结果（只在内存：与当次大纲+正文强绑定） */
  outlineCheck: OutlineCheckResult | null
  /** 正在做语义偏离检查 */
  outlineCheckLoading: boolean
  /** 本轮被用户忽略的问题 id */
  outlineCheckDismissed: ID[]
  /** 「看这几段」：从大纲条目定位到正文时的高亮范围（1-based 闭区间，临时，不落盘） */
  locatedRange: { from: number; to: number; ids?: Set<ID> } | null
  /**
   * 正文下方那条大纲条是否展开。
   * 只放内存不落盘：这是「当前这次编辑想不想看结构」的临时选择，
   * 默认展开才是对的，下次打开自动回到展开态。
   */
  outlineBarOpen: boolean
  /** 用户手动删掉/停用的自动上下文段落 id，切换段落重建时不再加回来 */
  autoExcluded: ID[]

  // ---- 撤销 / 重做 ----
  /** 当前激活文档的编辑历史（切标签时随文档一起进出 parkedTabs） */
  history: EditHistory
  /** 上一步历史操作的合并键（内部状态，用于把连续输入并成一步） */
  historyMeta: CaptureMeta | null
  undo: () => void
  redo: () => void
  // 持久版本按文档读写，只在打开面板时加载，避免每个后台标签常驻多份全文。
  listVersions: (docId: ID) => Promise<DocVersion[]>
  saveVersion: (docId: ID, name: string) => Promise<DocVersion[] | null>
  deleteVersion: (docId: ID, versionId: ID) => Promise<DocVersion[] | null>
  restoreVersion: (docId: ID, versionId: ID) => Promise<boolean>
  /** 把一段按给定内容切分：parts[0] 留在本段，其余依序成为新段落（回车/多行粘贴共用，一步撤销） */
  splitParagraph: (pid: ID, parts: string[]) => ID | null
  /** 把本段并进上一段（段首退格），整件事算一步撤销；currentText 用于带上 DOM 里还没同步进 store 的实时文本 */
  mergeParagraphUp: (pid: ID, currentText?: string) => boolean
  /** 将指定段落上移（-1）或下移（1）一位；原子撤销、重建自动上下文，只读或越界返回 false */
  moveParagraphBy: (pid: ID, delta: -1 | 1) => boolean
  /** 在指定段落下方插入空段并激活它；原子撤销、重建自动上下文，只读或未知 id 返回 null */
  insertParagraphBelow: (pid: ID) => ID | null

  // ---- ai ----
  run: AiRun | null

  // ---- ui ----
  sheet: SheetKind
  toasts: Toast[]
  /** 只读模式：锁定正文编辑与 AI 应用，专注阅读/校对 */
  readOnly: boolean

  // ---- lifecycle ----
  hydrate: () => Promise<void>

  // ---- 多文档标签页 ----
  /** 打开中的标签（文档 id，按标签栏顺序），激活的那个也在里面 */
  tabIds: ID[]
  /** 非激活标签的完整状态；激活标签的内容在 doc / activeParagraphId / ... 上 */
  parkedTabs: Record<ID, ParkedTab>
  /** 是否正在显示文档列表（标签仍然保留在后台） */
  listOpen: boolean

  // ---- documents ----
  createDoc: (title?: string) => Promise<void>
  openDoc: (id: ID) => Promise<void>
  renameDoc: (title: string) => void
  deleteDoc: (id: ID) => Promise<void>
  importText: (raw: string, title?: string) => Promise<void>

  // ---- backup（整库导出 / 导入）----
  exportLibraryBackup: (opts?: { includeApiKey?: boolean }) => Promise<LibraryBackup | null>
  importLibraryBackup: (
    backup: LibraryBackup,
    opts: { mode: BackupImportMode; restoreSettings: boolean },
  ) => Promise<
    | { ok: true; importedDocs: number; renamedDocs: number; restoredSettings: boolean }
    | { ok: false; error: string }
  >

  // ---- tabs ----
  /** 切到另一个已打开的标签 */
  switchTab: (id: ID) => void
  /** 关闭某个标签；关掉的是激活标签时自动切到左邻（没有则右邻），都没了就回列表 */
  closeTab: (id: ID) => void
  /** 回到文档列表，标签保留在后台 */
  backToList: () => void

  // ---- editing ----
  setParagraphText: (pid: ID, text: string) => void
  setActiveParagraph: (pid: ID | null) => void
  removeParagraph: (pid: ID) => void

  // ---- find & replace（正文内查找替换）----
  replaceMatch: (match: FindMatch, replacement: string) => boolean
  replaceAllMatches: (query: string, replacement: string, opts?: FindOptions) => number

  // ---- context ----
  rebuildAutoContext: (targetIndex: number) => void
  addParagraphsToContext: (ids: ID[]) => void
  addNoteToContext: (text: string, label?: string, category?: NoteCategory) => void
  /** 编辑手动卡片：备注可改正文与标题，段落卡只改标题（正文跟着文档走） */
  updateContextCard: (id: ID, patch: { label?: string; text?: string; category?: NoteCategory }) => void
  /** 手动卡片上移 / 下移（自动卡片顺序由文档位置决定，不参与排序） */
  moveContextCard: (id: ID, dir: -1 | 1) => void
  removeContextCard: (id: ID) => void
  toggleContextCard: (id: ID) => void
  resetAutoExcluded: () => void

  // ---- outline（大纲：正文的结构契约）----
  /** 首次提取生成草稿，重提生成预览。返回是否成功（失败时 toast 说明原因） */
  extractDocOutline: (scope?: 'document' | 'chapter') => Promise<boolean>
  cancelOutlineExtraction: () => void
  applyOutlinePreview: () => boolean
  discardOutlinePreview: () => void
  /** 改节点标题 / 要点 */
  updateOutlineNode: (id: ID, patch: { title?: string; note?: string }) => void
  /** 新增节点：afterIndex 指定插在谁后面，省略则追加到末尾 */
  addOutlineNode: (afterIndex?: number) => ID | null
  /** 删除节点（不连带删正文） */
  removeOutlineNode: (id: ID) => void
  /** 升 / 降级 */
  changeOutlineLevel: (id: ID, delta: -1 | 1) => void
  /** 同级排序：移动到指定下标 */
  moveOutlineNode: (id: ID, toIndex: number) => void
  /** 同级拖拽排序：落点会吸附到最近的同级锚点，跨级拖动被夹回同一父级下 */
  dragOutlineNode: (id: ID, dropTo: number) => void
  /** 在当前上下文里加一张「大纲」卡片（已存在则不动），返回是否新增 */
  addOutlineToContext: () => boolean
  /** 把节点标记为「已同步」：清掉 editedAt，这一轮的待同步提示到此为止 */
  markOutlineNodeSynced: (id: ID) => void
  /** 采纳草稿（编辑任一节点也会自动采纳） */
  adoptOutline: () => void
  /** 恢复上一版大纲（重新提取 / 清空之前的那一版） */
  restoreOutlinePrevious: () => void
  /** 清空大纲（不删正文） */
  clearOutline: () => void
  /** 当前大纲相对正文是否已过期（派生，不存字段） */
  isOutlineOutdated: () => boolean
  /** 对照大纲检查正文是否写偏（显式触发，一次非流式请求）；返回是否成功 */
  checkOutlineDeviation: () => Promise<boolean>
  /** 忽略一条检查结论（仅本轮） */
  dismissOutlineIssue: (id: string) => void
  /** 忽略本轮全部结论 */
  dismissAllOutlineIssues: () => void
  /** 把一条结论写进对应节点的要点（持久化，用户之后仍可编辑）；返回是否真的写入了 */
  applyOutlineIssueToNote: (id: string) => boolean
  /** 检查结果相对当前大纲 / 正文是否已过期（派生） */
  isOutlineCheckStale: () => boolean
  /** 从大纲条目跳到它覆盖的正文：滚动到第一段并高亮整段范围（不抢焦点，手机上不弹键盘） */
  locateOutlineNode: (id: ID) => boolean
  /** 清掉定位高亮 */
  clearLocatedRange: () => void
  /** 展开 / 收起正文下方的大纲条 */
  toggleOutlineBar: () => void

  // ---- settings ----
  updateSettings: (patch: Partial<AiSettings>) => void

  // ---- actions（用户可自定义的动作与提示词）----
  saveAction: (action: ActionMeta) => void
  deleteAction: (id: AiActionId) => void
  resetActions: () => void
  newAction: () => ActionMeta
  /** 拖拽落点排序：把 id 移到 toIndex（越界夹取，无变化时不写盘） */
  moveAction: (id: AiActionId, toIndex: number) => void
  /** 键盘 / 按钮用的单步排序；到边界时什么都不做 */
  moveActionBy: (id: AiActionId, dir: -1 | 1) => void
  /** 恢复默认排序：内置动作按内置顺序在前，自定义动作保持相对顺序在后；不动提示词、不删动作 */
  resetActionOrder: () => void

  // ---- ai run ----
  startRun: (actionId: AiActionId, opts?: { instruction?: string; mode?: ApplyMode }) => Promise<void>
  cancelRun: () => void
  acceptRun: () => void
  discardRun: () => void
  setRunMode: (mode: ApplyMode) => void

  // ---- ui ----
  setReadOnly: (v: boolean) => void
  toggleReadOnly: () => void
  openSheet: (kind: SheetKind) => void
  closeSheet: () => void
  toast: (text: string, kind?: Toast['kind']) => void
  dismissToast: (id: ID) => void
}

let abortController: AbortController | null = null

/** 编辑后延迟多久落盘（防抖）。导出是为了让测试用同一个值，而不是自己抄一份 */
export const SAVE_DEBOUNCE_MS = 500

/**
 * 待保存的改动。按 docId 分开记，不能用模块级单一计时器：
 * 否则编辑完 A 后立刻切到 B 再编辑，B 的 scheduleSave 会把 A 的待保存任务 clear 掉，
 * A 最后一次改动就永久丢在内存里了。
 */
const saveTimers = new Map<ID, ReturnType<typeof setTimeout>>()
const pendingSaves = new Map<ID, Doc>()
/** 已删除文档的墓碑：排队中的保存任务看到它就直接跳过，避免删掉的文档被写回来 */
const deletedDocs = new Set<ID>()
/**
 * 存储写失败按「文案」分别只提醒一次：
 * 连续失败时逐条 toast 会刷屏，但用单一全局开关又会让换了一类错误后完全不提示。
 */
const warnedMessages = new Set<string>()

function warnStorageOnce(message: string) {
  if (warnedMessages.has(message)) return
  warnedMessages.add(message)
  useApp.getState().toast(message, 'error')
}

/**
 * 所有 IndexedDB 写操作串行化。
 * saveDoc 会「读索引 → 改一条 → 写回索引」，两个保存并发跑就会各自基于旧快照回写，
 * 后完成的那次会把前一次的结果覆盖掉（例如新建的文档从列表里消失）。
 */
let writeChain: Promise<unknown> = Promise.resolve()

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  // 无论上一个任务成功还是失败，都要接着跑下一个；链上只留一个永不 reject 的尾巴
  const run = writeChain.then(task, task)
  writeChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

function persistDoc(doc: Doc): Promise<void> {
  return enqueueWrite(async () => {
    if (deletedDocs.has(doc.id)) return
    const metas = await saveDoc(doc)
    useApp.setState({ docMetas: metas })
  }).catch(() => {
    // IndexedDB 写入失败（配额超限 / 隐私模式）不能变成静默的 unhandled rejection
    warnStorageOnce('保存失败，请检查浏览器存储空间')
  })
}

function scheduleSave(doc: Doc) {
  pendingSaves.set(doc.id, doc)
  const timer = saveTimers.get(doc.id)
  if (timer) clearTimeout(timer)
  saveTimers.set(
    doc.id,
    setTimeout(() => {
      saveTimers.delete(doc.id)
      const latest = pendingSaves.get(doc.id)
      pendingSaves.delete(doc.id)
      if (latest) void persistDoc(latest)
    }, SAVE_DEBOUNCE_MS),
  )
}

/**
 * 切走 / 关闭 / 新建文档前，把还没落盘的改动立刻写掉。
 * 返回 Promise：调用方（新建、导入、打开）必须 await，否则它自己的写入会和这里并发。
 */
function flushSave(): Promise<void> {
  const tasks: Promise<void>[] = []
  for (const docId of [...saveTimers.keys()]) {
    const timer = saveTimers.get(docId)
    if (timer) clearTimeout(timer)
    saveTimers.delete(docId)
    const doc = pendingSaves.get(docId)
    pendingSaves.delete(docId)
    if (doc) tasks.push(persistDoc(doc))
  }
  return Promise.all(tasks).then(() => undefined)
}

/** 取出并清掉某个文档的待保存任务（返回最后一次改动，没有则 null） */
function takePendingDoc(id: ID): Doc | null {
  const timer = saveTimers.get(id)
  if (timer) clearTimeout(timer)
  saveTimers.delete(id)
  const doc = pendingSaves.get(id) ?? null
  pendingSaves.delete(id)
  return doc
}

/** 新建 / 导入共用：落盘并同步索引；失败时提示并返回 false */
async function persistNewDoc(doc: Doc, failMessage: string): Promise<boolean> {
  let metas: DocMeta[]
  try {
    metas = await enqueueWrite(() => saveDoc(doc))
  } catch {
    useApp.getState().toast(failMessage, 'error')
    return false
  }
  useApp.setState({ docMetas: metas })
  return true
}

/** 停掉正在进行的流式生成（请求还挂着的话会继续读流、白烧 token） */
function stopStream() {
  abortController?.abort()
  abortController = null
}

function touch(doc: Doc): Doc {
  return { ...doc, updatedAt: Date.now() }
}

/**
 * 在改动之前记一步历史。
 * text 类改动在合并窗口内只记第一次（连续打字 = 一步），结构操作永远单独成一步。
 */
function captureHistory(kind: CaptureMeta['kind'], key: string, snapshotDoc?: Doc): void {
  const { doc, activeParagraphId, history, historyMeta } = useApp.getState()
  if (!doc) return
  const next: CaptureMeta = { docId: doc.id, key, kind, at: Date.now() }
  if (shouldCoalesce(historyMeta, next)) {
    // 只是把窗口往后延：不新增快照，撤销点仍是「这一串输入开始之前」
    useApp.setState({ historyMeta: next })
    return
  }
  // snapshotDoc：调用方知道 DOM 里有 store 还没同步的文本时，用它构造快照，
  // 否则撤销会连那几个字一起吞掉（textarea 是非受控的）
  const snapDoc = snapshotDoc ?? doc
  useApp.setState({
    history: pushSnapshot(history, snapshotOf(snapDoc, activeParagraphId)),
    historyMeta: next,
  })
}

/**
 * 把当前文档的「用户上下文」写回 IndexedDB。
 * 自动卡片不落盘：它们是按当前段落重建出来的派生数据，存下来只会在刷新后变成过期快照。
 * 写失败不打断用户操作：上下文只影响下一次请求，刷新后退回自动重建 + 空手动卡。
 */
function persistUserContext(): void {
  const { doc, contextCards, autoExcluded } = useApp.getState()
  if (!doc) return
  const stored: StoredContext = { version: 1, cards: userCardsOf(contextCards), autoExcluded }
  void enqueueWrite(() => saveDocContext(doc.id, stored)).catch(() => {
    // 存不下就算了：不能因为存储异常把编辑流程打断
  })
}

/**
 * 把当前文档的大纲写回 IndexedDB。
 * 写失败不打断用户操作：大纲丢了还能重新提取，比卡住编辑流程好。
 */
/**
 * 进行中的大纲相关请求（提取 / 语义检查）。
 * 切标签时整组取消：结果已注定被丢弃，继续等只是白烧 token。
 * 用集合而不是两个变量：以后再加请求类型不用改取消链路。
 */
const outlineRequests = new Set<AbortController>()
let extractionRequest: AbortController | null = null
function persistOutline(): void {
  refreshSmartWindow()
  const { doc, outline } = useApp.getState()
  if (!doc) return
  void enqueueWrite(() => saveDocOutline(doc.id, outline)).catch(() => {
    // 存不下就算了
  })
}

/** 取消进行中的大纲请求：切标签 / 关闭面板时调用，别让已无意义的请求继续烧 token */
function abortOutlineRequests(): void {
  for (const controller of outlineRequests) controller.abort()
  outlineRequests.clear()
  extractionRequest = null
  useApp.setState({ outlineLoading: false, outlineProgress: null, outlineCheckLoading: false, outlinePreview: null })
}

function outlineSnapshot({ nodes, sourceSig, extractedAt, adopted, clippedParagraphIds }: StoredOutline): NonNullable<StoredOutline['previous']> {
  return { nodes, sourceSig, extractedAt, adopted, clippedParagraphIds }
}

/** 登记一个可取消的请求，返回它的 controller */
function trackOutlineRequest(): AbortController {
  const controller = new AbortController()
  outlineRequests.add(controller)
  return controller
}

/** 请求结束后注销（成功/失败/取消都要走），避免集合无限增长 */
function untrackOutlineRequest(controller: AbortController): void {
  outlineRequests.delete(controller)
}

/** 断开合并窗口：切段落 / 切标签 / 撤销重做之后调用，别把两段无关的输入并成一步 */
function resetHistoryMeta(): void {
  useApp.setState({ historyMeta: null })
}

/**
 * 段落被删除 / 合并 / 撤销之后，清理上下文里指向「已经不存在的段落」的引用。
 * 不清的话：手动添加的「第 N 段」卡片会静默变成空卡（发 prompt 时按 id 查不到正文），
 * 自动排除列表（autoExcluded）里也会留死 id，越攒越多。
 */
function pruneContextRefs(isGone: (id: ID) => boolean): void {
  const { contextCards, autoExcluded } = useApp.getState()
  let changed = false
  const cards: ContextCard[] = []
  for (const card of contextCards) {
    if (card.kind === 'note') {
      cards.push(card)
      continue
    }
    const ids = card.paragraphIds ?? []
    // 只用 text 字段的文档卡没有段落引用，保持原样
    if (ids.length === 0) {
      cards.push(card)
      continue
    }
    const kept = ids.filter((id) => !isGone(id))
    if (kept.length === ids.length) {
      cards.push(card)
      continue
    }
    changed = true
    if (kept.length > 0) cards.push({ ...card, paragraphIds: kept })
  }
  const keptExcluded = autoExcluded.filter((id) => !isGone(id))
  if (keptExcluded.length !== autoExcluded.length) changed = true
  if (!changed) return
  useApp.setState({ contextCards: cards, autoExcluded: keptExcluded })
  persistUserContext()
}

/**
 * 撤销/重做会改正文：正在流式生成的结果可能挂在即将不存在的段落上，
 * 继续读流只是白烧 token，直接停掉并提示（已经生成完成的结果卡保持不动）。
 */
function stopStreamingRunForHistory(): void {
  if (useApp.getState().run?.status !== 'streaming') return
  stopStream()
  useApp.setState({ run: null })
  useApp.getState().toast('已停止生成', 'info')
}

function makeVersion(doc: Doc, activeParagraphId: ID | null, name: string, automatic: boolean): DocVersion {
  return {
    id: newId(), name, automatic, savedAt: Date.now(), activeParagraphId,
    title: doc.title, paragraphs: doc.paragraphs.slice(),
  }
}

function canChangeVersions(id: ID): boolean {
  const { doc, readOnly, listOpen } = useApp.getState()
  return doc?.id === id && !readOnly && !listOpen && !deletedDocs.has(id)
}

/** 撤销和重做走防抖保存，恢复持久版本时正文与索引已一起落盘。 */
function applySnapshot(snap: DocSnapshot, savedMetas?: DocMeta[]): void {
  // 段落数组再复制一份：快照之后可能被重做栈继续持有，不能和当前文档共享同一个数组。
  // 用 touch 刷新 updatedAt：撤销/重做本身也是一次文档变更，不能让文档在列表里「跳回旧位置」。
  const paragraphs = snap.doc.paragraphs.slice()
  const doc = savedMetas ? { ...snap.doc, paragraphs } : touch({ ...snap.doc, paragraphs })
  const activeId =
    snap.activeParagraphId && paragraphs.some((p) => p.id === snap.activeParagraphId)
      ? snap.activeParagraphId
      : (paragraphs[0]?.id ?? null)
  useApp.setState({ doc, activeParagraphId: activeId, ...(savedMetas ? { docMetas: savedMetas } : {}) })
  if (!savedMetas) scheduleSave(doc)
  // 撤销可能把「快照之后新增的段落」撤掉：上下文里指向它们的引用要一起清掉
  const exists = new Set(paragraphs.map((p) => p.id))
  pruneContextRefs((id) => !exists.has(id))
  const idx = paragraphs.findIndex((p) => p.id === activeId)
  if (idx >= 0) useApp.getState().rebuildAutoContext(idx)
}

/** 把当前激活文档收进 parkedTabs（没有激活文档时原样返回副本） */
function parkActiveTab(): Record<ID, ParkedTab> {
  const { doc, activeParagraphId, contextCards, autoExcluded, outline, history, parkedTabs } = useApp.getState()
  const next = { ...parkedTabs }
  if (doc) {
    next[doc.id] = { doc, activeParagraphId, contextCards, autoExcluded, outline, history }
  }
  return next
}

/** 把一篇文档作为新标签打开；当前文档自动转入后台（内容仍在内存里，不会丢） */
function attachTab(doc: Doc, stored?: StoredContext, outline?: StoredOutline): void {
  const state = useApp.getState()
  stopStream()
  // 切文档就取消进行中的大纲提取：结果已注定被丢弃，继续读流只是白烧 token
  abortOutlineRequests()
  const parkedTabs = parkActiveTab()
  delete parkedTabs[doc.id]
  const tabIds = state.tabIds.includes(doc.id) ? state.tabIds : [...state.tabIds, doc.id]
  const first = doc.paragraphs[0]?.id ?? null
  useApp.setState({
    ...tabRestorePatch(parkedEntryOf(doc, stored, outline)),
    tabIds,
    parkedTabs,
  })
  if (first) {
    const idx = doc.paragraphs.findIndex((p) => p.id === first)
    useApp.getState().rebuildAutoContext(idx)
  }
  persistTabsSnapshot()
}

/**
 * 构造一个标签条目：默认停在首段。
 * stored 是这篇文档持久化的用户上下文（打开旧文档 / 刷新恢复时传入）；自动卡片稍后由
 * rebuildAutoContext 按当前段落补上，所以这里只放手动卡。
 */
function parkedEntryOf(doc: Doc, stored?: StoredContext, outline?: StoredOutline): ParkedTab {
  const exists = new Set(doc.paragraphs.map((p) => p.id))
  const ctx = stored ? pruneStoredContext(stored, (id) => exists.has(id)) : undefined
  return {
    doc,
    activeParagraphId: doc.paragraphs[0]?.id ?? null,
    contextCards: ctx?.cards ?? [],
    autoExcluded: ctx?.autoExcluded ?? [],
    outline: outline ?? emptyOutline(),
    history: emptyHistory(),
  }
}

/** 把标签页会话状态写下来，刷新后好恢复 */
function persistTabsSnapshot(): void {
  const { tabIds, doc, listOpen } = useApp.getState()
  void enqueueWrite(() => saveOpenTabs({ tabIds, activeId: doc?.id ?? null, listOpen })).catch(() => {
    // 会话状态存不下来不致命：下次刷新回到文档列表，文档本身不受影响
  })
}

/**
 * 启动时把上次打开的标签恢复出来。
 * 文档可能已经被删掉（或换了设备），所以要逐个校验：读不到的标签直接跳过。
 */
async function restoreTabs(): Promise<void> {
  const saved = await loadOpenTabs()
  if (!saved || saved.tabIds.length === 0) return

  const existing = new Set(useApp.getState().docMetas.map((m) => m.id))
  const ids = saved.tabIds.filter((id) => existing.has(id))
  if (ids.length === 0) return

  // 各篇互不依赖，并行读：restoreTabs 是在放开渲染之前 await 的，串行读会让首屏白等
  const [docs, contexts, outlines] = await Promise.all([
    Promise.all(ids.map((id) => loadDoc(id))),
    Promise.all(ids.map((id) => loadDocContext(id))),
    Promise.all(ids.map((id) => loadDocOutline(id))),
  ])
  const loaded = new Map<ID, Doc>()
  const storedById = new Map<ID, StoredContext>()
  const outlineById = new Map<ID, StoredOutline>()
  ids.forEach((id, index) => {
    const doc = docs[index]
    if (doc) loaded.set(id, doc)
    storedById.set(id, contexts[index])
    outlineById.set(id, outlines[index])
  })

  const tabIds = ids.filter((id) => loaded.has(id))
  if (tabIds.length === 0) return

  const activeId = saved.activeId && loaded.has(saved.activeId) ? saved.activeId : tabIds[0]
  const active = loaded.get(activeId)
  if (!active) return

  const parkedTabs: Record<ID, ParkedTab> = {}
  for (const id of tabIds) {
    const doc = loaded.get(id)
    if (!doc || id === activeId) continue
    parkedTabs[id] = parkedEntryOf(doc, storedById.get(id), outlineById.get(id))
  }

  useApp.setState({
    ...tabRestorePatch(parkedEntryOf(active, storedById.get(activeId), outlineById.get(activeId))),
    tabIds,
    parkedTabs,
    listOpen: saved.listOpen,
  })
  const first = active.paragraphs[0]?.id ?? null
  if (first) {
    const idx = active.paragraphs.findIndex((p) => p.id === first)
    useApp.getState().rebuildAutoContext(idx)
  }
}

/**
 * 把后台标签的状态还原成 store 顶层字段。
 * 切换标签和关闭标签都要做这件事，抽出来避免两处各写一份、以后加字段时只改一处。
 */
function tabRestorePatch(tab: ParkedTab) {
  return {
    doc: tab.doc,
    activeParagraphId: tab.activeParagraphId,
    contextCards: tab.contextCards,
    autoExcluded: tab.autoExcluded,
    // 旧结构 / 外部构造的 ParkedTab 可能没有 outline / history：补默认值，别让切过去后一操作就抛错
    outline: tab.outline ?? emptyOutline(),
    outlineLoading: false,
    outlinePreview: null,
    // 检查结果是「当次大纲 + 当次正文」的结论，跨标签切换一律丢弃，不随 parked 带走
    outlineCheck: null,
    outlineCheckLoading: false,
    outlineCheckDismissed: [],
    locatedRange: null,
    history: tab.history ?? emptyHistory(),
    historyMeta: null,
    run: null,
    sheet: null,
    listOpen: false,
  }
}

/** 切到某个后台标签：当前标签转入后台，目标标签的状态还原到顶层 */
function activateTab(id: ID): void {
  const state = useApp.getState()
  const target = state.parkedTabs[id]
  if (!target) return
  stopStream()
  const parkedTabs = parkActiveTab()
  delete parkedTabs[id]
  useApp.setState({
    ...tabRestorePatch(target),
    parkedTabs,
  })
  // 自动卡片是「按当前段落算出来的」派生数据，切过去时统一重建一次：
  // 既补上刷新恢复后缺失的自动卡，也保证后台期间删/改过的段落不会留下过期自动卡。
  // rebuildAutoContext 会保留所有手动卡，所以不会冲掉用户自己配的上下文。
  refreshActiveWindow()
  persistTabsSnapshot()
}

function refreshActiveWindow() {
  const { doc, activeParagraphId, rebuildAutoContext } = useApp.getState()
  if (!doc || !activeParagraphId) return
  const index = doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
  if (index >= 0) rebuildAutoContext(index)
}

function refreshSmartWindow() {
  if (useApp.getState().settings.smartWindow?.enabled) refreshActiveWindow()
}

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  checkingProxy: false,
  docMetas: [],
  doc: null,
  settings: { ...DEFAULT_SETTINGS },
  activeParagraphId: null,
  contextCards: [],
  autoExcluded: [],
  outline: emptyOutline(),
  outlineLoading: false,
  outlineProgress: null,
  outlinePreview: null,
  outlineCheck: null,
  outlineCheckLoading: false,
  outlineCheckDismissed: [],
  locatedRange: null,
  outlineBarOpen: true,
  history: emptyHistory(),
  historyMeta: null,
  run: null,
  sheet: null,
  toasts: [],
  readOnly: false,
  tabIds: [],
  parkedTabs: {},
  listOpen: false,

  // ---------------- lifecycle ----------------
  hydrate: async () => {
    // loadSettings / loadDocMetas 内部已经各自兜底，不会 reject
    const [settings, docMetas] = await Promise.all([loadSettings(), loadDocMetas()])
    set({ settings, docMetas })
    // 先恢复上次的标签页再放开渲染，避免列表闪一下
    try {
      await restoreTabs()
    } catch {
      // 恢复失败就当没开过标签，不影响正常使用
    }
    const check = get().settings.useProxy === undefined
    const probe = check ? startProxyProbe(() => get().settings.useProxy) : undefined
    set({ ready: true, checkingProxy: check })
    if (probe) {
      const available = await probe
      // 用户可能已经开始编辑设置。只补上自动探测成功的结果，保留手动直连和其它修改。
      const current = get().settings
      if (available && current.useProxy === undefined) {
        set({ checkingProxy: false, settings: { ...current, useProxy: true } })
      } else {
        set({ checkingProxy: false })
      }
    }
  },

  // ---------------- documents ----------------
  createDoc: async (title) => {
    // 新建会替换当前文档，先把上一个文档没落盘的改动写掉，并停掉它的生成请求
    await flushSave()
    stopStream()
    const p = makeParagraph('')
    const doc: Doc = {
      id: newId(),
      title: title?.trim() || '未命名文档',
      paragraphs: [p],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    if (!(await persistNewDoc(doc, '新建文档失败：浏览器存储不可用'))) return
    attachTab(doc)
  },

  openDoc: async (id) => {
    const state = get()
    // 已经打开：直接切过去（也包括当前激活的那一篇）
    if (state.doc?.id === id) {
      // 顺带清掉上次的定位高亮：它由 Editor 里的定时器负责清，
      // 若用户在 1.6 秒内回过列表，Editor 卸载时定时器被取消，值会一直留着，
      // 再打开这篇就会「没人要求地自动滚一下」
      set({ listOpen: false, sheet: null, locatedRange: null })
      persistTabsSnapshot()
      return
    }
    if (state.parkedTabs[id]) {
      activateTab(id)
      return
    }
    // 没打开过：读出来当新标签打开。切走不会丢改动——旧文档仍留在内存里，
    // 它的防抖保存照常会落盘。
    const doc = await loadDoc(id)
    if (!doc) {
      get().toast('文档读取失败', 'error')
      return
    }
    // 上下文配置和大纲跟文档一起读：等标签挂上再异步补，用户在这段时间里的编辑会被覆盖
    const [stored, outline] = await Promise.all([loadDocContext(id), loadDocOutline(id)])
    attachTab(doc, stored, outline)
  },

  switchTab: (id) => {
    const state = get()
    // 守卫要在 abort 之前：点「当前标签」或点一个不存在的标签什么都不会发生，
    // 不该顺手把正在进行的提取杀掉（那还会多弹一句「提取被取消了」）
    if (state.doc?.id === id) return
    if (!state.parkedTabs[id]) return
    abortOutlineRequests()
    activateTab(id)
  },

  closeTab: (id) => {
    const state = get()
    if (!state.tabIds.includes(id)) return
    const isActive = state.doc?.id === id
    // 只有「关掉当前标签」才算离开当前文档：关后台标签、或传进来的 id 不存在时
    // 都不该顺手杀掉正在进行的提取（那还会多弹一句「提取被取消了」）
    if (isActive) abortOutlineRequests()
    const tabIds = state.tabIds.filter((t) => t !== id)
    const parkedTabs = { ...state.parkedTabs }
    delete parkedTabs[id]

    if (!isActive) {
      set({ tabIds, parkedTabs })
      persistTabsSnapshot()
      return
    }

    // 关的是当前标签：先把改动落盘，再挑下一个（左邻优先）
    void flushSave()
    stopStream()
    const index = state.tabIds.indexOf(id)
    const candidates = [...state.tabIds.slice(0, index).reverse(), ...state.tabIds.slice(index + 1)]
    const nextId = candidates.find((t) => parkedTabs[t]) ?? null
    if (nextId) {
      const next = parkedTabs[nextId]
      delete parkedTabs[nextId]
      set({
        ...tabRestorePatch(next),
        tabIds,
        parkedTabs,
      })
      refreshActiveWindow()
      persistTabsSnapshot()
      return
    }
    // 没有别的标签了：回列表
    set({
      doc: null,
      tabIds,
      parkedTabs,
      activeParagraphId: null,
      contextCards: [],
      autoExcluded: [],
      history: emptyHistory(),
      historyMeta: null,
      run: null,
      sheet: null,
      // 关掉最后一个标签也是「离开正文」：定位高亮不能留到下次打开
      locatedRange: null,
      outlineCheck: null,
      outlineCheckDismissed: [],
      listOpen: true,
    })
    persistTabsSnapshot()
  },

  backToList: () => {
    abortOutlineRequests()
    // 回列表后 Editor 会卸载，但 SSE 不会自己停：不中断的话请求会在后台继续读流、
    // 白烧 token，用户还看不到任何进度
    stopStream()
    // locatedRange 由 Editor 的定时器清；Editor 马上要卸载，定时器会被取消，
    // 所以在这里一并清掉，否则下次打开同一篇会莫名其妙自动滚一次
    set({ listOpen: true, sheet: null, run: null, locatedRange: null })
    persistTabsSnapshot()
  },

  renameDoc: (title) => {
    const doc = get().doc
    if (!doc || get().readOnly) return
    const nextTitle = title.trim() || '未命名文档'
    if (doc.title === nextTitle) return
    captureHistory('text', 'title')
    const next = touch({ ...doc, title: nextTitle })
    set({ doc: next })
    scheduleSave(next)
  },

  deleteDoc: async (id) => {
    // 先把待保存的改动摘出来：删除成功就丢掉，失败要放回去接着保存，
    // 否则删除失败后这段防抖窗口内的编辑再也不会落盘。
    const pending = takePendingDoc(id)
    // 墓碑：已经排进写队列的保存任务看到它就不会再写回这个文档
    deletedDocs.add(id)
    let metas: DocMeta[]
    try {
      metas = await enqueueWrite(() => deleteDocData(id))
    } catch {
      deletedDocs.delete(id)
      if (pending) scheduleSave(pending)
      get().toast('删除失败，请重试', 'error')
      return
    }
    set({ docMetas: metas })
    // 文档被删了，它的标签也要关掉（激活的或后台的都适用）
    get().closeTab(id)
  },

  importText: async (raw, title) => {
    const texts = paragraphsFromText(raw)
    if (texts.length === 0) {
      get().toast('没有可导入的内容', 'error')
      return
    }
    // 导入会替换当前文档，先落盘并停掉生成
    await flushSave()
    stopStream()
    const paragraphs = texts.map((t) => makeParagraph(t))
    const doc: Doc = {
      id: newId(),
      title: title?.trim() || docTitleFromText(raw, '导入的文档'),
      paragraphs,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    if (!(await persistNewDoc(doc, '导入失败：浏览器存储不可用'))) return
    attachTab(doc)
    get().toast(`已导入 ${paragraphs.length} 段`, 'success')
  },

  // ---------------- 持久版本 ----------------
  listVersions: (docId) => enqueueWrite(() => loadDocVersions(docId)),

  saveVersion: async (docId, name) => {
    const { doc, activeParagraphId } = get()
    const label = name.trim()
    if (!doc || !canChangeVersions(docId) || !label || label.length > VERSION_NAME_MAX) return null
    const version = makeVersion(doc, activeParagraphId, label, false)
    try {
      await flushSave()
      return await enqueueWrite(async () => {
        if (!canChangeVersions(docId)) return null
        return addDocVersion(docId, version)
      })
    } catch {
      get().toast('版本保存失败，请检查浏览器存储空间', 'error')
      return null
    }
  },

  deleteVersion: async (docId, versionId) => {
    if (!canChangeVersions(docId)) return null
    try {
      return await enqueueWrite(async () => {
        if (!canChangeVersions(docId)) return null
        return deleteDocVersion(docId, versionId)
      })
    } catch {
      get().toast('版本删除失败，请重试', 'error')
      return null
    }
  },

  restoreVersion: async (docId, versionId) => {
    const { doc, activeParagraphId, sheet } = get()
    // 正文采用不可变更新。只比较 id 会覆盖等待读盘期间用户在同一篇里写的新内容。
    const unchanged = () => canChangeVersions(docId) && get().doc === doc && !get().run && get().sheet === sheet
    if (!doc || !unchanged()) return false
    try {
      // 先排空原稿的防抖保存，避免它在恢复完成后覆盖新正文。
      await flushSave()
      return await enqueueWrite(async () => {
        if (!unchanged()) return false
        const versions = await loadDocVersions(docId)
        const target = versions.find((v) => v.id === versionId)
        if (!target || !unchanged() || matchesVersion(doc, target)) return false
        const backup = makeVersion(doc, activeParagraphId, '恢复前的稿件', true)
        await addDocVersion(docId, backup)
        const discardBackup = async () => {
          await deleteDocVersion(docId, backup.id)
          return false
        }
        if (!unchanged()) return discardBackup()
        const restored = touch({ ...doc, title: target.title, paragraphs: target.paragraphs })
        let metas: DocMeta[]
        try {
          metas = await saveDoc(restored)
        } catch (error) {
          await discardBackup()
          throw error
        }
        if (!unchanged()) {
          // 写回原稿失败时，自动版本可能是磁盘上唯一一份原稿，必须保留。
          try {
            await saveDoc(doc)
          } catch {
            get().toast('恢复中断，原稿未能写回，请在历史版本中查看「恢复前的稿件」', 'error')
            return false
          }
          return discardBackup()
        }
        abortOutlineRequests()
        captureHistory('structural', 'structure')
        set({ locatedRange: null, outlineCheck: null, outlineCheckDismissed: [] })
        applySnapshot({ doc: restored, activeParagraphId: target.activeParagraphId }, metas)
        return true
      })
    } catch {
      get().toast('恢复失败，当前稿未替换，请检查浏览器存储空间', 'error')
      return false
    }
  },

  // ---------------- backup ----------------
  exportLibraryBackup: async (opts) => {
    try {
      // 先把防抖计时器里的最新编辑落盘，再进写队列读整库，保证导出快照最新且一致
      await flushSave()
      const entries = await enqueueWrite(() => loadAllDocEntries())
      return buildLibraryBackup({
        docs: entries,
        settings: get().settings,
        includeApiKey: opts?.includeApiKey,
      })
    } catch (error) {
      const reason = error instanceof VersionBackupError ? error.message : '无法读取本地数据'
      get().toast(`导出失败：${reason}`, 'error')
      return null
    }
  },

  importLibraryBackup: async (backup, opts) => {
    // 导入前先排空待保存任务：防止覆盖旧文档后防抖计时器延迟回写把备份盖回去
    try {
      await flushSave()
    } catch {
      // flushSave 内部已经提示过保存异常，继续走后续写队列导入
    }

    let result: {
      entries: ReturnType<typeof resolveBackupImportEntries>['entries']
      renamedCount: number
      nextSettings?: AiSettings
      nextMetas: DocMeta[]
    }
    try {
      result = await enqueueWrite(async () => {
        const existingIds =
          opts.mode === 'merge' ? new Set((await readDocIndex()).map((m) => m.id)) : new Set<ID>()
        const { entries, renamedCount } = resolveBackupImportEntries(backup.docs, existingIds, opts.mode)
        const nextSettings =
          opts.restoreSettings && backup.settings
            ? mergeImportedSettings(get().settings, backup.settings)
            : undefined
        const nextMetas = await importLibraryEntries({
          entries,
          mode: opts.mode,
          settings: nextSettings,
        })
        return { entries, renamedCount, nextSettings, nextMetas }
      })
    } catch {
      get().toast('导入失败：浏览器存储不可用或空间不足', 'error')
      return { ok: false, error: '浏览器存储不可用或空间不足' }
    }

    // 同会话里曾删除过的文档 id 若被备份导回，必须摘掉墓碑，否则后续编辑会被 persistDoc 跳过
    for (const entry of result.entries) {
      deletedDocs.delete(entry.doc.id)
    }

    const prevSettings = get().settings
    if (opts.mode === 'replace') {
      stopStream()
      abortOutlineRequests()
      set({
        docMetas: result.nextMetas,
        doc: null,
        activeParagraphId: null,
        contextCards: [],
        autoExcluded: [],
        outline: emptyOutline(),
        outlineLoading: false,
        outlineProgress: null,
        outlinePreview: null,
        outlineCheck: null,
        outlineCheckLoading: false,
        outlineCheckDismissed: [],
        locatedRange: null,
        history: emptyHistory(),
        historyMeta: null,
        run: null,
        tabIds: [],
        parkedTabs: {},
        listOpen: true,
        readOnly: false,
        ...(result.nextSettings ? { settings: result.nextSettings } : {}),
      })
    } else {
      set({
        docMetas: result.nextMetas,
        ...(result.nextSettings ? { settings: result.nextSettings } : {}),
      })
      if (
        result.nextSettings &&
        (result.nextSettings.autoPrev !== prevSettings.autoPrev ||
          result.nextSettings.autoNext !== prevSettings.autoNext ||
          result.nextSettings.smartWindow !== prevSettings.smartWindow)
      ) {
        const { doc, activeParagraphId } = get()
        if (doc && activeParagraphId) {
          const idx = doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
          if (idx >= 0) get().rebuildAutoContext(idx)
        }
      }
    }

    return {
      ok: true,
      importedDocs: result.entries.length,
      renamedDocs: result.renamedCount,
      restoredSettings: Boolean(result.nextSettings),
    }
  },

  // ---------------- editing ----------------
  replaceMatch: (match, replacement) => {
    const { doc, readOnly } = get()
    if (!doc || readOnly) return false
    const res = replaceSingleMatch(doc.paragraphs, match, replacement)
    if (!res.replaced) return false
    captureHistory('structural', 'find-replace')
    const next = touch({ ...doc, paragraphs: res.paragraphs })
    set({ doc: next })
    refreshSmartWindow()
    scheduleSave(next)
    return true
  },

  replaceAllMatches: (query, replacement, opts) => {
    const { doc, readOnly } = get()
    if (!doc || readOnly) return 0
    const res = replaceAllInParagraphs(doc.paragraphs, query, replacement, opts)
    if (res.count === 0) return 0
    captureHistory('structural', 'find-replace-all')
    const next = touch({ ...doc, paragraphs: res.paragraphs })
    set({ doc: next })
    refreshSmartWindow()
    scheduleSave(next)
    return res.count
  },

  moveParagraphBy: (pid, delta) => {
    const { doc, readOnly } = get()
    if (!doc || readOnly) return false
    const paragraphs = moveParagraph(doc.paragraphs, pid, delta)
    if (paragraphs === doc.paragraphs) return false
    captureHistory('structural', 'move-paragraph')
    const next = touch({ ...doc, paragraphs })
    set({ doc: next, activeParagraphId: pid })
    scheduleSave(next)
    const newIdx = paragraphs.findIndex((p) => p.id === pid)
    if (newIdx >= 0) get().rebuildAutoContext(newIdx)
    return true
  },

  insertParagraphBelow: (pid) => {
    const { doc, readOnly } = get()
    if (!doc || readOnly) return null
    const created = makeParagraph('')
    const res = insertParagraphAfter(doc.paragraphs, pid, created)
    if (!res) return null
    captureHistory('structural', 'insert-paragraph')
    const next = touch({ ...doc, paragraphs: res.paragraphs })
    set({ doc: next, activeParagraphId: created.id })
    scheduleSave(next)
    get().rebuildAutoContext(res.index)
    return created.id
  },

  setParagraphText: (pid, text) => {
    const doc = get().doc
    if (!doc || get().readOnly) return
    const idx = doc.paragraphs.findIndex((p) => p.id === pid)
    if (idx < 0) return
    // 文本没变就别记历史、也别新建 doc 对象（blur/组合结束可能重复同步同一段文字）
    if (doc.paragraphs[idx].text === text) return
    captureHistory('text', `para:${pid}`)
    const paragraphs = doc.paragraphs.slice()
    paragraphs[idx] = { ...paragraphs[idx], text }
    const next = touch({ ...doc, paragraphs })
    set({ doc: next })
    refreshSmartWindow()
    scheduleSave(next)
  },

  setActiveParagraph: (pid) => {
    if (get().activeParagraphId !== pid) resetHistoryMeta()
    const doc = get().doc
    if (!doc || !pid) {
      set({ activeParagraphId: pid })
      return
    }
    const idx = doc.paragraphs.findIndex((p) => p.id === pid)
    set({ activeParagraphId: pid })
    if (idx >= 0) get().rebuildAutoContext(idx)
  },

  removeParagraph: (pid) => {
    const doc = get().doc
    if (!doc || doc.paragraphs.length <= 1 || get().readOnly) return
    const idx = doc.paragraphs.findIndex((p) => p.id === pid)
    if (idx < 0) return
    captureHistory('structural', 'structure')
    const paragraphs = doc.paragraphs.slice()
    paragraphs.splice(idx, 1)
    const next = touch({ ...doc, paragraphs })
    const activeId =
      get().activeParagraphId === pid
        ? (paragraphs[Math.max(0, idx - 1)]?.id ?? paragraphs[0]?.id ?? null)
        : get().activeParagraphId
    set({ doc: next, activeParagraphId: activeId })
    scheduleSave(next)
    pruneContextRefs((id) => id === pid)
    if (activeId) {
      const newIdx = paragraphs.findIndex((p) => p.id === activeId)
      get().rebuildAutoContext(newIdx)
    }
  },

  /**
   * 切段：parts[0] 留在原段落，其余依序插入新段落（回车、多行粘贴共用）。
   * 做成一个原子操作，撤销才能一次退回「切分前的整段」；分两次调用会把后半截文本留在半空。
   */
  splitParagraph: (pid, parts) => {
    const doc = get().doc
    if (!doc || get().readOnly) return null
    if (parts.length === 0) return null
    const idx = doc.paragraphs.findIndex((p) => p.id === pid)
    if (idx < 0) return null
    // 切分后其实什么都没变（只有一段且文字相同）：不记历史、不新建对象，
    // 否则用户第一次按撤销会看到「没反应」。
    if (parts.length === 1 && doc.paragraphs[idx].text === parts[0]) return pid
    captureHistory('structural', 'structure')
    const paragraphs = doc.paragraphs.slice()
    paragraphs[idx] = { ...paragraphs[idx], text: parts[0] }
    const added = parts.slice(1).map((t) => makeParagraph(t))
    paragraphs.splice(idx + 1, 0, ...added)
    const next = touch({ ...doc, paragraphs })
    const focusId = added.length > 0 ? added[added.length - 1].id : paragraphs[idx].id
    const focusIndex = added.length > 0 ? idx + added.length : idx
    set({ doc: next, activeParagraphId: focusId })
    scheduleSave(next)
    get().rebuildAutoContext(focusIndex)
    return focusId
  },

  /**
   * 段首退格：把本段并进上一段。同样是一个原子操作 ——
   * 「改上一段文字 + 删本段」必须是同一步撤销，否则撤一半会丢掉本段全文。
   */
  mergeParagraphUp: (pid, currentText) => {
    const doc = get().doc
    if (!doc || get().readOnly) return false
    const idx = doc.paragraphs.findIndex((p) => p.id === pid)
    // 首段没有上一段可并；首段空段落的删除走 removeParagraph
    if (idx <= 0) return false
    const cur = doc.paragraphs[idx]
    const prev = doc.paragraphs[idx - 1]
    // textarea 是非受控的：DOM 可能比 store 新（输入法上屏 / 移动端没派发 change）。
    // 合并必须用调用方递进来的实时文本，否则这几个字会被直接丢掉且撤销不回来。
    const curText = typeof currentText === 'string' ? currentText : cur.text
    // 历史快照要先带上实时文本：撤销合并时应该回到「两段、含刚打的字」，
    // 而不是回到 store 里那份还没同步的旧文本（那样这几个字就永久丢了）。
    const snapshotDoc =
      curText === cur.text
        ? doc
        : { ...doc, paragraphs: doc.paragraphs.map((p) => (p.id === cur.id ? { ...p, text: curText } : p)) }
    captureHistory('structural', 'structure', snapshotDoc)
    const paragraphs = doc.paragraphs.slice()
    paragraphs[idx - 1] = { ...prev, text: prev.text + curText }
    paragraphs.splice(idx, 1)
    const next = touch({ ...doc, paragraphs })
    set({ doc: next, activeParagraphId: prev.id })
    scheduleSave(next)
    pruneContextRefs((id) => id === cur.id)
    get().rebuildAutoContext(idx - 1)
    return true
  },

  undo: () => {
    const { doc, activeParagraphId, history, readOnly } = get()
    if (!doc || readOnly) return
    const step = undoStep(history, snapshotOf(doc, activeParagraphId))
    if (!step) return
    stopStreamingRunForHistory()
    applySnapshot(step.applied)
    // 撤销之后必须断开合并窗口：否则紧接着打字会被并进「撤销前」的那一步里
    set({ history: step.history, historyMeta: null })
  },

  redo: () => {
    const { doc, activeParagraphId, history, readOnly } = get()
    if (!doc || readOnly) return
    const step = redoStep(history, snapshotOf(doc, activeParagraphId))
    if (!step) return
    stopStreamingRunForHistory()
    applySnapshot(step.applied)
    set({ history: step.history, historyMeta: null })
  },

  // ---------------- context ----------------
  rebuildAutoContext: (targetIndex) => {
    const doc = get().doc
    if (!doc) return
    const kept = get().contextCards.filter((c) => c.source === 'user')
    const excluded = new Set(get().autoExcluded)
    // 手动卡片已经表达了用户的选择，切到相邻段落后不能用自动卡重复发送或绕过停用。
    for (const card of kept) {
      for (const id of card.paragraphIds ?? []) excluded.add(id)
    }
    // 自动上下文窗口是可配置的（设置 → 上下文窗口）；脏值/老数据回退到内置默认
    const settings = get().settings
    // 上界也要夹：updateSettings 不负责清洗，别的入口（导入设置等）写进越界值时
    // 不能把过量段落塞进预算
    const prevCount = Number.isInteger(settings.autoPrev)
      ? Math.min(AUTO_PREV_MAX, Math.max(AUTO_PREV_MIN, settings.autoPrev))
      : AUTO_PREV_DEFAULT
    const nextCount = Number.isInteger(settings.autoNext)
      ? Math.min(AUTO_NEXT_MAX, Math.max(AUTO_NEXT_MIN, settings.autoNext))
      : AUTO_NEXT_DEFAULT
    const auto: ContextCard[] = []
    const push = (i: number, role: string, excerptChars?: number) => {
      const p = doc.paragraphs[i]
      if (!p || !(p.text ?? '').trim()) return
      if (excluded.has(p.id)) return
      auto.push({
        id: `auto-${p.id}`,
        kind: 'paragraphs',
        label: `${role} · 第 ${i + 1} 段`,
        paragraphIds: [p.id],
        ...(excerptChars ? { excerptChars } : {}),
        source: 'auto',
        enabled: true,
      })
    }
    const smart = normalizeSmartWindow(settings.smartWindow)
    if (smart.enabled && doc.paragraphs[targetIndex]) {
      for (const { index, excerptChars } of smartNeighbors(doc.paragraphs, targetIndex, get().outline, excluded, smart)) {
        push(index, index < targetIndex ? '前文' : '后文', excerptChars)
      }
    } else {
      for (let i = Math.max(0, targetIndex - prevCount); i < targetIndex; i++) push(i, '前文')
      for (let i = targetIndex + 1; i <= Math.min(doc.paragraphs.length - 1, targetIndex + nextCount); i++)
        push(i, '后文')
    }
    set({ contextCards: [...auto, ...kept] })
  },

  addParagraphsToContext: (ids) => {
    const doc = get().doc
    if (!doc) return
    const cards = get().contextCards.slice()
    let added = 0
    for (const pid of ids) {
      if (cards.some((c) => c.kind === 'paragraphs' && c.paragraphIds?.includes(pid))) continue
      const idx = doc.paragraphs.findIndex((p) => p.id === pid)
      if (idx < 0) continue
      cards.push({
        id: newId(),
        kind: 'paragraphs',
        label: `第 ${idx + 1} 段`,
        paragraphIds: [pid],
        source: 'user',
        enabled: true,
      })
      added += 1
    }
    // 全是重复 / 找不到段落时别谎报成功
    if (added === 0) {
      get().toast('这些段落已经在上下文里了', 'info')
      return
    }
    set({ contextCards: cards })
    persistUserContext()
    get().toast('已加入上下文', 'success')
  },

  addNoteToContext: (text, label, category) => {
    // 入口就按卡片上限截断：读回时 normalizeStoredContext 也会截断，
    // 写入口不截会让「超长内容刷新后变短」看起来像丢数据；截断了要说一声
    const raw = text.trim()
    const t = raw.slice(0, CARD_TEXT_MAX)
    if (!t) return
    if (raw.length > CARD_TEXT_MAX) get().toast(`备注太长，已截断到 ${CARD_TEXT_MAX} 字`, 'info')
    set({
      contextCards: [
        ...get().contextCards,
        {
          id: newId(),
          kind: 'note',
          category: noteCategory(category),
          label: label?.trim().slice(0, CARD_LABEL_MAX) || t.slice(0, 12),
          text: t,
          source: 'user',
          enabled: true,
        },
      ],
    })
    persistUserContext()
  },

  markOutlineNodeSynced: (id) => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const next = markNodeSynced(outline.nodes, id)
    if (next === outline.nodes) return
    // 不碰 adopted：能点「已同步」说明已是采纳态；带上它会让「点已同步」顺手把草稿变成采纳
    set({ outline: { ...outline, nodes: next } })
    persistOutline()
    get().toast('已标记为同步', 'success')
  },

  checkOutlineDeviation: async () => {
    const { doc, outline, settings, run, readOnly } = get()
    if (!doc) return false
    if (readOnly) {
      get().toast('只读模式下不能做检查', 'error')
      return false
    }
    if (!outline.nodes.length) {
      get().toast('还没有大纲，先提取一份再检查', 'error')
      return false
    }
    if (!outline.adopted) {
      get().toast('先采纳这份大纲再检查', 'error')
      return false
    }
    // 正在流式生成时不允许并发：两个请求都容易超时，而且检查读到的是生成中的半成品正文
    if (run?.status === 'streaming') {
      get().toast('等当前生成结束再检查', 'error')
      return false
    }
    // 并发守卫：一次检查最长 60s，连点会打出多个请求且后到的覆盖先到的。
    // 提取在途时同样不允许检查：否则检查基于旧大纲发起，提取落地后结论与面板对不上
    if (get().outlineCheckLoading || get().outlineLoading) return false

    const startedDocId = doc.id
    // 指纹在请求前就固定下来：之后用户改大纲/正文，结果会被标成过期而不是悄悄失准
    const docSig = sourceSignature(doc.paragraphs)
    const outlineSig = outlineSignature(outline.nodes)
    set({ outlineCheckLoading: true })
    const controller = trackOutlineRequest()
    let result: Awaited<ReturnType<typeof runOutlineCheck>>
    try {
      result = await runOutlineCheck({
        settings,
        nodes: outline.nodes,
        paragraphs: doc.paragraphs,
        signal: controller.signal,
      })
    } finally {
      set({ outlineCheckLoading: false })
      untrackOutlineRequest(controller)
    }
    // await 期间切了文档：结果属于上一篇，整体丢弃（不 toast、不写入）
    if (get().doc?.id !== startedDocId) return false
    // 失败时保留上一次结果：用户可能正看着上一轮的结论，清空反而丢掉信息
    if (!result.ok) {
      get().toast(result.error?.message ?? '检查失败', 'error')
      return false
    }
    set({
      outlineCheck: {
        summary: result.summary ?? '',
        issues: result.issues ?? [],
        covered: result.covered,
        docSig,
        outlineSig,
        at: Date.now(),
      },
      // 新一轮结果 → 上一轮的「忽略」作废
      outlineCheckDismissed: [],
    })
    if (result.truncated && result.covered) {
      get().toast(`正文较长，只检查了前 ${result.covered.used}/${result.covered.total} 段`, 'info')
    } else if (!(result.issues ?? []).length) {
      get().toast('没有发现明显偏离', 'success')
    } else {
      get().toast(`发现 ${result.issues?.length ?? 0} 处可能偏离`, 'info')
    }
    return true
  },

  dismissOutlineIssue: (id) => {
    const { outlineCheckDismissed, outlineCheck } = get()
    if (!outlineCheck) return
    if (!outlineCheck.issues.some((i) => i.id === id)) return
    if (outlineCheckDismissed.includes(id)) return
    set({ outlineCheckDismissed: [...outlineCheckDismissed, id] })
  },

  dismissAllOutlineIssues: () => {
    const { outlineCheck } = get()
    if (!outlineCheck?.issues.length) return
    set({ outlineCheckDismissed: outlineCheck.issues.map((i) => i.id) })
  },

  applyOutlineIssueToNote: (id) => {
    const { outlineCheck, outline, readOnly } = get()
    if (readOnly) return false
    const issue = outlineCheck?.issues.find((i) => i.id === id)
    if (!issue) return false
    // 整体性问题没有对应节点，没有可写的地方
    if (!issue.nodeId) {
      get().toast('这条是整体问题，没有对应条目可写', 'info')
      return false
    }
    const node = outline.nodes.find((n) => n.id === issue.nodeId)
    if (!node) {
      get().toast('这条对应的条目已经不存在了', 'error')
      return false
    }
    // 追加而不是覆盖：用户可能自己写过要点
    const line = `（检查建议）${issue.detail}`
    const merged = node.note ? `${node.note}\n${line}` : line
    const clipped = Array.from(merged).slice(0, OUTLINE_NOTE_MAX).join('')
    // 幂等要同时覆盖两种形态：
    // 1) 完整的一行已经在 note 里（普通重复点击）；
    // 2) note 已经顶到上限、上次追加被截成半行 —— 这时按整行匹配不中，但再追加一次
    //    得到的仍是同一段截断结果（clipped === note），同样要拦住，否则真正的要点会被挤光
    const alreadyWritten = Boolean(node.note && node.note.split('\n').includes(line)) || clipped === node.note
    if (alreadyWritten) {
      get().toast('这条建议已经写进要点了', 'info')
      return false
    }
    if (clipped.length < merged.length) get().toast(`要点已截断到 ${OUTLINE_NOTE_MAX} 字`, 'info')
    get().updateOutlineNode(node.id, { note: clipped })
    get().toast('已写进要点', 'success')
    return true
  },

  locateOutlineNode: (id) => {
    const { outline, doc } = get()
    const node = outline.nodes.find((n) => n.id === id)
    if (!doc || !node) return false
    // 只读模式也允许定位：这是纯查看，不写任何东西
    const range = paragraphRangeOf(node, doc.paragraphs)
    if (!range) return false
    // 收起面板再定位：手机上大纲面板占满屏，不收起根本看不到正文
    const { from, to, count } = range
    const locatedRange = count < to - from + 1 ? { from, to, ids: new Set(node.paragraphIds) } : { from, to }
    set({ locatedRange, sheet: null })
    return true
  },

  clearLocatedRange: () => {
    if (!get().locatedRange) return
    set({ locatedRange: null })
  },

  toggleOutlineBar: () => {
    set({ outlineBarOpen: !get().outlineBarOpen })
  },

  isOutlineCheckStale: () => {
    const { doc, outline, outlineCheck } = get()
    if (!outlineCheck || !doc) return false
    if (outlineCheck.docSig !== sourceSignature(doc.paragraphs)) return true
    return outlineCheck.outlineSig !== outlineSignature(outline.nodes)
  },

  addOutlineToContext: () => {
    const { contextCards, readOnly } = get()
    if (readOnly) return false
    // 只允许一张：重复点不该堆出多张一样的大纲卡
    if (contextCards.some((c) => c.kind === 'outline')) return false
    set({
      contextCards: [
        ...contextCards,
        { id: newId(), kind: 'outline', label: defaultLabelOf('outline'), source: 'user', enabled: true },
      ],
    })
    persistUserContext()
    return true
  },

  updateContextCard: (id, patch) => {
    const card = get().contextCards.find((c) => c.id === id)
    // 自动卡片的内容由文档和当前段落决定，不开放编辑
    if (!card || card.source !== 'user') return
    let label = card.label
    if (typeof patch.label === 'string') {
      label = patch.label.trim().slice(0, CARD_LABEL_MAX) || defaultLabelOf(card.kind)
    }
    let text = card.text
    if (card.kind === 'note' && typeof patch.text === 'string') {
      const trimmed = patch.text.trim().slice(0, CARD_TEXT_MAX)
      if (!trimmed) {
        get().toast('备注内容不能为空', 'error')
        return
      }
      text = trimmed
    }
    const category = card.kind === 'note' ? noteCategory(patch.category ?? card.category) : undefined
    if (label === card.label && text === card.text && category === card.category) return
    set({ contextCards: get().contextCards.map((c) => (c.id === id ? { ...c, label, text, category } : c)) })
    persistUserContext()
  },

  moveContextCard: (id, dir) => {
    const cards = get().contextCards
    const next = moveUserCard(cards, id, dir)
    // 已经在边界 / 找不到卡片：不动也不写盘
    if (next === cards) return
    set({ contextCards: next })
    persistUserContext()
  },

  removeContextCard: (id) => {
    const card = get().contextCards.find((c) => c.id === id)
    const cards = get().contextCards.filter((c) => c.id !== id)
    if (card?.paragraphIds && excludeOnRemove(card, get().settings.smartWindow?.enabled)) {
      // 智能窗口会即时补选相邻段落，移除手动卡时也要排除原段，避免把刚移除的内容重新发出。
      const merged = new Set([...get().autoExcluded, ...card.paragraphIds])
      set({ contextCards: cards, autoExcluded: [...merged] })
      refreshSmartWindow()
      persistUserContext()
      return
    }
    set({ contextCards: cards })
    persistUserContext()
  },

  toggleContextCard: (id) => {
    const card = get().contextCards.find((c) => c.id === id)
    if (!card) return
    // 自动卡停用等价于「不要它」——直接移除并记入 excluded；手动卡才保留禁用态
    if (card.source === 'auto') {
      get().removeContextCard(id)
      return
    }
    set({
      contextCards: get().contextCards.map((c) => (c.id === id ? { ...c, enabled: c.enabled === false } : c)),
    })
    persistUserContext()
  },

  resetAutoExcluded: () => {
    const { doc, activeParagraphId } = get()
    set({ autoExcluded: [] })
    if (doc && activeParagraphId) {
      const idx = doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
      if (idx >= 0) get().rebuildAutoContext(idx)
    }
    persistUserContext()
    get().toast('已恢复自动上下文', 'success')
  },

  // ---------------- outline ----------------
  extractDocOutline: async (scope = 'document') => {
    const { doc, settings, run, readOnly, outline, activeParagraphId } = get()
    if (!doc || readOnly) return false
    // 正在流式生成时不允许并发提取：一次请求还没结束就去打第二次，容易两个都超时
    if (run?.status === 'streaming') {
      get().toast('等当前生成结束再提取大纲', 'error')
      return false
    }
    // 并发守卫：一批提取最长 60s，快速连点会打出多个请求且后到的覆盖先到的。
    // 检查在途时也不允许提取：检查结果基于旧大纲，新大纲落地后结论就对不上了
    if (get().outlineLoading || get().outlineCheckLoading) return false
    const chapter = scope === 'chapter' ? outlineChapterScope(outline.nodes, doc.paragraphs, activeParagraphId) : null
    if (scope === 'chapter' && !chapter) {
      get().toast('当前段落没有可单独提取的章节。', 'info')
      return false
    }
    const startedDocId = doc.id
    const controller = trackOutlineRequest()
    extractionRequest = controller
    set({ outlineLoading: true, outlineProgress: null, outlinePreview: null })
    let result: Awaited<ReturnType<typeof extractOutline>>
    try {
      result = await extractOutline({
        settings,
        paragraphs: chapter?.paragraphs ?? doc.paragraphs,
        retainedNodes: chapter ? outline.nodes.length - (chapter.end - chapter.start) : 0,
        signal: controller.signal,
        onProgress: (progress) => {
          if (extractionRequest === controller) set({ outlineProgress: progress })
        },
      })
    } finally {
      if (extractionRequest === controller) {
        extractionRequest = null
        set({ outlineLoading: false, outlineProgress: null })
      }
      untrackOutlineRequest(controller)
    }
    const switchedAway = get().doc?.id !== startedDocId
    if (switchedAway || controller.signal.aborted || get().readOnly) return false
    if (!result.ok || !result.nodes) {
      get().toast(result.error?.message ?? '提取失败', 'error')
      return false
    }
    if (get().doc?.paragraphs !== doc.paragraphs || get().outline !== outline) {
      get().toast('提取期间正文或大纲有改动，请重新提取。', 'info')
      return false
    }
    let nodes = result.nodes
    const clippedParagraphIds = [...(result.clippedParagraphIds ?? [])]
    if (chapter) {
      nodes = [...outline.nodes.slice(0, chapter.start), ...nodes, ...outline.nodes.slice(chapter.end)]
      const chapterIds = new Set(chapter.paragraphs.map((p) => p.id))
      clippedParagraphIds.push(...(outline.clippedParagraphIds ?? []).filter((id) => !chapterIds.has(id)))
    }
    if (nodes.length > OUTLINE_MAX_NODES) {
      get().toast(`合并后超过 ${OUTLINE_MAX_NODES} 个条目。`, 'error')
      return false
    }
    const next: StoredOutline = {
      version: 1,
      nodes,
      sourceSig: chapter ? outline.sourceSig : sourceSignature(doc.paragraphs),
      extractedAt: chapter ? outline.extractedAt : Date.now(),
      adopted: Boolean(chapter && outline.adopted),
      clippedParagraphIds,
      previous: outline.nodes.length ? outlineSnapshot(outline) : outline.previous,
    }
    set({ outlinePreview: { base: outline, paragraphs: doc.paragraphs, next, chapterTitle: chapter?.title } })
    // 首次提取直接生成未采纳的草稿。已有大纲时，等用户确认预览后再替换。
    if (outline.nodes.length > 0) return true
    return get().applyOutlinePreview()
  },

  cancelOutlineExtraction: () => {
    extractionRequest?.abort()
    extractionRequest = null
    set({ outlineLoading: false, outlineProgress: null })
  },

  applyOutlinePreview: () => {
    const { outlinePreview: preview, doc, outline, readOnly } = get()
    if (!preview || readOnly) return false
    if (doc?.paragraphs !== preview.paragraphs || outline !== preview.base) {
      set({ outlinePreview: null })
      get().toast('预览生成后正文或大纲有改动，请重新提取。', 'info')
      return false
    }
    set({ outline: preview.next, outlinePreview: null, outlineCheck: null, outlineCheckDismissed: [] })
    persistOutline()
    get().toast(`已更新大纲，共 ${preview.next.nodes.length} 个条目`, 'success')
    return true
  },

  discardOutlinePreview: () => set({ outlinePreview: null }),

  updateOutlineNode: (id, patch) => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const next = updateNode(outline.nodes, id, patch, Date.now())
    if (next === outline.nodes) return
    // 编辑即采纳：用户投入了精力，草稿态到此结束
    set({ outline: { ...outline, nodes: next, adopted: true } })
    persistOutline()
  },

  addOutlineNode: (afterIndex) => {
    const { outline, readOnly } = get()
    if (readOnly) return null
    const next = insertNode(outline.nodes, {}, afterIndex)
    const added = next.find((n) => !outline.nodes.some((old) => old.id === n.id))
    if (!added) return null
    set({ outline: { ...outline, nodes: next, adopted: true } })
    persistOutline()
    return added.id
  },

  removeOutlineNode: (id) => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const next = removeNode(outline.nodes, id)
    if (next.length === outline.nodes.length) return
    // 只删节点，绝不连带删正文：正文保留，由用户决定怎么处理
    set({ outline: { ...outline, nodes: next } })
    persistOutline()
    get().toast('已删除条目（正文未改动）', 'success')
  },

  changeOutlineLevel: (id, delta) => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const next = changeLevel(outline.nodes, id, delta, Date.now())
    // 到边界不动：不写盘、也不报错（按钮本来就该禁用，这里只是兜底）
    if (next === outline.nodes) return
    set({ outline: { ...outline, nodes: next, adopted: true } })
    persistOutline()
  },

  moveOutlineNode: (id, toIndex) => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const next = moveNode(outline.nodes, id, toIndex)
    if (next === outline.nodes) return
    set({ outline: { ...outline, nodes: next, adopted: true } })
    persistOutline()
  },

  dragOutlineNode: (id, dropTo) => {
    const { outline } = get()
    // 只读守卫由 moveOutlineNode 统一负责（这里直接复用它落定）
    // 吸附在 lib 里做：落点若落在别的兄弟的子树中间，直接用它会被 normalizeLevels
    // 静默改写成「成了那个兄弟的子节点」——用户以为在排序，实际改了父子关系
    const target = siblingDropTarget(outline.nodes, id, dropTo)
    if (target === null) return
    // 落定后的写入与 moveOutlineNode 完全一致，直接复用，免得以后加撤销/toast 只改一处
    get().moveOutlineNode(id, target)
  },

  adoptOutline: () => {
    const { outline, readOnly } = get()
    if (readOnly) return
    if (outline.adopted || !outline.nodes.length) return
    set({ outline: { ...outline, adopted: true } })
    persistOutline()
    get().toast('已采纳大纲，正文偏离时会标记', 'success')
  },

  restoreOutlinePrevious: () => {
    const { outline, readOnly } = get()
    if (readOnly) return
    if (!outline.previous) {
      get().toast('没有可恢复的上一版', 'info')
      return
    }
    const prev = outline.previous
    set({
      // 换回旧版大纲：检查结论的节点对应关系已失效
      outlineCheck: null,
      outlineCheckDismissed: [],
      outline: {
        version: 1,
        nodes: prev.nodes,
        sourceSig: prev.sourceSig,
        extractedAt: prev.extractedAt,
        adopted: prev.adopted,
        clippedParagraphIds: prev.clippedParagraphIds,
        // 单层回溯：恢复后不再保留更早的一版
        previous: undefined,
      },
    })
    persistOutline()
    get().toast('已恢复上一版大纲', 'success')
  },

  clearOutline: () => {
    const { outline, readOnly } = get()
    if (readOnly) return
    const previous = outline.nodes.length
      ? outlineSnapshot(outline)
      : outline.previous
    set({ outline: { ...emptyOutline(), previous }, outlineCheck: null, outlineCheckDismissed: [] })
    persistOutline()
    get().toast('已清空大纲（正文未改动）', 'success')
  },

  isOutlineOutdated: () => {
    const { doc, outline } = get()
    if (!doc) return false
    return isOutlineStale(outline, doc.paragraphs)
  },

  // ---------------- settings ----------------
  updateSettings: (patch) => {
    const next = { ...get().settings, ...patch }
    if (patch.smartWindow) next.smartWindow = normalizeSmartWindow(patch.smartWindow)
    set({ settings: next })
    // 自动上下文窗口是「当前请求」的一部分：改完立刻按新窗口重建当前段落的自动卡，
    // 否则用户关掉设置面板看不到任何变化，会以为没生效。
    if (patch.autoPrev !== undefined || patch.autoNext !== undefined || patch.smartWindow !== undefined) {
      const { doc, activeParagraphId } = get()
      if (doc && activeParagraphId) {
        const idx = doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
        if (idx >= 0) get().rebuildAutoContext(idx)
      }
    }
    // 设置面板每敲一个字就写一次，走同一个写队列保证顺序，失败时也必须接住
    void enqueueWrite(() => saveSettings(next)).catch(() =>
      warnStorageOnce('设置保存失败，修改可能不会被记住'),
    )
  },

  // ---------------- actions ----------------
  saveAction: (action) => {
    const list = get().settings.actions
    const exists = list.some((a) => a.id === action.id)
    const merged = exists ? list.map((a) => (a.id === action.id ? action : a)) : [...list, action]
    // 和 loadSettings 走同一套清洗：否则内存里是原文、刷新后是截断版，行为前后不一致
    get().updateSettings({ actions: normalizeActions(merged) })
  },

  deleteAction: (id) => {
    const list = get().settings.actions
    // 动作不存在就别谎报成功，也别把「至少保留一个」的提示打到无关 id 上
    if (!list.some((a) => a.id === id)) return
    if (list.length <= 1) {
      // 全删光的话动作面板和 dock 就空了，留最后一个更安全
      get().toast('至少要保留一个动作', 'error')
      return
    }
    get().updateSettings({ actions: list.filter((a) => a.id !== id) })
    get().toast('已删除动作', 'success')
  },

  resetActions: () => {
    get().updateSettings({ actions: normalizeActions(undefined) })
    get().toast('已恢复默认动作', 'success')
  },

  moveAction: (id, toIndex) => {
    const list = get().settings.actions
    const next = moveActionOrder(list, id, toIndex)
    // 没变化（找不到 / 位置相同）就别写盘，避免白写一次 IndexedDB
    if (next === list) return
    get().updateSettings({ actions: next })
  },

  moveActionBy: (id, dir) => {
    const list = get().settings.actions
    const next = moveActionStep(list, id, dir)
    if (next === list) return
    get().updateSettings({ actions: next })
  },

  resetActionOrder: () => {
    const list = get().settings.actions
    const next = defaultActionOrder(list)
    if (isDefaultActionOrder(list)) {
      get().toast('已经是默认排序', 'info')
      return
    }
    get().updateSettings({ actions: next })
    get().toast('已恢复默认排序（只调整顺序，提示词和动作都没变）', 'success')
  },

  newAction: () => createAction(),

  // ---------------- ai run ----------------
  startRun: async (actionId, opts) => {
    const { doc, settings, activeParagraphId, contextCards } = get()
    if (!doc || !activeParagraphId) {
      get().toast('先点一个段落', 'error')
      return
    }
    const targetIndex = doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
    const target = doc.paragraphs[targetIndex]
    if (!target) return
    const meta = actionMeta(actionId, settings.actions)
    // 哪些动作允许目标段落为空，交给 action 元数据决定，别在这里硬编码动作 id
    if (!meta.allowEmptyTarget && !target.text.trim()) {
      get().toast('这一段是空的', 'error')
      return
    }

    const promptInput = {
      actionId,
      instruction: opts?.instruction,
      target,
      targetIndex,
      paragraphs: doc.paragraphs,
      contextCards: contextCards.filter((c) => c.enabled !== false),
      // 大纲卡片只存引用，注入时实时读这里 —— 用户改完大纲，下一次请求立刻生效
      outlineNodes: get().outline.nodes,
      settings,
    }

    const plan = buildPromptPlan(promptInput)

    // 按「这次实际走哪条接口」检查配置，而不是笼统地要求全部填齐：
    // 只配了 FIM 端点的用户点续写不该被空 baseURL 拦住；反过来，FIM 因没前文回退到对话时
    // 也不能只报一句「还没有填写接口地址」——用和目标路径一致的引导。
    const configIssue = plan.kind === 'fim' ? fimConfigError(settings) : chatConfigError(settings)
    if (configIssue) {
      get().toast(configIssue.message, 'error')
      set({ sheet: 'settings' })
      return
    }

    const run: AiRun = {
      id: newId(),
      actionId,
      actionLabel: meta.label,
      targetParagraphId: target.id,
      // FIM 生成的是「夹在前后文中间」的文字，只能插到目标段落后面；替换整段会丢原文
      mode: plan.kind === 'fim' ? 'append' : (opts?.mode ?? meta.defaultMode),
      status: 'streaming',
      text: '',
      promptTokens: plan.promptTokens,
      promptPreview: plan.promptPreview,
      trimmed: plan.trimmed,
      startedAt: Date.now(),
      instruction: opts?.instruction,
      fim: plan.kind === 'fim',
    }
    set({ run, sheet: null })

    stopStream()
    abortController = new AbortController()
    // 两条路径的流式回调完全一致（结果卡、停止、重试都复用），只换发送方式
    const callbacks = {
      signal: abortController.signal,
      onDelta: (delta: string) => {
        const cur = get().run
        if (!cur || cur.id !== run.id) return
        set({ run: { ...cur, text: cur.text + delta } })
      },
      onDone: (full: string) => {
        const cur = get().run
        if (!cur || cur.id !== run.id) return
        set({ run: { ...cur, status: 'done', text: full } })
      },
      onError: (error: AiErrorInfo) => {
        const cur = get().run
        if (!cur || cur.id !== run.id) return
        if (error.kind === 'aborted') {
          set({ run: null })
          return
        }
        set({ run: { ...cur, status: 'error', error } })
      },
    }
    if (plan.kind === 'fim') {
      await streamFim({ settings, prompt: plan.prompt, suffix: plan.suffix, ...callbacks })
    } else {
      await streamChat({ settings, messages: plan.messages, ...callbacks })
    }
  },

  cancelRun: () => {
    stopStream()
    set({ run: null })
  },

  acceptRun: () => {
    const { run, doc, readOnly } = get()
    if (readOnly) {
      get().toast('只读模式下不能应用结果，先退出只读', 'error')
      return
    }
    if (!run || !doc || run.status !== 'done') return
    const text = run.text.trim()
    if (!text) {
      get().toast('结果是空的', 'error')
      return
    }
    const idx = doc.paragraphs.findIndex((p) => p.id === run.targetParagraphId)
    if (idx < 0) {
      // 生成期间段落被删了 / 被撤销掉了：结果无处可放，说清楚而不是静默消失
      set({ run: null })
      get().toast('目标段落已被删除或合并，这次结果没有应用', 'error')
      return
    }
    // 接受 AI 结果也是一次编辑：替换整段 / 插入新段都要能一步撤销
    captureHistory('structural', 'structure')
    const paragraphs = doc.paragraphs.slice()
    if (run.mode === 'replace') {
      paragraphs[idx] = { ...paragraphs[idx], text }
    } else {
      const parts = paragraphsFromText(text)
      const added = (parts.length ? parts : [text]).map((t) => makeParagraph(t))
      paragraphs.splice(idx + 1, 0, ...added)
    }
    const next = touch({ ...doc, paragraphs })
    set({ doc: next, run: null })
    scheduleSave(next)
    // 「插入新段」会把目标段落之后的段落整体后移，自动上下文按旧索引算出来的内容会错位
    const targetIdx = paragraphs.findIndex((p) => p.id === run.targetParagraphId)
    if (targetIdx >= 0) get().rebuildAutoContext(targetIdx)
    get().toast(run.mode === 'replace' ? '已替换本段' : '已插入新段落', 'success')
  },

  discardRun: () => {
    stopStream()
    set({ run: null })
  },

  setRunMode: (mode) => {
    const run = get().run
    if (!run) return
    // FIM 只会生成补全文字，不能覆盖目标段落原文（结果卡也隐藏了这个按钮）
    if (run.fim === true && mode === 'replace') return
    set({ run: { ...run, mode } })
  },

  // ---------------- ui ----------------
  setReadOnly: (v) => {
    if (get().readOnly === v) return
    if (v) {
      // 进入只读：正在生成的请求没有意义了，直接停掉
      stopStream()
      get().cancelOutlineExtraction()
      set({ readOnly: true, run: null, sheet: null, outlinePreview: null })
      get().toast('已进入只读模式', 'info')
    } else {
      set({ readOnly: false })
      get().toast('已退出只读，可以编辑了', 'success')
    }
  },
  toggleReadOnly: () => get().setReadOnly(!get().readOnly),

  openSheet: (kind) => set({ sheet: kind }),
  closeSheet: () => {
    if (get().sheet === 'outline' && get().outlineLoading) get().cancelOutlineExtraction()
    set({ sheet: null })
  },
  toast: (text, kind = 'info') => {
    const t: Toast = { id: newId(), text, kind }
    set({ toasts: [...get().toasts, t] })
    setTimeout(() => get().dismissToast(t.id), 2600)
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}))

/** 供组件使用的派生选择器 */
export const selectActiveParagraph = (s: AppState): Paragraph | null => {
  if (!s.doc || !s.activeParagraphId) return null
  return s.doc.paragraphs.find((p) => p.id === s.activeParagraphId) ?? null
}

