// 组件测试用的 store 造数辅助。

import { DEFAULT_ACTIONS } from '../lib/actions'
import { DEFAULT_SETTINGS } from '../lib/storage'
import { makeParagraph, newId } from '../lib/paragraphs'
import { useApp } from '../store'
import type { ActionMeta, Doc } from '../types'

export function makeDoc(text = '原始内容'): Doc {
  return {
    id: newId(),
    title: '测试文档',
    paragraphs: [makeParagraph(text)],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

export function cloneDefaults(): ActionMeta[] {
  return DEFAULT_ACTIONS.map((a) => ({ ...a }))
}

/** 把 store 重置成一份可控的初始状态，每个用例开始前调用 */
export function seedState(patch: Record<string, unknown> = {}): void {
  useApp.setState({
    ready: true,
    doc: null,
    docMetas: [],
    settings: { ...DEFAULT_SETTINGS, systemPrompt: '', actions: cloneDefaults() },
    activeParagraphId: null,
    contextCards: [],
    autoExcluded: [],
    run: null,
    sheet: null,
    toasts: [],
    readOnly: false,
    ...patch,
  })
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
