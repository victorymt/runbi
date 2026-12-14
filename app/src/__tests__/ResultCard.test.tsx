// ============================================================
// 结果卡（ResultCard）的渲染测试。
// 重点：动作被删除/改名后，标题不能露出内部 id，也不能随改名跳变。
// ============================================================

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { ResultCard } from '../components/ResultCard'
import { useApp } from '../store'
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

  it('首次生成等待中转时提示探测进度，探测结束后再提示生成', () => {
    seedRun([], { status: 'streaming', text: '' })
    const settings = { ...DEFAULT_SETTINGS, useProxy: undefined, baseUrl: 'https://model.test', model: 'm', apiKey: 'test' }
    useApp.setState({ checkingProxy: true, settings })
    render(<ResultCard />)
    expect(screen.getByText(/正在检测本站中转/)).toBeTruthy()
    expect(screen.queryByText('正在生成…')).toBeNull()
    expect(screen.getByRole('button', { name: /停止/ })).toBeTruthy()

    act(() => { useApp.setState({ checkingProxy: false }) })
    expect(screen.queryByText(/正在检测本站中转/)).toBeNull()
    expect(screen.getByText('正在生成…')).toBeTruthy()
  })

  it('替换模式下可切换「对比修订」视图并显示字数变化，切到插入新段后隐藏', async () => {
    const user = userEvent.setup()
    const doc = makeDoc('今天天气非常非常好')
    const pid = doc.paragraphs[0].id
    seedState({
      doc,
      activeParagraphId: pid,
      settings: { ...DEFAULT_SETTINGS, actions: [] },
      run: runOf({
        targetParagraphId: pid,
        mode: 'replace',
        status: 'done',
        text: '今天天气格外好',
      }),
    })
    render(<ResultCard />)

    expect(screen.getByText('9→7 字（-2）')).toBeTruthy()
    const diffBtn = screen.getByRole('button', { name: '对比修订' })
    expect(diffBtn.getAttribute('aria-pressed')).toBe('false')

    await user.click(diffBtn)
    expect(diffBtn.getAttribute('aria-pressed')).toBe('true')
    const del = document.querySelector('.diff-del')
    const ins = document.querySelector('.diff-ins')
    expect(del?.textContent).toBe('非常非常')
    expect(ins?.textContent).toBe('格外')

    // 切到插入新段后，不再处于替换模式，对比视图与按钮自动退出
    await user.click(screen.getByRole('button', { name: '插入新段' }))
    expect(screen.queryByRole('button', { name: '对比修订' })).toBeNull()
    expect(document.querySelector('.diff-del')).toBeNull()
    expect(screen.getByText('今天天气格外好')).toBeTruthy()
  })

  it('原文与结果完全一致时，打开对比修订给出明确提示', async () => {
    const user = userEvent.setup()
    const doc = makeDoc('一字未改')
    const pid = doc.paragraphs[0].id
    seedState({
      doc,
      activeParagraphId: pid,
      settings: { ...DEFAULT_SETTINGS, actions: [] },
      run: runOf({ targetParagraphId: pid, mode: 'replace', status: 'done', text: '一字未改' }),
    })
    render(<ResultCard />)

    expect(screen.getByText('4→4 字（±0）')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '对比修订' }))
    expect(screen.getByText('与原文完全一致，没有改动。')).toBeTruthy()
  })

  it('完成态提供复制按钮', () => {
    seedRun([], { status: 'done', text: '改写后的正文' })
    render(<ResultCard />)
    expect(screen.getByRole('button', { name: '复制' })).toBeTruthy()
  })
})
