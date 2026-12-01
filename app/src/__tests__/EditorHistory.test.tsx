// ============================================================
// 撤销 / 重做的界面契约：按钮的禁用态、快捷键、撤销后 textarea / 标题是否跟着回退。
// store 的行为在 history.test.ts 里测；这里只测「用户点的/按的东西真的接上了」。
// ============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '../components/Editor'
import { useApp } from '../store'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()

function seedEditor(): { pid: string } {
  const doc = makeDoc('原文')
  seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
  return { pid: doc.paragraphs[0].id }
}

const undoButton = () => screen.getByRole('button', { name: '撤销' }) as HTMLButtonElement
const redoButton = () => screen.getByRole('button', { name: '重做' }) as HTMLButtonElement

describe('Editor 的撤销 / 重做', () => {
  beforeEach(() => {
    seedState()
  })

  it('没有历史时按钮禁用，编辑后可撤销、可重做', async () => {
    const user = userEvent.setup()
    const { pid } = seedEditor()
    render(<Editor />)

    expect(undoButton().disabled).toBe(true)
    expect(redoButton().disabled).toBe(true)

    act(() => state().setParagraphText(pid, '改过'))
    expect(undoButton().disabled).toBe(false)

    await user.click(undoButton())
    expect(state().doc?.paragraphs[0].text).toBe('原文')
    expect(redoButton().disabled).toBe(false)

    await user.click(redoButton())
    expect(state().doc?.paragraphs[0].text).toBe('改过')
  })

  it('Ctrl+Z 撤销，Ctrl+Shift+Z / Ctrl+Y 重做', async () => {
    const { pid } = seedEditor()
    render(<Editor />)

    act(() => state().setParagraphText(pid, '改过'))

    // 真实使用场景：焦点在段落 textarea 里按 Ctrl+Z，必须走 store 历史而不是原生 undo
    const textarea = screen.getByLabelText('第 1 段正文')
    ;(textarea as HTMLTextAreaElement).focus()
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true })
    expect(state().doc?.paragraphs[0].text).toBe('原文')

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(state().doc?.paragraphs[0].text).toBe('改过')

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(state().doc?.paragraphs[0].text).toBe('原文')
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true })
    expect(state().doc?.paragraphs[0].text).toBe('改过')
  })

  it('⋯ 菜单收纳上下文 / 只读 / 设置，并保留键盘可达的 aria', async () => {
    const user = userEvent.setup()
    seedEditor()
    render(<Editor />)

    const more = screen.getByRole('button', { name: '更多' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await user.click(more)

    expect(screen.getByRole('menu')).toBeTruthy()
    // 三个入口都还在，只是换了位置
    expect(screen.getByRole('menuitem', { name: '上下文' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '设置' })).toBeTruthy()
    const readonlyItem = screen.getByRole('menuitem', { name: '进入只读模式' })
    await user.click(readonlyItem)

    // 点完即收起，并真的进入只读
    expect(screen.queryByRole('menu')).toBeNull()
    expect(state().readOnly).toBe(true)
    expect(screen.getByText(/READ-ONLY/)).toBeTruthy()
    // Esc 也能关：重新打开后按 Esc
    await user.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.getByRole('menu')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('只读模式下按钮禁用', () => {
    const { pid } = seedEditor()
    render(<Editor />)
    act(() => state().setParagraphText(pid, '改过'))
    act(() => state().setReadOnly(true))

    expect(undoButton().disabled).toBe(true)
    expect(redoButton().disabled).toBe(true)
  })

  it('撤销切段后，textarea 里的正文跟着回到整段', async () => {
    const user = userEvent.setup()
    const { pid } = seedEditor()
    render(<Editor />)
    const textarea = () => screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement

    act(() => {
      state().setParagraphText(pid, '前半后半')
    })
    // setParagraphText 只改 store；先让非受控 textarea 同步过来，再做切段
    act(() => {
      const next = state().doc!.paragraphs[0].id
      state().splitParagraph(next, ['前半', '后半'])
    })
    await waitFor(() => expect(screen.getByLabelText('第 2 段正文')).toBeTruthy())

    await user.click(undoButton())
    await waitFor(() => expect(textarea().value).toBe('前半后半'))
    expect(screen.queryByLabelText('第 2 段正文')).toBeNull()
  })

  it('撤销改标题后，标题输入框跟着回退', async () => {
    seedEditor()
    render(<Editor />)

    act(() => state().renameDoc('新标题'))
    await waitFor(() => expect(screen.getByRole('textbox', { name: '文档标题' })).toHaveProperty('value', '新标题'))

    act(() => state().undo())
    await waitFor(() => expect(screen.getByRole('textbox', { name: '文档标题' })).toHaveProperty('value', '测试文档'))
  })
})
