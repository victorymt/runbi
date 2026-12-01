// ============================================================
// 上下文面板的交互契约：备注编辑、手动卡片排序/停用、自动卡误触保护、恢复自动上下文。
// 持久化本身在 context.test.ts 里测；这里只测「用户点的东西真的接上了」。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextSheet } from '../components/ContextSheet'
import { makeParagraph } from '../lib/paragraphs'
import { useApp } from '../store'
import type { ContextCard, Doc } from '../types'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()

function makeCtxDoc(): Doc {
  const paragraphs = [makeParagraph('第一段'), makeParagraph('第二段'), makeParagraph('第三段')]
  return { ...makeDoc('第一段'), paragraphs }
}

const noteCard = (over: Partial<ContextCard> = {}): ContextCard => ({
  id: 'n1',
  kind: 'note',
  label: '人物设定',
  text: '主角是女性，三十岁。',
  source: 'user',
  enabled: true,
  ...over,
})

const autoCardOf = (doc: Doc, index: number): ContextCard => ({
  id: `auto-${doc.paragraphs[index].id}`,
  kind: 'paragraphs',
  label: `后文 · 第 ${index + 1} 段`,
  paragraphIds: [doc.paragraphs[index].id],
  source: 'auto',
  enabled: true,
})

const userParaCardOf = (doc: Doc, index: number): ContextCard => ({
  id: `user-${doc.paragraphs[index].id}`,
  kind: 'paragraphs',
  label: `第 ${index + 1} 段`,
  paragraphIds: [doc.paragraphs[index].id],
  source: 'user',
  enabled: true,
})

function openSheet(doc: Doc, cards: ContextCard[], autoExcluded: string[] = []): void {
  seedState({
    sheet: 'context',
    doc,
    activeParagraphId: doc.paragraphs[0].id,
    contextCards: cards,
    autoExcluded,
  })
}

describe('ContextSheet', () => {
  beforeEach(() => {
    seedState()
  })

  it('备注卡片可以在面板里编辑正文和标题', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [noteCard()])
    render(<ContextSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「人物设定」' }))
    const textarea = screen.getByLabelText('备注内容') as HTMLTextAreaElement
    expect(textarea.value).toBe('主角是女性，三十岁。')
    await user.clear(textarea)
    await user.type(textarea, '主角其实是男性。')
    const label = screen.getByLabelText('备注标题') as HTMLInputElement
    await user.clear(label)
    await user.type(label, '人物设定（改）')
    await user.click(screen.getByRole('button', { name: '保存' }))

    const card = state().contextCards.find((c) => c.id === 'n1')
    expect(card?.text).toBe('主角其实是男性。')
    expect(card?.label).toBe('人物设定（改）')
    expect(screen.getByText('人物设定（改）')).toBeTruthy()
  })

  it('点自动卡片不会误删（自动卡不响应点击，删除必须点 ✕）', async () => {
    const doc = makeCtxDoc()
    openSheet(doc, [autoCardOf(doc, 1)])
    render(<ContextSheet />)
    const before = state().contextCards.length

    screen.getByLabelText('后文 · 第 2 段（自动上下文）').click()
    expect(state().contextCards).toHaveLength(before)
    expect(state().autoExcluded).toEqual([])
  })

  it('手动卡片点一下切换启用 / 停用', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [userParaCardOf(doc, 2)])
    render(<ContextSheet />)

    await user.click(screen.getByRole('button', { name: /第 3 段，已启用/ }))
    expect(state().contextCards.find((c) => c.source === 'user')?.enabled).toBe(false)
    await user.click(screen.getByRole('button', { name: /第 3 段，已停用/ }))
    expect(state().contextCards.find((c) => c.source === 'user')?.enabled).toBe(true)
  })

  it('手动卡片可以上移 / 下移，边界按钮禁用', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [userParaCardOf(doc, 0), userParaCardOf(doc, 1)])
    render(<ContextSheet />)

    expect((screen.getByRole('button', { name: '「第 1 段」上移' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '「第 2 段」下移' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: '「第 2 段」上移' }))
    const users = state().contextCards.filter((c) => c.source === 'user')
    expect(users.map((c) => c.label)).toEqual(['第 2 段', '第 1 段'])
  })

  it('有被排除的自动段时给出「恢复自动上下文」入口', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [], [doc.paragraphs[1].id])
    render(<ContextSheet />)

    await user.click(screen.getByRole('button', { name: /恢复自动上下文/ }))
    expect(state().autoExcluded).toEqual([])
    expect(
      state().contextCards.some((c) => c.source === 'auto' && c.paragraphIds?.includes(doc.paragraphs[1].id)),
    ).toBe(true)
  })

  it('键盘聚焦卡片内按钮时，Enter 只作用于按钮、不会顺带停用卡片', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [noteCard()])
    render(<ContextSheet />)

    screen.getByRole('button', { name: '编辑「人物设定」' }).focus()
    await user.keyboard('{Enter}')
    // 编辑态打开、卡片仍然启用（外层卡片的 keydown 不能抢这个 Enter）
    expect(screen.getByLabelText('备注内容')).toBeTruthy()
    expect(state().contextCards[0].enabled).toBe(true)
  })

  it('点 ✕ 删除卡片需要确认', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const doc = makeCtxDoc()
    openSheet(doc, [noteCard()])
    render(<ContextSheet />)

    await user.click(screen.getByRole('button', { name: '删除「人物设定」' }))
    expect(state().contextCards).toHaveLength(0)
  })
})
