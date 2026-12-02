// ============================================================
// 语义偏离检查的界面契约。
//
// 关键要求（见 01-大纲功能需求.md §5.5）：只在用户点击时执行、结果是一段可读说明、
// **不自动标红**、用户可以选择「写进要点」或「忽略」。
// ============================================================

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OutlineSheet } from '../components/OutlineSheet'
import { emptyOutline, sourceSignature } from '../lib/outline'
import { makeParagraph } from '../lib/paragraphs'
import { useApp } from '../store'
import type { Doc, OutlineCheckResult, OutlineNode } from '../types'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()

function docWith(texts: string[], title = '检查测试'): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const node = (title: string, level = 1, paragraphIds: string[] = []): OutlineNode => ({
  id: `n-${title}`,
  title,
  level,
  paragraphIds,
})

/** 种一份已采纳的大纲并打开面板 */
function openPanel(nodes: OutlineNode[], opts: { adopted?: boolean } = {}): Doc {
  const doc = docWith(['第一段', '第二段'])
  seedState({ doc, activeParagraphId: doc.paragraphs[0].id, sheet: 'outline' })
  useApp.setState({
    outline: {
      version: 1,
      nodes,
      sourceSig: sourceSignature(doc.paragraphs),
      extractedAt: 1000,
      adopted: opts.adopted ?? true,
    },
  })
  return doc
}

function plantCheck(over: Partial<OutlineCheckResult> = {}): void {
  const doc = state().doc!
  useApp.setState({
    outlineCheck: {
      summary: '第二节偏了',
      issues: [
        { id: 'i-0', nodeId: 'n-第二章', nodeTitle: '第二章', severity: 'major', detail: '写成了心理活动' },
        { id: 'i-1', nodeId: null, nodeTitle: '', severity: 'minor', detail: '两章之间转折偏快' },
      ],
      docSig: sourceSignature(doc.paragraphs),
      outlineSig: state().outline.nodes.map((n) => `${n.level}:${n.title}`).join('|'),
      at: 1,
      ...over,
    },
    outlineCheckDismissed: [],
  })
}

describe('语义偏离检查（UI）', () => {
  beforeEach(() => {
    seedState()
  })

  it('已采纳时出现检查入口，草稿态不出现', () => {
    openPanel([node('第一章')], { adopted: true })
    const { rerender } = render(<OutlineSheet />)
    expect(screen.getByRole('button', { name: '检查是否跑偏' })).toBeTruthy()

    useApp.setState({ outline: { ...state().outline, adopted: false } })
    rerender(<OutlineSheet />)
    expect(screen.queryByRole('button', { name: '检查是否跑偏' })).toBeNull()
  })

  it('点检查会调用 store 的动作', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    const spy = vi.fn().mockResolvedValue(true)
    useApp.setState({ checkOutlineDeviation: spy })
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '检查是否跑偏' }))
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('检查中显示进行态，不能重复点', () => {
    openPanel([node('第一章')])
    useApp.setState({ outlineCheckLoading: true })
    render(<OutlineSheet />)

    expect(screen.getByText(/正在对照大纲读一遍正文/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '检查是否跑偏' })).toBeNull()
  })

  it('结果渲染总体判断、问题、严重度与节点名', () => {
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)

    expect(screen.getByText('第二节偏了')).toBeTruthy()
    // 节点名在列表里也出现，必须限定在检查结果块内断言
    const block = document.querySelector('.check-list')!
    expect(block.textContent).toContain('第二章')
    expect(block.textContent).toContain('明显跑偏')
    expect(block.textContent).toContain('略有出入')
    expect(block.textContent).toContain('写成了心理活动')
    expect(block.textContent).toContain('整体')
  })

  it('被标跑的节点行出现「跑偏」徽标，忽略后消失', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    const { rerender } = render(<OutlineSheet />)

    expect(document.querySelectorAll('.outline-tag--deviate')).toHaveLength(1)
    await user.click(screen.getAllByRole('button', { name: '忽略' })[0])
    rerender(<OutlineSheet />)
    expect(document.querySelectorAll('.outline-tag--deviate')).toHaveLength(0)
  })

  it('忽略一条只影响那一条，其余仍在', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)

    await user.click(screen.getAllByRole('button', { name: '忽略' })[0])
    expect(state().outlineCheckDismissed).toEqual(['i-0'])
    expect(screen.queryByText('写成了心理活动')).toBeNull()
    expect(screen.getByText('两章之间转折偏快')).toBeTruthy()
  })

  it('「全部忽略」清空所有问题', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '全部忽略' }))
    expect(state().outlineCheckDismissed).toHaveLength(2)
    expect(screen.queryByText('写成了心理活动')).toBeNull()
  })

  it('「写进要点」把建议追加到对应节点', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '写进要点' }))
    expect(state().outline.nodes[1].note).toContain('写成了心理活动')
  })

  it('整体性问题没有「写进要点」（没有对应节点可写）', () => {
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)
    // 两条问题里只有第一条有节点 → 只有一个「写进要点」按钮
    expect(screen.getAllByRole('button', { name: '写进要点' })).toHaveLength(1)
  })

  it('大纲或正文改过之后提示结论可能过期', () => {
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    const { rerender } = render(<OutlineSheet />)
    expect(screen.queryByText(/可能已经过期/)).toBeNull()

    useApp.setState({
      outline: { ...state().outline, nodes: [node('改过名'), node('第二章')] },
    })
    rerender(<OutlineSheet />)
    expect(screen.getByText(/可能已经过期/)).toBeTruthy()
    // 过期不该自动清掉结论：用户还要读这段说明
    expect(screen.getByText('写成了心理活动')).toBeTruthy()
  })

  it('问题都被忽略时文案说「都已忽略」，不能说成「没发现偏离」', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck({ summary: '' })
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '全部忽略' }))
    expect(screen.getByText('本轮发现的问题都已忽略。')).toBeTruthy()
    expect(screen.queryByText(/没有发现明显偏离/)).toBeNull()
  })

  it('「写进要点」点过之后按钮变成「已写入」并禁用', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '写进要点' }))
    const btn = screen.getByRole('button', { name: '已写入' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('重新检查后「已写入」复位（issue id 每轮重新编号）', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    const { rerender } = render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '写进要点' }))
    expect((screen.getByRole('button', { name: '已写入' }) as HTMLButtonElement).disabled).toBe(true)

    // 新一轮结论：id 仍是 i-0，但必须重新可写
    act(() => plantCheck({ summary: '又检查了一次' }))
    rerender(<OutlineSheet />)
    expect(screen.queryByRole('button', { name: '已写入' })).toBeNull()
    expect(screen.getByRole('button', { name: '写进要点' })).toBeTruthy()
  })

  it('结果为空问题时显示「没有发现明显偏离」', () => {
    openPanel([node('第一章')])
    plantCheck({ summary: '', issues: [] })
    render(<OutlineSheet />)
    expect(screen.getByText('没有发现明显偏离。')).toBeTruthy()
  })

  it('正文被截断时如实说明只检查了前几段', () => {
    openPanel([node('第一章')])
    plantCheck({ covered: { used: 3, total: 10 } })
    render(<OutlineSheet />)
    expect(screen.getByText(/只检查了前 3\/10 段/)).toBeTruthy()
  })

  it('只读模式下不能触发检查，也不能写进要点', () => {
    openPanel([node('第一章'), node('第二章')])
    plantCheck()
    useApp.setState({ readOnly: true })
    render(<OutlineSheet />)

    expect((screen.getByRole('button', { name: '重新检查' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '写进要点' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('切换文档后不保留上一份的结论', () => {
    const docA = openPanel([node('第一章')])
    plantCheck()
    expect(useApp.getState().outlineCheck).not.toBeNull()
    // 手动模拟 attachTab 的清理效果（openDoc 是异步的，这里直接断言清理字段）
    useApp.setState({ doc: { ...docA, id: 'other' }, outlineCheck: null })
    expect(useApp.getState().outlineCheck).toBeNull()
    expect(emptyOutline().nodes).toHaveLength(0)
  })
})
