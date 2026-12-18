// ============================================================
// 全局类型契约。所有模块（lib / components / store）都依赖这里。
// 改动此文件必须同步通知所有协作者。
// ============================================================

export type ID = string

/** 一个段落。文档就是段落的线性列表。 */
export interface Paragraph {
  id: ID
  text: string
}

/** 完整文档（编辑时驻留内存）。 */
export interface Doc {
  id: ID
  title: string
  paragraphs: Paragraph[]
  createdAt: number
  updatedAt: number
}

/**
 * 大纲节点：正文的结构契约里的一条。
 *
 * 扁平数组 + level 表达层级（不用嵌套 children）：
 * - 删除 / 升降级 / 同级排序都是数组重排，逻辑简单且不会出现「父节点变空」这类树特有问题；
 * - 渲染时按 level 算缩进即可。
 *
 * paragraphIds 存段落 id 而不是序号：前面删一段，映射不会整体错位（与上下文卡片同一约定）。
 */
export interface OutlineNode {
  id: ID
  title: string
  /** 层级：1 起，上限 3（章 / 节 / 条） */
  level: number
  /** 该节点覆盖的正文段落（有序）。提取时由模型一并返回；手工新增的节点为空 */
  paragraphIds: ID[]
  /** 要点 / 要求：这一节要写什么。UI 默认折叠 */
  note?: string
  /** 节点最后一次被编辑的时间；用于派生「待同步」状态，不落盘状态本身 */
  editedAt?: number
}

/**
 * 按文档持久化的大纲。
 * 注意：草稿 / 待同步 / 未写 / 游离这些状态一律**派生计算**，不存字段——
 * 存下来会出现「撤销大纲编辑后标记残留」「正文删了标记还在」这类一致性问题。
 */
export interface StoredOutline {
  version: 1
  /** 扁平顺序即大纲顺序 */
  nodes: OutlineNode[]
  /** 提取时的正文指纹，用于判断大纲是否过期 */
  sourceSig: string
  /** 提取时间 */
  extractedAt: number
  /** 是否已被用户编辑 / 采纳：草稿态不标正文 */
  adopted: boolean
  /** 提取时只发送了开头的段落，用于解释覆盖情况。 */
  clippedParagraphIds?: ID[]
  /** 「恢复上一版」用的单层快照 */
  previous?: Omit<StoredOutline, 'version' | 'previous'>
}

/**
 * 后台标签的完整状态。
 * 激活标签的内容仍然放在 store 顶层的 doc / activeParagraphId / contextCards / autoExcluded 上，
 * 这里只存「没被激活的那些」，切换标签时两边交换，编辑逻辑不用感知标签的存在。
 */
export interface ParkedTab {
  doc: Doc
  activeParagraphId: ID | null
  contextCards: ContextCard[]
  autoExcluded: ID[]
  /** 这篇文档自己的大纲：切到后台再切回来不用重新读盘 */
  outline: StoredOutline
  /** 这篇文档自己的撤销/重做历史：切到后台再切回来还能接着撤销 */
  history: EditHistory
}

/**
 * 撤销/重做的一条历史快照。
 * 只记文档本身（标题 + 段落）和当时的光标，不记上下文卡片、打开的面板等 UI 状态：
 * 撤销的语义是「把稿子退回去」，不是「把界面也退回去」。
 */
export interface DocSnapshot {
  doc: Doc
  activeParagraphId: ID | null
}

/** 一篇文档的编辑历史。past 越靠后越新，future 用于重做。 */
export interface EditHistory {
  past: DocSnapshot[]
  future: DocSnapshot[]
}

/** 文档列表用的轻量元信息。 */
export interface DocMeta {
  id: ID
  title: string
  updatedAt: number
  chars: number
}

// ---------------- AI ----------------

/** 动作 id：内置动作是固定字符串，用户新增的动作是随机 id，所以不写成联合类型 */
export type AiActionId = string

export interface ActionMeta {
  id: AiActionId
  /** 按钮上显示的文字 */
  label: string
  /** 按钮下方的一行说明 */
  hint: string
  /** 发给模型的【任务】指令；「自定义」动作忽略此项（改用用户当场输入的那句话） */
  instruction: string
  /** 追加到 system 消息末尾的额外规则（可选），例如续写要求「不要重复已有内容」 */
  systemExtra?: string
  /** 结果默认如何落到文档里 */
  defaultMode: ApplyMode
  /** 目标段落为空时是否仍允许执行（续写就是典型场景） */
  allowEmptyTarget?: boolean
  /** 普通对话聚焦紧邻后文并提示衔接，FIM 据此决定是否发送后文 */
  useFollowing?: boolean
  /**
   * 开启 FIM 后，这个动作是否改走 FIM 补全接口。
   * 只有「接着往下写」类动作适合：FIM 没有指令位，动作提示词和系统提示词都不会发送。
   * 还要求 defaultMode === 'append'（替换整段时没有「中间」可填）。
   */
  useFim?: boolean
}

/**
 * 可选的 FIM（fill-in-the-middle）补全配置。
 * 默认关闭：BYOK 场景下大多数 OpenAI 兼容接口只有 chat/completions，不能假设 FIM 存在。
 * 用户显式提供 FIM 端点后才启用，续写改走 prompt/suffix 协议。
 */
export interface FimSettings {
  /** 是否启用 FIM（保留地址时可以先关掉） */
  enabled: boolean
  /** 完整 FIM 端点，例如 https://api.deepseek.com/beta/completions 或自建 /v1/completions */
  endpoint: string
  /** FIM 专用模型名；留空沿用主配置里的模型名 */
  model: string
}

/** 生成结果的应用方式 */
export type ApplyMode = 'replace' | 'append'

/**
 * 按文档持久化到 IndexedDB 的「用户自选上下文」。
 * 只存手动卡片和自动排除列表：自动卡片（相邻段落）由 rebuildAutoContext 按当前段落重建，
 * 存下来只会变成过期的快照。
 */
export interface StoredContext {
  version: 1
  /** 只含 source === 'user' 的卡片；数组顺序即发 prompt 的顺序 */
  cards: ContextCard[]
  /** 本文档排除的段落 id，两种自动上下文模式共用 */
  autoExcluded: ID[]
}

export interface SmartWindow {
  enabled: boolean
  /** 前文字数预算，范围 0 到 SMART_CHAR_MAX，按 Unicode 码点计。 */
  before: number
  /** 后文字数预算，范围同前文。 */
  after: number
  /** 遇到独立章节标题或已采纳大纲中的章首时停止跨章取文。 */
  stopAtChapter: boolean
}

export interface AiSettings {
  /** OpenAI 兼容 baseURL，例如 https://api.deepseek.com/v1 */
  baseUrl: string
  /** true 经本站中转，false 手动直连。未探测到中转时保持未设置，本次直连，下次再探测。 */
  useProxy?: boolean
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  /** 模型上下文窗口，用于 token 预算提示 */
  contextWindow: number
  /** 自动上下文：目标段落之前自动带几段（0–9，默认 3） */
  autoPrev: number
  /** 自动上下文：目标段落之后自动带几段（0–5，默认 1） */
  autoNext: number
  smartWindow?: SmartWindow
  /** 自定义系统提示词；留空则用内置默认 */
  systemPrompt?: string
  /** 可选：FIM 补全接口（默认关闭） */
  fim: FimSettings
  /** 动作列表（润色/改写/续写…）。用户可以改名、改提示词、增删，存在本地。 */
  actions: ActionMeta[]
}

// ---------------- 上下文 ----------------

/** outline = 引用当前文档的大纲（只存引用，注入时实时读，避免「看到新的、发出去旧的」） */
export type ContextKind = 'paragraphs' | 'document' | 'note' | 'outline'
export type NoteCategory = 'requirement' | 'character' | 'background' | 'reference'

/**
 * 上下文卡片：用户可以看见、删除、启用/禁用的「本次送给模型的内容」。
 * 段落类卡片引用 paragraph id（不引用 offset，避免编辑后错位）。
 */
export interface ContextCard {
  id: ID
  kind: ContextKind
  label: string
  /** kind === 'paragraphs' 时有效 */
  paragraphIds?: ID[]
  /** kind === 'note' 时有效 */
  text?: string
  /** 仅备注卡使用，未指定时作为普通参考。 */
  category?: NoteCategory
  /** 仅用于智能窗口的自动段落卡。最近一段超长时截取靠近目标的一端，自动卡不落盘。 */
  excerptChars?: number
  /** auto = 系统自动加入（相邻段落），user = 用户手动加入 */
  source: 'auto' | 'user'
  enabled: boolean
}

/**
 * 语义偏离检查的一条结论。
 * 结果只在内存里（与当次大纲 + 当次正文强绑定），不落盘。
 */
export interface OutlineCheckIssue {
  /** 本轮结果内的稳定标识，用于「忽略」 */
  id: string
  /** 关联的大纲节点；null 表示整体性问题 */
  nodeId: ID | null
  /** 节点标题快照：节点之后被删掉，这条结论仍然读得懂 */
  nodeTitle: string
  severity: 'major' | 'minor'
  detail: string
}

/** 一次语义偏离检查的结果（只在内存里，切标签即丢弃） */
export interface OutlineCheckResult {
  summary: string
  issues: OutlineCheckIssue[]
  /** 正文被截断时如实记录覆盖范围 */
  covered?: { used: number; total: number }
  /** 检查时的正文指纹与大纲指纹：任一变化即视为过期（派生判断，不落盘） */
  docSig: string
  outlineSig: string
  at: number
}

// ---------------- AI 调用 ----------------

export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
  role: ChatRole
  content: string
}

export type AiErrorKind =
  | 'cors'
  | 'proxy'
  | 'network'
  | 'auth'
  | 'notfound'
  | 'model'
  | 'ratelimit'
  | 'server'
  | 'aborted'
  | 'parse'
  /** 输入超出模型上下文窗口：不是配置错，是文章太长 */
  | 'context'
  | 'unknown'

export interface AiErrorInfo {
  kind: AiErrorKind
  /** 面向用户的一句话说明 */
  message: string
  /** 排查用的原始信息（可折叠显示） */
  detail?: string
}

export interface StreamOptions {
  settings: AiSettings
  messages: ChatMessage[]
  onDelta: (delta: string) => void
  onDone: (full: string) => void
  onError: (err: AiErrorInfo) => void
  signal?: AbortSignal
}

/**
 * FIM 补全请求的参数。
 * 和 chat 的区别：没有 messages / 指令位，只有「前文」和「后文」，模型生成夹在中间的文字。
 */
export interface FimStreamOptions {
  settings: AiSettings
  prompt: string
  /** 后文可以为空（文档末尾续写时没有后文，部分服务端会把缺省 suffix 当普通补全） */
  suffix: string
  onDelta: (delta: string) => void
  onDone: (full: string) => void
  onError: (err: AiErrorInfo) => void
  signal?: AbortSignal
}

/** 一次生成任务的完整状态 */
export interface AiRun {
  id: ID
  actionId: AiActionId
  /** 发起时动作的显示名：动作后来被改名/删除，结果卡标题也不该跳变或露出内部 id */
  actionLabel: string
  /** 操作对象段落 */
  targetParagraphId: ID
  /** 结果如何应用（用户可在结果卡上切换） */
  mode: ApplyMode
  status: 'streaming' | 'done' | 'error'
  text: string
  error?: AiErrorInfo
  /** 本次请求的 token 估算（上下文 + 指令 + 目标段） */
  promptTokens: number
  /** 发给模型的完整 prompt，供「本次将发送」预览 */
  promptPreview: string
  /** 因超出预算被自动裁掉的上下文说明；非空时 UI 应提示用户 */
  trimmed: string[]
  startedAt: number
  /** 用户自定义指令（actionId === 'custom'） */
  instruction?: string
  /** 本次是否改走了 FIM 补全接口（结果卡上标出来，用户能看出这次没发提示词） */
  fim?: boolean
}

// ---------------- UI ----------------

export type SheetKind = 'action' | 'context' | 'settings' | 'import' | 'actions' | 'outline' | 'backup' | 'versions' | null

export interface Toast {
  id: ID
  text: string
  kind: 'info' | 'error' | 'success'
}
