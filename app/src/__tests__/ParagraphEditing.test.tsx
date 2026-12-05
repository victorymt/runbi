// ============================================================
// 段落写作手感交互测试：方向键跨段、上下移动段落（Alt+↑/↓ & 按钮）、
// 快捷下方插段、自动上下文联动、当前段字数统计与只读守卫。
// ============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '../components/Editor'
import { useApp } from '../store'
import { seedState } from './helpers'

function seedThreeParagraphs(readOnly = false) {
  const doc = {
    id: 'doc-feel',
    title: '手感测试',
    paragraphs: [
      { id: 'p1', text: '第一段正文' },
      { id: 'p2', text: '第二段更长一些的正文' },
      { id: 'p3', text: '第三段结尾' },
    ],
    createdAt: 1000,
    updatedAt: 1000,
  }
  seedState({
    doc,
    docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 20 }],
    tabIds: [doc.id],
    activeParagraphId: 'p1',
    readOnly,
  })
  useApp.getState().rebuildAutoContext(0)
  return doc
}

describe('ParagraphBlock 写作手感增强', () => {
  beforeEach(() => {
    seedThreeParagraphs()
  })

  it('方向键在段首/段尾可跨段跳转，非折叠选区或段中位置不误跳', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    const p1El = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
    const p2El = screen.getByLabelText('第 2 段正文') as HTMLTextAreaElement

    // 段中按 ArrowRight / ArrowDown 不跳段
    p1El.focus()
    p1El.setSelectionRange(2, 2)
    await user.keyboard('{ArrowRight}')
    expect(useApp.getState().activeParagraphId).toBe('p1')
    p1El.setSelectionRange(2, 2)
    await user.keyboard('{ArrowDown}')
    expect(useApp.getState().activeParagraphId).toBe('p1')

    // 拖选非折叠选区（即使选到段尾）按 ArrowRight 不跳段
    p1El.setSelectionRange(1, p1El.value.length)
    await user.keyboard('{ArrowRight}')
    expect(useApp.getState().activeParagraphId).toBe('p1')

    // 段尾折叠光标按 ArrowDown 跳到下一段开头
    p1El.setSelectionRange(p1El.value.length, p1El.value.length)
    await user.keyboard('{ArrowDown}')
    expect(useApp.getState().activeParagraphId).toBe('p2')
    expect(document.activeElement).toBe(p2El)
    expect(p2El.selectionStart).toBe(0)

    // 段首折叠光标按 ArrowLeft 跳回上一段末尾
    p2El.setSelectionRange(0, 0)
    await user.keyboard('{ArrowLeft}')
    expect(useApp.getState().activeParagraphId).toBe('p1')
    expect(document.activeElement).toBe(p1El)
    expect(p1El.selectionStart).toBe(p1El.value.length)

    // p1 末尾按 ArrowRight 也能跳到 p2 开头
    p1El.setSelectionRange(p1El.value.length, p1El.value.length)
    await user.keyboard('{ArrowRight}')
    expect(useApp.getState().activeParagraphId).toBe('p2')
    expect(p2El.selectionStart).toBe(0)

    // p2 开头按 ArrowUp 回到 p1 末尾
    p2El.setSelectionRange(0, 0)
    await user.keyboard('{ArrowUp}')
    expect(useApp.getState().activeParagraphId).toBe('p1')
    expect(p1El.selectionStart).toBe(p1El.value.length)
  })

  it('显示当前段落字数统计，并在切换段落与编辑时实时更新', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    // 初始停在 p1（5 字）
    expect(screen.getByText('5 字')).toBeTruthy()
    expect(screen.getByText(/当前第 1 段 5 字/)).toBeTruthy()

    const p2El = screen.getByLabelText('第 2 段正文') as HTMLTextAreaElement
    await user.click(p2El)
    expect(screen.getByText('10 字')).toBeTruthy()
    expect(screen.getByText(/当前第 2 段 10 字/)).toBeTruthy()

    await user.type(p2El, '！')
    expect(screen.getByText('11 字')).toBeTruthy()
    expect(screen.getByText(/当前第 2 段 11 字/)).toBeTruthy()
  })

  it('支持通过按钮和 Alt+↑/↓ 上下移动段落，重建自动上下文并支持一步撤销', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    // 首段时上移禁用
    expect((screen.getByRole('button', { name: '上移本段' }) as HTMLButtonElement).disabled).toBe(true)

    // Alt+ArrowDown 把 p1 下移一位 → [p2, p1, p3]，焦点留在 p1 且重建相邻上下文
    const p1El = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
    p1El.focus()
    p1El.setSelectionRange(2, 2)
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')

    expect(useApp.getState().doc?.paragraphs.map((p) => p.id)).toEqual(['p2', 'p1', 'p3'])
    expect(document.activeElement).toBe(screen.getByLabelText('第 2 段正文'))
    const autoIdsAfterMove = useApp
      .getState()
      .contextCards.filter((c) => c.source === 'auto')
      .flatMap((c) => c.paragraphIds ?? [])
    expect(autoIdsAfterMove).toEqual(['p2', 'p3'])

    // 再点按钮「下移本段」把 p1 移到末位 → 末段下移按钮禁用
    await user.click(screen.getByRole('button', { name: '下移本段' }))
    expect(useApp.getState().doc?.paragraphs.map((p) => p.id)).toEqual(['p2', 'p3', 'p1'])
    expect((screen.getByRole('button', { name: '下移本段' }) as HTMLButtonElement).disabled).toBe(true)

    // 撤销退回上一步顺序，再撤销恢复初始顺序
    await user.click(screen.getByRole('button', { name: '撤销' }))
    expect(useApp.getState().doc?.paragraphs.map((p) => p.id)).toEqual(['p2', 'p1', 'p3'])
    await user.click(screen.getByRole('button', { name: '撤销' }))
    expect(useApp.getState().doc?.paragraphs.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
  })

  it('快捷按钮可在当前段下方插入空段并自动聚焦，一步撤销可还原', async () => {
    const user = userEvent.setup()
    render(<Editor />)

    await user.click(screen.getByRole('button', { name: '在下方插入段落' }))

    const paras = useApp.getState().doc!.paragraphs
    expect(paras).toHaveLength(4)
    expect(paras[1].text).toBe('')
    expect(useApp.getState().activeParagraphId).toBe(paras[1].id)
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('第 2 段正文'))
    })

    await user.click(screen.getByRole('button', { name: '撤销' }))
    expect(useApp.getState().doc!.paragraphs.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])
  })

  it('只读模式下仍可用方向键跨段，但隐藏移动/插段工具并拒绝结构修改', async () => {
    const user = userEvent.setup()
    seedThreeParagraphs(true)
    render(<Editor />)

    expect(screen.queryByRole('button', { name: '上移本段' })).toBeNull()
    expect(screen.queryByRole('button', { name: '下移本段' })).toBeNull()
    expect(screen.queryByRole('button', { name: '在下方插入段落' })).toBeNull()
    expect(screen.getByText('5 字')).toBeTruthy()

    const p1El = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
    p1El.focus()
    p1El.setSelectionRange(p1El.value.length, p1El.value.length)
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(useApp.getState().doc?.paragraphs.map((p) => p.id)).toEqual(['p1', 'p2', 'p3'])

    await user.keyboard('{ArrowDown}')
    expect(useApp.getState().activeParagraphId).toBe('p2')

    expect(useApp.getState().moveParagraphBy('p1', 1)).toBe(false)
    expect(useApp.getState().insertParagraphBelow('p1')).toBeNull()
  })

  it('回车切段后紧跟 WebView 配对 \\n 输入余震，不会误切成 3 段或残留换行', async () => {
    const user = userEvent.setup()
    const doc = {
      id: 'doc-enter-echo',
      title: '回车余震回归',
      paragraphs: [{ id: 'p1', text: 'hello' }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 5 }],
      tabIds: [doc.id],
      activeParagraphId: 'p1',
    })
    render(<Editor />)

    const p1El = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
    p1El.focus()
    p1El.setSelectionRange(p1El.value.length, p1El.value.length)
    await user.keyboard('{Enter}')

    expect(useApp.getState().doc?.paragraphs).toHaveLength(2)
    const p2El = screen.getByLabelText('第 2 段正文') as HTMLTextAreaElement
    expect(document.activeElement).toBe(p2El)

    // 模拟 WebView sendInputEvent('char', '\r') 紧接着打在刚获得焦点的第 2 段上
    fireEvent.change(p2El, { target: { value: '\n' } })
    fireEvent.blur(p2El)

    const paras = useApp.getState().doc!.paragraphs
    expect(paras).toHaveLength(2)
    expect(paras[0].text).toBe('hello')
    expect(paras[1].text).toBe('')
    expect(p2El.value).toBe('')
  })

  it('splitByNewline 在首段文本与拆出 parts[0] 相同时仍同步清理 DOM，失焦不会写回换行', () => {
    const doc = {
      id: 'doc-split-sync',
      title: '换行同步回归',
      paragraphs: [{ id: 'p1', text: 'hello' }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 5 }],
      tabIds: [doc.id],
      activeParagraphId: 'p1',
    })
    render(<Editor />)

    const p1El = screen.getByLabelText('第 1 段正文') as HTMLTextAreaElement
    p1El.focus()
    // 模拟粘贴 "hello\nworld" 到已有 "hello" 上：parts[0] === 'hello' === 原 para.text
    fireEvent.change(p1El, { target: { value: 'hello\nworld' } })
    fireEvent.blur(p1El)

    const paras = useApp.getState().doc!.paragraphs
    expect(paras.map((p) => p.text)).toEqual(['hello', 'world'])
    expect(p1El.value).toBe('hello')
  })
})
