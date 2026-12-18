// ============================================================
// 正文下方的大纲条。
//
// 它存在的理由只有一个：手机上大纲面板是全屏 sheet，打开就看不见正文，
// 而「照着大纲改正文」恰恰要两个同时在场。所以断言的重点是
// 「该出现时出现 / 高亮当前条目 / 点了能跳过去 / 收起后不占正文高度」。
// ============================================================

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OutlineBar } from '../components/OutlineBar'
import { sourceSignature } from '../lib/outline'
import { makeParagraph } from '../lib/paragraphs'
import { useApp } from '../store'
import type { Doc, OutlineNode } from '../types'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()

function docWith(texts: string[]): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title: '大纲条测试', paragraphs: texts.map((t) => makeParagraph(t)) }
}

const node = (id: string, title: string, level: number, paragraphIds: string[]): OutlineNode => ({
  id,
  title,
  level,
  paragraphIds,
})

function seedBar(nodes: OutlineNode[], adopted = true): Doc {
  const doc = docWith(['甲段', '乙段', '丙段'])
  seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
  useApp.setState({
    outline: { version: 1, nodes, sourceSig: sourceSignature(doc.paragraphs), extractedAt: 1, adopted },
  })
  return doc
}

describe('大纲条（正文下方常驻结构）', () => {
  beforeEach(() => {
    seedState()
  })

  it('已采纳大纲时出现，草稿态不出现', () => {
    seedBar([node('n1', '第一章', 1, [])], true)
    const { rerender } = render(<OutlineBar />)
    expect(screen.getByRole('navigation', { name: '大纲' })).toBeTruthy()

    useApp.setState({ outline: { ...state().outline, adopted: false } })
    rerender(<OutlineBar />)
    expect(screen.queryByRole('navigation', { name: '大纲' })).toBeNull()
  })

  it('没有大纲 / 面板打开时不渲染（面板会盖住它）', () => {
    seedState({ doc: docWith(['甲段']) })
    const { rerender } = render(<OutlineBar />)
    expect(screen.queryByRole('navigation', { name: '大纲' })).toBeNull()

    const doc = seedBar([node('n1', '第一章', 1, [])])
    useApp.setState({ sheet: 'outline' })
    rerender(<OutlineBar />)
    expect(screen.queryByRole('navigation', { name: '大纲' })).toBeNull()
    expect(doc.title).toBe('大纲条测试')
  })

  it('当前段落属于父子两级时高亮更细的那一级', () => {
    const d = docWith(['甲段', '乙段', '丙段'])
    seedState({ doc: d, activeParagraphId: d.paragraphs[1].id })
    useApp.setState({
      outline: {
        version: 1,
        nodes: [
          node('n1', '第一章', 1, [d.paragraphs[0].id, d.paragraphs[1].id]),
          node('n2', '第一节', 2, [d.paragraphs[1].id]),
        ],
        sourceSig: '',
        extractedAt: 1,
        adopted: true,
      },
    })
    render(<OutlineBar />)
    const current = document.querySelector('.outline-chip--current')
    // 用户想知道的是「我在第一节」，不是「我在第一章」
    expect(current?.textContent).toBe('1.1第一节')
  })

  it('点条目会定位到它覆盖的正文', async () => {
    const user = userEvent.setup()
    const d = docWith(['甲段', '乙段', '丙段'])
    seedState({ doc: d, activeParagraphId: d.paragraphs[0].id })
    useApp.setState({
      outline: {
        version: 1,
        nodes: [node('n1', '第一章', 1, [d.paragraphs[1].id, d.paragraphs[2].id])],
        sourceSig: '',
        extractedAt: 1,
        adopted: true,
      },
    })
    render(<OutlineBar />)

    await user.click(screen.getByRole('button', { name: '第一章' }))
    expect(state().locatedRange).toEqual({ from: 2, to: 3 })
  })

  it('「编辑」打开大纲面板', async () => {
    const user = userEvent.setup()
    seedBar([node('n1', '第一章', 1, [])])
    render(<OutlineBar />)
    await user.click(screen.getByRole('button', { name: '编辑大纲' }))
    expect(state().sheet).toBe('outline')
  })

  it('收起后只剩一个「大纲」按钮，展开能恢复条目', async () => {
    const user = userEvent.setup()
    seedBar([node('n1', '第一章', 1, []), node('n2', '第二章', 1, [])])
    render(<OutlineBar />)

    await user.click(screen.getByRole('button', { name: '收起大纲条' }))
    expect(state().outlineBarOpen).toBe(false)
    expect(document.querySelectorAll('.outline-chip')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: '展开大纲条' }))
    expect(state().outlineBarOpen).toBe(true)
    expect(document.querySelectorAll('.outline-chip')).toHaveLength(2)
  })

  it('收起再展开后当前条目仍被高亮（条目区被卸载过，effect 要重跑）', async () => {
    // jsdom 没实现滚动：补一个 spy，否则这条用例只断言了 CSS 类、挡不住「不滚」的回归
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    const user = userEvent.setup()
    const d = docWith(['甲段', '乙段', '丙段'])
    seedState({ doc: d, activeParagraphId: d.paragraphs[1].id })
    useApp.setState({
      outline: {
        version: 1,
        nodes: [node('n1', '第一章', 1, [d.paragraphs[0].id]), node('n2', '第二章', 1, [d.paragraphs[1].id])],
        sourceSig: '',
        extractedAt: 1,
        adopted: true,
      },
    })
    render(<OutlineBar />)
    expect(document.querySelector('.outline-chip--current')?.textContent).toBe('2第二章')

    await user.click(screen.getByRole('button', { name: '收起大纲条' }))
    expect(document.querySelector('.outline-chip--current')).toBeNull()

    scrollIntoView.mockClear()
    await user.click(screen.getByRole('button', { name: '展开大纲条' }))
    // 条目区重新挂载：当前条目必须重新成为高亮那个，而且要被滚进可视区
    const current = document.querySelector('.outline-chip--current')
    expect(current?.textContent).toBe('2第二章')
    expect(scrollIntoView).toHaveBeenCalled()
    expect(scrollIntoView.mock.contexts).toContain(current)
    Element.prototype.scrollIntoView = original
  })

  it('条目区与「编辑 / 收起」分成两层（按钮不能被条目的横向滚动带走）', () => {
    seedBar([node('n1', '第一章', 1, [])])
    render(<OutlineBar />)
    const bar = screen.getByRole('navigation', { name: '大纲' })
    // 可滚动的只有条目区；按钮在外层，否则会随着 scrollLeft 移出屏幕
    expect(bar.querySelector('.outline-bar-scroll .outline-chip')).toBeTruthy()
    expect(bar.querySelector('.outline-bar-actions button')).toBeTruthy()
    expect(bar.querySelector('.outline-bar-scroll button[aria-label="编辑大纲"]')).toBeNull()
  })

  it('切换文档后不残留上一份的高亮', () => {
    const d = seedBar([node('n1', '第一章', 1, [])])
    render(<OutlineBar />)
    act(() => useApp.setState({ activeParagraphId: d.paragraphs[2].id }))
    expect(document.querySelector('.outline-chip--current')).toBeNull()
  })
})
