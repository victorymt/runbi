// ============================================================
// 标签栏（TabBar）的渲染与交互测试。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { TabBar } from '../components/TabBar'
import { useApp } from '../store'
import type { Doc } from '../types'
import { makeDoc, seedState } from './helpers'

/** makeDoc 的入参是正文，这里要的是标签标题 */
function docTitle(title: string): Doc {
  return { ...makeDoc(title), title }
}

/** 造一组标签：docs[0] 作为激活标签，其余挂到后台 */
function seedTabs(docs: Doc[]): void {
  const [active, ...others] = docs
  const parkedTabs = Object.fromEntries(
    others.map((doc) => [
      doc.id,
      { doc, activeParagraphId: doc.paragraphs[0].id, contextCards: [], autoExcluded: [], history: { past: [], future: [] } },
    ]),
  )
  seedState({
    doc: active,
    activeParagraphId: active.paragraphs[0].id,
    tabIds: docs.map((d) => d.id),
    parkedTabs,
  })
}

describe('TabBar', () => {
  beforeEach(() => {
    seedState()
  })

  it('只开了一篇时不显示标签栏（顶部标题已经够用）', () => {
    seedTabs([docTitle('A')])
    render(<TabBar />)
    expect(document.querySelector('.tabbar')).toBeNull()
  })

  it('多篇时渲染出所有标签标题，并标出当前激活的那个', () => {
    const docs = [docTitle('第一篇'), docTitle('第二篇')]
    seedTabs(docs)
    render(<TabBar />)

    expect(screen.getByRole('tablist', { name: '打开的文档' })).toBeTruthy()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((t) => t.textContent?.replace('×', '').trim())).toEqual(['第一篇', '第二篇'])
    expect(screen.getByRole('tab', { name: /第一篇/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: /第二篇/ }).getAttribute('aria-selected')).toBe('false')
  })

  it('点其它标签会切换激活文档', async () => {
    const user = userEvent.setup()
    const docs = [docTitle('第一篇'), docTitle('第二篇')]
    seedTabs(docs)
    render(<TabBar />)

    await user.click(screen.getByRole('tab', { name: /第二篇/ }))

    expect(useApp.getState().doc?.id).toBe(docs[1].id)
    expect(useApp.getState().tabIds).toEqual(docs.map((d) => d.id))
  })

  it('点 × 关闭标签，激活标签关掉后切到还剩的那篇', async () => {
    const user = userEvent.setup()
    const docs = [docTitle('第一篇'), docTitle('第二篇')]
    seedTabs(docs)
    render(<TabBar />)

    await user.click(screen.getByRole('button', { name: '关闭《第一篇》' }))

    expect(useApp.getState().tabIds).toEqual([docs[1].id])
    expect(useApp.getState().doc?.id).toBe(docs[1].id)
  })

  it('焦点在 × 上按 Enter 只关闭标签，不会误切过去', async () => {
    const user = userEvent.setup()
    const docs = [docTitle('第一篇'), docTitle('第二篇')]
    seedTabs(docs) // 激活第一篇，第二篇在后台
    render(<TabBar />)

    const closeBtn = screen.getByRole('button', { name: '关闭《第二篇》' })
    closeBtn.focus()
    await user.keyboard('{Enter}')

    // 第二篇被关掉，并且没有因为按键冒泡被切过去
    expect(useApp.getState().tabIds).toEqual([docs[0].id])
    expect(useApp.getState().doc?.id).toBe(docs[0].id)
  })

  it('长标题靠 title 暴露全称（视觉上靠 CSS 省略）', () => {
    const longTitle = '这是一篇标题特别长的文章用来测试省略'
    seedTabs([docTitle(longTitle), docTitle('短')])
    render(<TabBar />)

    const tab = screen.getByRole('tab', { name: new RegExp(longTitle.slice(0, 6)) })
    expect(tab.getAttribute('title')).toBe(longTitle)
  })

  it('＋ 按钮回到文档列表，标签保留', async () => {
    const user = userEvent.setup()
    seedTabs([docTitle('A'), docTitle('B')])
    render(<TabBar />)

    await user.click(screen.getByRole('button', { name: '打开文档列表' }))

    expect(useApp.getState().listOpen).toBe(true)
    expect(useApp.getState().tabIds).toHaveLength(2)
  })
})
