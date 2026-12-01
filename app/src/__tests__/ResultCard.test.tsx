// ============================================================
// 结果卡（ResultCard）的渲染测试。
// 重点：动作被删除/改名后，标题不能露出内部 id，也不能随改名跳变。
// ============================================================

import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { ResultCard } from '../components/ResultCard'
import { DEFAULT_SETTINGS } from '../lib/storage'
import type { ActionMeta, AiRun } from '../types'
import { makeDoc, makeRun, seedState } from './helpers'

function runOf(over: Partial<AiRun> = {}): AiRun {
  return makeRun({ actionId: 'act-abc123', actionLabel: '公文化', ...over })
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

  it('走了 FIM 的结果卡会标出来，并把提示词标题改成前后文', () => {
    seedRun([], {
      fim: true,
      promptPreview: '【FIM 前文】\n前文\n\n【FIM 后文】\n（空：续写点之后没有文字）',
    })
    render(<ResultCard />)

    expect(screen.getByText('FIM')).toBeTruthy()
    expect(screen.getByText('查看本次发送的前文与后文（FIM）')).toBeTruthy()
    expect(screen.queryByText('查看本次提示词（System + User）')).toBeNull()
    // FIM 生成的是夹在前后文之间的补全文字，覆盖本段会丢原文：只允许插入新段
    expect(screen.queryByRole('button', { name: '替换本段' })).toBeNull()
    expect(screen.getByText('FIM 补全只能插入新段（不会覆盖原文）')).toBeTruthy()
  })

  it('普通对话结果卡没有 FIM 标识', () => {
    seedRun([], { fim: false })
    render(<ResultCard />)
    expect(screen.queryByText('FIM')).toBeNull()
    expect(screen.getByText('查看本次提示词（System + User）')).toBeTruthy()
  })

  it('流式中标题带「中…」，并且有停止按钮', () => {
    seedRun([], { status: 'streaming', text: '半截' })
    render(<ResultCard />)
    expect(screen.getByText('公文化中…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /停止/ })).toBeTruthy()
  })
})
