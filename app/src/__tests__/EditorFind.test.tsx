// ============================================================
// 编辑器内「查找与替换」交互测试。
// 覆盖：⋯ 菜单与 Ctrl+F / Esc、计数与段落命中徽标、上下跳转、
// 大小写敏感、单处/全部替换（含字面 $&）、撤销还原 DOM、只读模式守卫。
// ============================================================

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '../components/Editor'
import { useApp } from '../store'
import { seedState } from './helpers'

function seedMultiParaEditor(readOnly = false) {
  const doc = {
    id: 'doc-find',
    title: '查找测试文稿',
    paragraphs: [
      { id: 'p1', text: 'Alpha beta alpha.' },
      { id: 'p2', text: '第二段没有英文，但包含关键词。' },
      { id: 'p3', text: 'Alpha end with 关键词 and alpha.' },
    ],
    createdAt: 1000,
    updatedAt: 1000,
  }
  seedState({
    doc,
    docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 60 }],
    tabIds: [doc.id],
    activeParagraphId: 'p1',
    readOnly,
  })
  return doc
}

describe('Editor 正文内查找与替换', () => {
  beforeEach(() => {
    seedMultiParaEditor()
  })

  it('可通过 ⋯ 菜单「查找替换」与 Ctrl+F 打开，按 Esc 关闭', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    await user.click(screen.getByRole('button', { name: '更多' }))
    await user.click(screen.getByRole('menuitem', { name: '查找替换' }))

    expect(screen.getByRole('region', { name: '查找与替换' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: '查找正文' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '替换为' })).toBeTruthy()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '查找与替换' })).toBeNull()

    await user.keyboard('{Control>}f{/Control}')
    expect(screen.getByRole('region', { name: '查找与替换' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '查找正文' }))
  })

  it('显示总命中计数、段落命中徽标，并支持大小写切换与上下跳转', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    await user.keyboard('{Control>}f{/Control}')
    const findInput = screen.getByRole('searchbox', { name: '查找正文' })
    await user.type(findInput, 'alpha')

    expect(screen.getByText('1 / 4')).toBeTruthy()
    expect(screen.getAllByText('命中 2 处')).toHaveLength(2)

    await user.keyboard('{Enter}')
    expect(screen.getByText('2 / 4')).toBeTruthy()
    await user.keyboard('{Shift>}{Enter}{/Shift}')
    expect(screen.getByText('1 / 4')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '下一处' }))
    expect(screen.getByText('2 / 4')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '上一处' }))
    expect(screen.getByText('1 / 4')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '区分大小写' }))
    expect(screen.getByText('1 / 2')).toBeTruthy()
    expect(screen.getAllByText('命中 1 处')).toHaveLength(2)
  })

  it('单处替换（含包含原查询词的替换文本）会前进到下一处，且可撤销并同步回 textarea', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    await user.keyboard('{Control>}h{/Control}')
    await user.type(screen.getByRole('searchbox', { name: '查找正文' }), 'Alpha')
    await user.click(screen.getByRole('button', { name: '区分大小写' }))
    expect(screen.getByText('1 / 2')).toBeTruthy()

    // 替换词也含 Alpha：替换第一处后必须跨过刚写入文本，定位到下一处（p3 的 2 / 2）
    await user.type(screen.getByRole('textbox', { name: '替换为' }), 'AlphaPrime')
    await user.click(screen.getByRole('button', { name: '替换当前' }))

    expect(useApp.getState().doc?.paragraphs[0].text).toBe('AlphaPrime beta alpha.')
    expect(screen.getByText('2 / 2')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '关闭查找' }))
    await user.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => {
      const p1Input = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
      expect(p1Input.value).toBe('Alpha beta alpha.')
    })
  })

  it('全部替换可跨段落字面替换 $& 并支持一步撤销', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    await user.keyboard('{Control>}h{/Control}')
    await user.type(screen.getByRole('searchbox', { name: '查找正文' }), '关键词')
    expect(screen.getByText('1 / 2')).toBeTruthy()

    await user.type(screen.getByRole('textbox', { name: '替换为' }), '$&-新词')
    await user.click(screen.getByRole('button', { name: '全部替换' }))

    const docAfter = useApp.getState().doc!
    expect(docAfter.paragraphs[1].text).toBe('第二段没有英文，但包含$&-新词。')
    expect(docAfter.paragraphs[2].text).toBe('Alpha end with $&-新词 and alpha.')
    expect(screen.getByText('0 / 0')).toBeTruthy()
    expect(useApp.getState().toasts.some((t) => t.text === '已替换 2 处')).toBe(true)

    await user.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => {
      expect((screen.getByLabelText('第 2 段正文') as HTMLTextAreaElement).value).toBe(
        '第二段没有英文，但包含关键词。',
      )
      expect((screen.getByLabelText('第 3 段正文') as HTMLTextAreaElement).value).toBe(
        'Alpha end with 关键词 and alpha.',
      )
    })
  })

  it('只读模式下仍允许 Ctrl+F 查找跳转，但隐藏替换并拒绝 store 替换写入', async () => {
    const user = userEvent.setup()
    seedMultiParaEditor(true)
    render(<Editor />)

    await user.keyboard('{Control>}f{/Control}')
    expect(screen.queryByRole('textbox', { name: '替换为' })).toBeNull()
    expect(screen.queryByRole('button', { name: '展开替换' })).toBeNull()

    await user.type(screen.getByRole('searchbox', { name: '查找正文' }), '关键词')
    expect(screen.getByText('1 / 2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '下一处' }))
    expect(screen.getByText('2 / 2')).toBeTruthy()

    // 只读守卫：直接调用 store 替换动作也必须被拒绝且不改原文
    expect(
      useApp.getState().replaceMatch({ paragraphId: 'p2', paragraphIndex: 1, start: 10, end: 13 }, '改掉'),
    ).toBe(false)
    expect(useApp.getState().replaceAllMatches('关键词', '改掉')).toBe(0)
    expect(useApp.getState().doc?.paragraphs[1].text).toBe('第二段没有英文，但包含关键词。')
  })
})
