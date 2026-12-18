// 组件测试用的 store 造数辅助。

import { DEFAULT_ACTIONS } from '../lib/actions'
import { DEFAULT_SETTINGS } from '../lib/storage'
import { emptyHistory } from '../lib/history'
import { emptyOutline } from '../lib/outline'
import { makeParagraph, newId } from '../lib/paragraphs'
import { useApp } from '../store'
import type { ActionMeta, AiRun, Doc } from '../types'

export function makeDoc(text = '原始内容'): Doc {
  return {
    id: newId(),
    title: '测试文档',
    paragraphs: [makeParagraph(text)],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

export function makeRun(over: Partial<AiRun> = {}): AiRun {
  return {
    id: 'run-1',
    actionId: 'polish',
    actionLabel: '润色',
    targetParagraphId: 'p1',
    mode: 'replace',
    status: 'done',
    text: '生成出来的正文',
    promptTokens: 128,
    promptPreview: '【System】…\n\n【User】…',
    trimmed: [],
    startedAt: Date.now(),
    ...over,
  }
}

export function cloneDefaults(): ActionMeta[] {
  return DEFAULT_ACTIONS.map((a) => ({ ...a }))
}

/**
 * 把 store 重置成一份可控的初始状态，每个用例开始前调用。
 * patch 用 AppState 的 Partial，字段名写错时 TS 会直接报错（用 Record<string, unknown> 会静默失效）。
 */
export function seedState(patch: Partial<ReturnType<typeof useApp.getState>> = {}): void {
  useApp.setState({
    ready: true,
    checkingProxy: false,
    doc: null,
    docMetas: [],
    settings: { ...DEFAULT_SETTINGS, systemPrompt: '', actions: cloneDefaults() },
    activeParagraphId: null,
    contextCards: [],
    autoExcluded: [],
    // 大纲也要归零：它按文档存，残留会让「过期判定 / 采纳态」类用例互相污染
    outline: emptyOutline(),
    outlineLoading: false,
    outlineProgress: null,
    outlinePreview: null,
    locatedRange: null,
    // 检查结果同样是按「当次大纲+正文」的结论：残留会让下一个用例读到上一个的结论
    outlineCheck: null,
    outlineCheckLoading: false,
    outlineCheckDismissed: [],
    // 历史也要归零，否则上一个用例的撤销栈会漏到下一个用例
    history: emptyHistory(),
    historyMeta: null,
    run: null,
    sheet: null,
    toasts: [],
    readOnly: false,
    // 标签页状态也要归零，否则用例之间会互相污染
    tabIds: [],
    parkedTabs: {},
    listOpen: false,
    ...patch,
  })
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
