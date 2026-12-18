// ============================================================
// 上下文面板的交互契约：备注编辑、手动卡片排序/停用、自动卡误触保护、恢复自动上下文。
// 持久化本身在 context.test.ts 里测；这里只测「用户点的东西真的接上了」。
// ============================================================

import { act, render, screen } from '@testing-library/react'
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

  it('固定模式移除手动卡时提示相邻段落仍可能自动加入', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [userParaCardOf(doc, 1)])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ContextSheet />)
    await user.click(screen.getByRole('button', { name: '删除「第 2 段」' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/第 2 段.*相邻段落仍可能自动加入/))
    expect(state().autoExcluded).toEqual([])
    act(() => state().rebuildAutoContext(0))
    expect(state().contextCards.some((c) => c.source === 'auto' && c.paragraphIds?.includes(doc.paragraphs[1].id))).toBe(true)
  })

  it('移除手动段落前说明排除范围，取消后仍保留，切到固定模式可恢复', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [userParaCardOf(doc, 1)])
    state().updateSettings({ smartWindow: { enabled: true, before: 1200, after: 500, stopAtChapter: true } })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    render(<ContextSheet />)
    const remove = screen.getByRole('button', { name: '删除「第 2 段」' })
    await user.click(remove)
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/第 2 段.*本文档.*恢复自动上下文/))
    expect(state().autoExcluded).toEqual([])
    expect(state().contextCards.some((c) => c.source === 'user')).toBe(true)
    await user.click(remove)
    act(() => state().updateSettings({ smartWindow: { enabled: false, before: 1200, after: 500, stopAtChapter: true } }))
    expect(state().contextCards.flatMap((c) => c.paragraphIds)).not.toContain(doc.paragraphs[1].id)
    await user.click(screen.getByRole('button', { name: /恢复自动上下文/ }))
    expect(state().contextCards.flatMap((c) => c.paragraphIds)).toContain(doc.paragraphs[1].id)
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

  it('没有大纲时「加入大纲」不可用，并能跳去提取', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [])
    render(<ContextSheet />)

    const btn = screen.getByRole('button', { name: '还没有大纲' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: '去提取大纲' }))
    expect(state().sheet).toBe('outline')
  })

  it('有大纲时可以加入，加入后卡片显示大纲层级文本', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [])
    useApp.setState({
      outline: {
        version: 1,
        nodes: [
          { id: 'o1', title: '第一章 深夜', level: 1, paragraphIds: [] },
          { id: 'o2', title: '豆浆摊', level: 2, paragraphIds: [] },
        ],
        sourceSig: '',
        extractedAt: Date.now(),
        adopted: true,
      },
    })
    render(<ContextSheet />)

    await user.click(screen.getByRole('button', { name: '＋ 加入大纲' }))
    expect(state().contextCards.filter((c) => c.kind === 'outline')).toHaveLength(1)
    // 再点一次不该堆出第二张：卡片只存引用，重复添加没有意义
    expect(state().addOutlineToContext()).toBe(false)
    expect(state().contextCards.filter((c) => c.kind === 'outline')).toHaveLength(1)
    // 预览显示的就是会真正注入的内容（层级编号）
    expect(screen.getByText(/1 第一章 深夜/)).toBeTruthy()
  })

  it('大纲卡片只存引用：改完大纲预览立刻跟着变', () => {
    const doc = makeCtxDoc()
    openSheet(doc, [{ id: 'ol', kind: 'outline', label: '大纲', source: 'user', enabled: true }])
    useApp.setState({
      outline: {
        version: 1,
        nodes: [{ id: 'o1', title: '旧标题', level: 1, paragraphIds: [] }],
        sourceSig: '',
        extractedAt: Date.now(),
        adopted: true,
      },
    })
    const { rerender } = render(<ContextSheet />)
    expect(screen.getByText(/旧标题/)).toBeTruthy()

    useApp.setState({
      outline: {
        version: 1,
        nodes: [{ id: 'o1', title: '新标题', level: 1, paragraphIds: [] }],
        sourceSig: '',
        extractedAt: Date.now(),
        adopted: true,
      },
    })
    rerender(<ContextSheet />)
    expect(screen.getByText(/新标题/)).toBeTruthy()
    expect(screen.queryByText(/旧标题/)).toBeNull()
  })

  it('预算条把大纲计入上下文段（不是目标段落）', () => {
    const doc = makeCtxDoc()
    openSheet(doc, [])
    const { rerender } = render(<ContextSheet />)
    const readContext = () => {
      const el = [...document.querySelectorAll('.sheet--open span')].find((n) =>
        (n.textContent ?? '').trim().startsWith('上下文 '),
      )
      return Number.parseInt((el?.textContent ?? '').replace(/[^0-9]/g, ''), 10)
    }
    const before = readContext()

    useApp.setState({
      outline: {
        version: 1,
        nodes: [
          { id: 'o1', title: '第一章 一段比较长的标题用来占住 token', level: 1, paragraphIds: [] },
          { id: 'o2', title: '第一节 另一段同样很长的标题占住更多 token', level: 2, paragraphIds: [] },
        ],
        sourceSig: '',
        extractedAt: Date.now(),
        adopted: true,
      },
      contextCards: [{ id: 'ol', kind: 'outline', label: '大纲', source: 'user', enabled: true }],
    })
    rerender(<ContextSheet />)

    const after = readContext()
    expect(after).toBeGreaterThan(before)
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

  it('扣除目标段后只剩空白时，卡片统一提示目标段已单独发送', () => {
    const doc = makeCtxDoc()
    doc.paragraphs[1].text = '  '
    openSheet(doc, [{ ...userParaCardOf(doc, 1), paragraphIds: doc.paragraphs.slice(0, 2).map((p) => p.id) }])
    render(<ContextSheet />)
    expect(screen.getByText('已作为目标段')).toBeTruthy()
    expect(screen.getByText('目标段单独发送')).toBeTruthy()
    expect(screen.getByText('0 字')).toBeTruthy()
  })

  it('预览默认跟随动作顺序，多段卡片统计扣除已作为目标的段落', () => {
    const doc = makeCtxDoc()
    openSheet(doc, [{ ...userParaCardOf(doc, 1), paragraphIds: doc.paragraphs.slice(0, 2).map((p) => p.id) }])
    const settings = state().settings
    const actions = settings.actions.slice().reverse()
    useApp.setState({ settings: { ...settings, actions } })
    render(<ContextSheet />)
    expect((screen.getByLabelText('预览动作') as HTMLSelectElement).value).toBe(actions[0].id)
    expect(screen.getByText('已扣除目标段')).toBeTruthy()
    expect(screen.getByText('3 字')).toBeTruthy()
    expect(screen.getByText('≈ 3 tok')).toBeTruthy()
    expect(screen.getByText('第二段')).toBeTruthy()
  })

  it('卡片仍可逐段停用，预览随缺口在连续后文与参考资料之间切换', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [autoCardOf(doc, 2), userParaCardOf(doc, 1)])
    render(<ContextSheet />)
    await user.click(screen.getByText(/预览本次将发送的提示词/))
    const preview = () => document.querySelector('.prompt-preview')?.textContent ?? ''
    expect(preview()).toContain('【目标段落】\n第一段\n\n【后文】（仅供参考，不要重写或重复后文）\n第二段\n\n第三段')
    expect(preview()).not.toContain('后文 · 第 3 段')
    await user.click(screen.getByRole('button', { name: /第 2 段，已启用/ }))
    expect(preview()).not.toContain('第二段')
    expect(preview()).not.toContain('【后文】')
    expect(preview()).toContain('【参考资料】')
    expect(preview()).toContain('第三段')
    await user.click(screen.getByRole('button', { name: /第 2 段，已停用/ }))
    expect(preview()).not.toContain('【参考资料】')
    expect(preview()).toContain('【后文】（仅供参考，不要重写或重复后文）\n第二段\n\n第三段')
  })

  it('切换预览动作时同步切换预算与正文，FIM 不发送备注，移除后文立即生效', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [autoCardOf(doc, 1), noteCard()])
    useApp.setState({
      settings: {
        ...state().settings,
        fim: { enabled: true, endpoint: 'https://model.test/completions', model: 'test' },
      },
    })
    render(<ContextSheet />)
    const selector = screen.getByRole('combobox', { name: '预览动作' })
    await user.click(screen.getByText(/预览本次将发送的提示词/))
    const preview = () => document.querySelector('.prompt-preview')?.textContent ?? ''
    expect(preview()).toContain('主角是女性')
    await user.selectOptions(selector, 'continue')
    expect(screen.getByText(/FIM 补全 · 裁剪前估算/)).toBeTruthy()
    expect(preview()).toContain('【FIM 后文】\n第二段')
    expect(preview()).not.toContain('第三段')
    expect(preview()).not.toContain('主角是女性')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: '删除「后文 · 第 2 段」' }))
    expect(preview()).not.toContain('第二段')
    await user.selectOptions(selector, 'rewrite')
    expect(screen.getByText(/普通对话 · 裁剪前估算/)).toBeTruthy()
    expect(preview()).toContain('改写【目标段落】')
    expect(preview()).toContain('主角是女性')
    expect(preview()).not.toContain('第二段')
  })

  it('展开「预览本次将发送的提示词」后实时展示完整 prompt 与复制按钮', async () => {
    const user = userEvent.setup()
    const doc = makeCtxDoc()
    openSheet(doc, [noteCard({ text: '主角叫林深，性格克制' })])
    const { rerender } = render(<ContextSheet />)

    // 默认收起时不渲染预览内容
    expect(screen.queryByRole('button', { name: '复制提示词' })).toBeNull()

    await user.click(screen.getByText('预览本次将发送的提示词（润色）'))
    expect(screen.getByRole('button', { name: '复制提示词' })).toBeTruthy()
    const pre = document.querySelector('.prompt-preview')
    expect(pre?.textContent ?? '').toContain('主角叫林深，性格克制')
    expect(pre?.textContent ?? '').toContain('第一段')

    // 关闭面板再重开后，预览默认自动收起（关闭期间不在后台保留展开态）
    useApp.setState({ sheet: null })
    rerender(<ContextSheet />)
    useApp.setState({ sheet: 'context' })
    rerender(<ContextSheet />)
    expect(screen.queryByRole('button', { name: '复制提示词' })).toBeNull()
  })
})
