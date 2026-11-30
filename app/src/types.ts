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

/** 文档列表用的轻量元信息。 */
export interface DocMeta {
  id: ID
  title: string
  updatedAt: number
  chars: number
}

// ---------------- AI ----------------

export type AiActionId = 'polish' | 'rewrite' | 'continue' | 'expand' | 'shorten' | 'custom'

export interface ActionMeta {
  id: AiActionId
  label: string
  hint: string
  /** 结果默认如何落到文档里 */
  defaultMode: ApplyMode
  /** 目标段落为空时是否仍允许执行（续写就是典型场景） */
  allowEmptyTarget?: boolean
}

/** 生成结果的应用方式 */
export type ApplyMode = 'replace' | 'append'

export interface AiSettings {
  /** OpenAI 兼容 baseURL，例如 https://api.deepseek.com/v1 */
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  /** 模型上下文窗口，用于 token 预算提示 */
  contextWindow: number
  /** 自定义系统提示词；留空则用内置默认 */
  systemPrompt?: string
}

// ---------------- 上下文 ----------------

export type ContextKind = 'paragraphs' | 'document' | 'note'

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
  /** auto = 系统自动加入（相邻段落），user = 用户手动加入 */
  source: 'auto' | 'user'
  enabled: boolean
}

// ---------------- AI 调用 ----------------

export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
  role: ChatRole
  content: string
}

export type AiErrorKind =
  | 'cors'
  | 'network'
  | 'auth'
  | 'notfound'
  | 'model'
  | 'ratelimit'
  | 'server'
  | 'aborted'
  | 'parse'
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

/** 一次生成任务的完整状态 */
export interface AiRun {
  id: ID
  actionId: AiActionId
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
}

// ---------------- UI ----------------

export type SheetKind = 'action' | 'context' | 'settings' | 'import' | null

export interface Toast {
  id: ID
  text: string
  kind: 'info' | 'error' | 'success'
}
