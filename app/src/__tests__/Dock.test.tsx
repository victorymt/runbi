// ============================================================
// 底部动作条（Dock）的渲染测试。
// 动作是用户可配置的：顺序、数量、名字都可能变，这里锁住渲染契约。
// ============================================================

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { Dock } from '../components/Dock'
import { DEFAULT_ACTIONS } from '../lib/actions'
import { DEFAULT_SETTINGS } from '../lib/storage'
import type { ActionMeta } from '../types'
import { makeDoc, seedState } from './helpers'

function action(id: string, label: string): ActionMeta {
  return { id, label, hint: '', instruction: `${label}的提示词`, defaultMode: 'replace' }
}

function seedWithActions(actions: ActionMeta[]): void {
  const doc = makeDoc()
  seedState({
    doc,
    activeParagraphId: doc.paragraphs[0].id,
    settings: { ...DEFAULT_SETTINGS, actions },
  })
}

function dockLabels(): string[] {
  return [...document.querySelectorAll('.dock-btn-label')].map((el) => el.textContent ?? '')
}

describe('Dock', () => {
  beforeEach(() => {
    seedState()
  })

  it('按用户配置的顺序渲染前 3 个动作，其余收进「⋯」', () => {
    seedWithActions([action('a1', '甲'), action('a2', '乙'), action('a3', '丙'), action('a4', '丁')])
    render(<Dock />)
    expect(dockLabels()).toEqual(['甲', '乙', '丙'])
    expect(screen.getByRole('button', { name: '更多动作' })).toBeTruthy()
  })

  it('动作列表为空时回退到默认动作，dock 不会一个动作按钮都没有', () => {
    seedWithActions([])
    render(<Dock />)
    expect(dockLabels()).toEqual(DEFAULT_ACTIONS.slice(0, 3).map((a) => a.label))
  })

  it('长名字走省略样式容器，并通过 title 暴露全称', () => {
    const longLabel = '改成对客户的正式口径'
    seedWithActions([action('a1', longLabel), action('a2', '乙')])
    render(<Dock />)
    const button = screen.getByTitle(longLabel)
    const span = button.querySelector('.dock-btn-label')
    expect(span?.textContent).toBe(longLabel)
  })

  it('生成中时只显示「停止生成」，不显示动作按钮', () => {
    const doc = makeDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      run: {
        id: 'r1',
        actionId: 'polish',
        actionLabel: '润色',
        targetParagraphId: doc.paragraphs[0].id,
        mode: 'replace',
        status: 'streaming',
        text: '',
        promptTokens: 0,
        promptPreview: '',
        trimmed: [],
        startedAt: Date.now(),
      },
    })
    render(<Dock />)
    expect(dockLabels()).toEqual([])
    expect(screen.getByRole('button', { name: /停止生成/ })).toBeTruthy()
  })
})
