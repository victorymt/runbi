// ============================================================
// 结果卡（ResultCard）的渲染测试。
// 重点：动作被删除/改名后，标题不能露出内部 id，也不能随改名跳变。
// ============================================================

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { ResultCard } from '../components/ResultCard'
import { DEFAULT_SETTINGS } from '../lib/storage'
import type { ActionMeta, AiRun } from '../types'
import { makeDoc, seedState } from './helpers'

function runOf(over: Partial<AiRun> = {}): AiRun {
  return {
    id: 'run-1',
    actionId: 'act-abc123',
    actionLabel: '公文化',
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

function seedRun(actions: ActionMeta[], over: Partial<AiRun> = {}): void {
  const doc = makeDoc()
  seedState({
    doc,
    activeParagraphId: doc.paragraphs[0].id,
    settings: { ...DEFAULT_SETTINGS, actions },
    run: runOf(over),
  })
}

describe('ResultCard', () => {
  beforeEach(() => {
    seedState()
  })

  it('动作已被删除时，标题用发起时记下的名字，不显示内部 id', () => {
    seedRun([]) // 动作列表里没有 act-abc123
    render(<ResultCard />)

    expect(screen.getByText('公文化完成')).toBeTruthy()
    expect(document.body.textContent ?? '').not.toContain('act-abc123')
  })

  it('动作被改名后，已经生成的结果卡标题仍是发起时的名字', () => {
    seedRun([{ id: 'act-abc123', label: '新名字', hint: '', instruction: 'x', defaultMode: 'replace' }])
    render(<ResultCard />)

    expect(screen.getByText('公文化完成')).toBeTruthy()
    expect(screen.queryByText('新名字完成')).toBeNull()
  })

  it('流式中标题带「中…」，并且有停止按钮', () => {
    seedRun([], { status: 'streaming', text: '半截' })
    render(<ResultCard />)
    expect(screen.getByText('公文化中…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /停止/ })).toBeTruthy()
  })
})
