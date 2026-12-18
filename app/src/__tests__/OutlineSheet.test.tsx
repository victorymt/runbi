// ============================================================
// 大纲面板的交互契约（阶段二）：空态 / 提取 / 行内改名 / 补要点 / 增删 / 采纳 / 恢复上一版 / 只读。
// 纯逻辑在 test-lib.mjs，store 行为在 outline.test.ts；这里只测「用户点的东西真的接上了」。
// ============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OutlineSheet } from '../components/OutlineSheet'
import { emptyOutline, OUTLINE_MAX_NODES, sourceSignature } from '../lib/outline'
import { useApp } from '../store'
import type { Doc, OutlineNode } from '../types'
import { makeParagraph } from '../lib/paragraphs'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()
const labels = () => state().outline.nodes.map((n) => n.title)

function docWith(texts: string[], title = '大纲面板测试'): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const node = (title: string, level = 1, paragraphIds: string[] = []): OutlineNode => ({
  id: `n-${title}`,
  title,
  level,
  paragraphIds,
})

/** 种一份大纲并打开面板 */
function openPanel(nodes: OutlineNode[], opts: { adopted?: boolean; previous?: boolean } = {}): Doc {
  const doc = docWith(['第一段', '第二段'])
  seedState({ doc, activeParagraphId: doc.paragraphs[0].id, sheet: 'outline' })
  useApp.setState({
    outline: {
      version: 1,
      nodes,
      sourceSig: sourceSignature(doc.paragraphs),
      extractedAt: Date.now(),
      adopted: opts.adopted ?? true,
      previous: opts.previous
        ? { nodes: [node('更早的一版')], sourceSig: '', extractedAt: 1, adopted: true }
        : undefined,
    },
  })
  return doc
}

describe('大纲面板（阶段二）', () => {
  beforeEach(() => {
    seedState()
  })

  it('空态显示提取入口和说明', () => {
    seedState({ doc: docWith(['第一段']), sheet: 'outline' })
    render(<OutlineSheet />)
    expect(screen.getByRole('dialog', { name: '大纲' })).toBeTruthy()
    expect(screen.getByText('还没有大纲')).toBeTruthy()
    expect(screen.getByRole('button', { name: '从当前正文提取大纲' })).toBeTruthy()
  })

  it('折叠章节不影响兄弟章，展开后恢复层级编号，方向键带子树排序', async () => {
    const user = userEvent.setup()
    openPanel([node('甲'), node('甲节', 2), node('乙'), node('乙节', 2)])
    render(<OutlineSheet />)
    await user.click(screen.getByRole('button', { name: '收起「甲」' }))
    expect(screen.queryByText('甲节')).toBeNull()
    expect(screen.getByText('乙节')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '展开全部' }))
    expect(screen.getByText('甲节')).toBeTruthy()
    expect(screen.getByText('1.1')).toBeTruthy()
    screen.getByRole('button', { name: '拖动「甲」调整同级顺序' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(labels()).toEqual(['乙', '乙节', '甲', '甲节'])
  })

  it('拖到折叠章下方时跨过隐藏的子树，并保留两章各自的子条目', () => {
    openPanel([node('甲'), node('甲节', 2), node('乙'), node('乙节一', 2), node('乙节二', 2)])
    render(<OutlineSheet />)
    fireEvent.click(screen.getByRole('button', { name: '收起「乙」' }))
    expect(screen.queryByText('乙节一')).toBeNull()
    const handle = screen.getByRole('button', { name: '拖动「甲」调整同级顺序' })
    const row = screen.getByRole('button', { name: '展开「乙」' }).closest('li')!
    // jsdom 不做布局，模拟指针落到乙的下半行。
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 40))
    const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => row })
    try {
      fireEvent.pointerDown(handle, { button: 0, pointerId: 1 })
      fireEvent.pointerUp(handle, { clientY: 135, pointerId: 1 })
      expect(labels()).toEqual(['乙', '乙节一', '乙节二', '甲', '甲节'])
    } finally {
      if (original) Object.defineProperty(document, 'elementFromPoint', original)
      else Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('空正文时提取按钮禁用并说明原因', () => {
    seedState({ doc: docWith(['   ']), sheet: 'outline' })
    render(<OutlineSheet />)
    const btn = screen.getByRole('button', { name: '从当前正文提取大纲' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    expect(btn.title).toContain('正文还是空的')
  })

  it('草稿态显示采纳入口，采纳后提示消失', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')], { adopted: false })
    render(<OutlineSheet />)

    expect(screen.getByText('草稿')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '采纳这份大纲' }))
    expect(state().outline.adopted).toBe(true)
    expect(screen.queryByText('草稿')).toBeNull()
  })

  it('点标题就地改名，回车提交', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「第一章」' }))
    const input = screen.getByLabelText('编辑「第一章」的标题') as HTMLInputElement
    expect(input.value).toBe('第一章')
    await user.clear(input)
    await user.type(input, '开篇{Enter}')

    expect(labels()).toEqual(['开篇', '第二章'])
    // 提交后回到展示态
    expect(screen.queryByLabelText('编辑「第一章」的标题')).toBeNull()
  })

  it('改名按 Esc 取消，不写入 store', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「第一章」' }))
    const input = screen.getByLabelText('编辑「第一章」的标题') as HTMLInputElement
    await user.clear(input)
    await user.type(input, '不该保存{Escape}')

    expect(labels()).toEqual(['第一章'])
  })

  it('标题改成空白时拒绝提交（标题是大纲的唯一必需内容）', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「第一章」' }))
    const input = screen.getByLabelText('编辑「第一章」的标题') as HTMLInputElement
    await user.clear(input)
    await user.tab() // 失焦提交

    expect(labels()).toEqual(['第一章'])
  })

  it('点 ✎ 补要点，失焦保存并显示在条目下', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '给「第一章」加要点' }))
    const textarea = screen.getByLabelText('编辑「第一章」的要点') as HTMLTextAreaElement
    await user.type(textarea, '交代人物与场景')
    await user.tab()

    expect(state().outline.nodes[0].note).toBe('交代人物与场景')
    expect(screen.getByText('交代人物与场景')).toBeTruthy()
  })

  it('行尾 ＋ 在它后面插入同级条目', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '在「第一章」后加一条' }))
    expect(state().outline.nodes).toHaveLength(3)
    expect(labels()[1]).toBe('新条目')
    // 新条目直接进入编辑态（少一次点击）
    expect(screen.getByLabelText('编辑「新条目」的标题')).toBeTruthy()
  })

  it('底部「添加条目」追加到末尾', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '＋ 添加条目' }))
    expect(labels()).toEqual(['第一章', '新条目'])
    // 与行尾 ＋ 一致：新增后直接进入编辑，少一次点击
    expect(screen.getByLabelText('编辑「新条目」的标题')).toBeTruthy()
  })

  it('删除条目需要确认，且不连带删正文', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const doc = openPanel([node('第一章', 1, ['p1']), node('第二章')])
    const beforeTexts = state().doc!.paragraphs.map((p) => p.text)
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '删除「第一章」' }))
    expect(labels()).toEqual(['第二章'])
    expect(state().doc?.paragraphs.map((p) => p.text)).toEqual(beforeTexts)
    expect(doc.id).toBe(state().doc?.id)
    vi.restoreAllMocks()
  })

  it('删除带子条目的节点时，确认文案说明会连带删几个', async () => {
    const user = userEvent.setup()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    openPanel([node('第一章'), node('第一节', 2), node('第二节', 2)])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '删除「第一章」' }))
    expect(confirmSpy).toHaveBeenCalled()
    expect(confirmSpy.mock.calls[0][0]).toContain('2 个子条目')
    // 取消后不删
    expect(labels()).toEqual(['第一章', '第一节', '第二节'])
    vi.restoreAllMocks()
  })

  it('清空整份大纲需要确认，且不动正文', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    openPanel([node('第一章'), node('第二章')])
    const beforeTexts = state().doc!.paragraphs.map((p) => p.text)
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '清空' }))
    expect(state().outline.nodes).toHaveLength(0)
    expect(state().doc?.paragraphs.map((p) => p.text)).toEqual(beforeTexts)
    vi.restoreAllMocks()
  })

  it('清空之后仍然能「恢复上一版」（不能把入口一起藏起来）', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    openPanel([node('第一章'), node('第二章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '清空' }))
    expect(state().outline.nodes).toHaveLength(0)
    // 清空把旧节点存进了 previous：按钮必须还在，否则承诺的「找回」不可达
    expect(state().outline.previous).toBeTruthy()
    const restore = screen.getByRole('button', { name: '恢复上一版' }) as HTMLButtonElement
    expect(restore.disabled).toBe(false)

    await user.click(restore)
    expect(labels()).toEqual(['第一章', '第二章'])
    vi.restoreAllMocks()
  })

  it('空大纲也能手动添加条目', async () => {
    const user = userEvent.setup()
    seedState({ doc: docWith(['第一段']), sheet: 'outline' })
    render(<OutlineSheet />)

    expect(state().outline.nodes).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: '＋ 添加条目' }))
    expect(labels()).toEqual(['新条目'])
  })

  it('行内编辑按 Esc 只取消编辑，不会连带关掉面板', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「第一章」' }))
    const input = screen.getByLabelText('编辑「第一章」的标题') as HTMLInputElement
    input.focus()
    await user.keyboard('{Escape}')

    // 编辑态退出，但面板必须还开着
    expect(screen.queryByLabelText('编辑「第一章」的标题')).toBeNull()
    expect(state().sheet).toBe('outline')
    expect(screen.getByRole('dialog', { name: '大纲' })).toBeTruthy()
    expect(labels()).toEqual(['第一章'])
  })

  it('要点编辑按 Esc 也只取消编辑，不会连带关掉面板', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '给「第一章」加要点' }))
    const textarea = screen.getByLabelText('编辑「第一章」的要点') as HTMLTextAreaElement
    textarea.focus()
    await user.type(textarea, '写了一半')
    await user.keyboard('{Escape}')

    expect(screen.queryByLabelText('编辑「第一章」的要点')).toBeNull()
    expect(state().sheet).toBe('outline')
    expect(state().outline.nodes[0].note).toBeUndefined()
  })

  it('大纲为空时「清空」按钮禁用', () => {
    seedState({ doc: docWith(['第一段']), sheet: 'outline' })
    render(<OutlineSheet />)
    expect((screen.getByRole('button', { name: '清空' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('清空后空态文案指向「恢复上一版」', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    openPanel([node('第一章')])
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '清空' }))
    expect(screen.getByText('大纲已清空')).toBeTruthy()
    // 文案要指向按钮，否则用户不知道内容还能找回
    expect(document.querySelector('.empty-hint')?.textContent).toContain('恢复上一版')
    vi.restoreAllMocks()
  })

  it('只读 + 已清空时，空态文案不指引禁用的按钮', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    openPanel([node('第一章')])
    const { rerender } = render(<OutlineSheet />)
    await user.click(screen.getByRole('button', { name: '清空' }))

    act(() => useApp.setState({ readOnly: true }))
    rerender(<OutlineSheet />)

    const restore = screen.getByRole('button', { name: '恢复上一版' }) as HTMLButtonElement
    expect(restore.disabled).toBe(true)
    // 提示不能叫用户去点一个灰掉的按钮
    const hint = document.querySelector('.empty-hint')?.textContent ?? ''
    expect(hint).toContain('退出只读')
    expect(hint).not.toContain('点下面的')
    vi.restoreAllMocks()
  })

  it('「恢复上一版」在有快照时可点，恢复后不再保留更早版本', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章')], { previous: true })
    render(<OutlineSheet />)

    const restore = screen.getByRole('button', { name: '恢复上一版' }) as HTMLButtonElement
    expect(restore.disabled).toBe(false)
    await user.click(restore)
    expect(labels()).toEqual(['更早的一版'])
    expect(state().outline.previous).toBeUndefined()
  })

  it('没有上一版时「恢复上一版」禁用', () => {
    openPanel([node('第一章')])
    render(<OutlineSheet />)
    expect((screen.getByRole('button', { name: '恢复上一版' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('正文改过之后提示可能过期', () => {
    const doc = openPanel([node('第一章', 1, [])])
    render(<OutlineSheet />)
    expect(screen.queryByText('正文已修改')).toBeNull()

    // 正文是 store 里的数据，改完要让 React 重渲染一次
    act(() => state().setParagraphText(doc.paragraphs[0].id, '改动很大的一段新文字'))
    expect(screen.getByText('正文已修改')).toBeTruthy()
  })

  it('只读模式下不能改名 / 增删 / 提取', () => {
    openPanel([node('第一章')])
    useApp.setState({ readOnly: true })
    render(<OutlineSheet />)

    expect((screen.getByRole('button', { name: '编辑「第一章」' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '在「第一章」后加一条' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '删除「第一章」' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '＋ 添加条目' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '清空' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('当前条目定位展开子树，重提预览可放弃也可应用', async () => {
    const user = userEvent.setup()
    const doc = openPanel([])
    const id = doc.paragraphs[0].id
    const base = { ...state().outline, nodes: [node('原章', 1, [id]), node('一节', 2, [id])] }
    useApp.setState({ outline: base, settings: { ...state().settings, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: '{"nodes":[{"title":"新章","paragraphs":[1]}]}' } }] }),
    )
    try {
      render(<OutlineSheet />)
      await user.click(screen.getByRole('button', { name: '收起全部' }))
      await user.click(screen.getByRole('button', { name: '当前条目' }))
      expect(screen.getByText('一节').closest('li')?.getAttribute('aria-current')).toBe('location')
      await user.click(screen.getByRole('button', { name: '仅重提当前章' }))
      expect(await screen.findByText(/仅替换「原章」/)).toBeTruthy()
      expect(screen.getByText('原名「原章」')).toBeTruthy()
      expect(screen.getByText('将删除「一节」')).toBeTruthy()
      await user.click(screen.getByRole('button', { name: '放弃预览' }))
      expect(state().outline).toBe(base)
      await user.click(screen.getByRole('button', { name: '按正文重新提取' }))
      await user.click(await screen.findByRole('button', { name: '应用提取结果' }))
      expect(labels()).toEqual(['新章'])
      expect(state().outline.adopted).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('提取前区分配置缺失、窗口不足和章节额度不足，避免误报请求次数', () => {
    const doc = docWith(['甲'.repeat(12000), '乙'.repeat(12000), '尾章'])
    const ids = doc.paragraphs.map((p) => p.id)
    seedState({ doc, activeParagraphId: ids[0], sheet: 'outline' })
    const settings = { ...state().settings, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 64000 }
    useApp.setState({ settings: { ...settings, apiKey: '' } })
    render(<OutlineSheet />)
    expect(screen.getByText(/还没有配置 AI 接口/)).toBeTruthy()
    expect(screen.queryByText(/预计发送/)).toBeNull()
    act(() => useApp.setState({ settings: { ...settings, contextWindow: 4000, maxTokens: 4000 } }))
    expect(screen.getByText(/提取大纲的上下文不足/)).toBeTruthy()
    expect(screen.queryByText(/预计发送/)).toBeNull()
    const others = Array.from({ length: OUTLINE_MAX_NODES - 1 }, (_, i) => node('其他' + i, 1, [ids[2]]))
    act(() => useApp.setState({ settings, outline: { ...state().outline, nodes: [node('本章', 1, ids.slice(0, 2)), ...others] } }))
    expect(screen.getByText(/全文提取预计发送 2 次.*本章最多可容纳 1 个/)).toBeTruthy()
    expect(screen.queryByText(/仅重提当前章预计发送/)).toBeNull()
  })

  it('发送前说明全文与当前章请求数和分批层级，实际次数一致', async () => {
    const user = userEvent.setup()
    const doc = docWith(['甲'.repeat(12000), '乙'.repeat(12000), '丙'.repeat(12000)])
    const ids = doc.paragraphs.map((p) => p.id)
    seedState({ doc, sheet: 'outline', activeParagraphId: ids[0] })
    useApp.setState({
      settings: { ...state().settings, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 64000 },
      outline: { ...state().outline, nodes: [node('原章', 1, ids.slice(0, 2)), node('尾章', 1, [ids[2]])] },
    })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: '{"nodes":[{"title":"新章","paragraphs":[1]}]}' } }] }),
    )
    try {
      render(<OutlineSheet />)
      expect(screen.getByText(/全文提取预计发送 3 次.*仅重提当前章预计发送 2 次.*同一章可能拆成多个一级条目/)).toBeTruthy()
      expect(spy).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: '仅重提当前章' }))
      expect(await screen.findByText(/仅替换「原章」/)).toBeTruthy()
      expect(spy).toHaveBeenCalledTimes(2)
      expect(labels()).toEqual(['原章', '尾章'])
    } finally {
      spy.mockRestore()
    }
  })

  it('取消提取会中止在途请求并清除进度', async () => {
    const user = userEvent.setup()
    openPanel([node('旧章')])
    useApp.setState({ settings: { ...state().settings, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    }))
    try {
      render(<OutlineSheet />)
      await user.click(screen.getByRole('button', { name: '按正文重新提取' }))
      expect(screen.getByText('提取中 1/1')).toBeTruthy()
      await user.click(screen.getByRole('button', { name: '取消提取' }))
      expect(spy.mock.calls[0][1]?.signal?.aborted).toBe(true)
      expect(state().outlineProgress).toBeNull()
      expect(state().toasts).toEqual([])
      expect(labels()).toEqual(['旧章'])
    } finally {
      spy.mockRestore()
    }
  })

  it('点提取按钮会调用 store 的提取动作', async () => {
    const user = userEvent.setup()
    seedState({ doc: docWith(['第一段']), sheet: 'outline' })
    const extractSpy = vi.fn().mockResolvedValue(false)
    const original = state().extractDocOutline
    useApp.setState({ extractDocOutline: extractSpy })
    render(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '从当前正文提取大纲' }))
    act(() => useApp.setState({ extractDocOutline: original }))
    expect(extractSpy).toHaveBeenCalledTimes(1)
  })

  it('提取中按钮显示进行态且不可重复点', () => {
    seedState({ doc: docWith(['第一段']), sheet: 'outline' })
    useApp.setState({ outlineLoading: true })
    render(<OutlineSheet />)

    const btn = screen.getByRole('button', { name: /提取中/ }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('层级用缩进表达（data-level 与 --outline-indent 变量）', () => {
    openPanel([node('第一章', 1), node('第一节', 2), node('第一条', 3)])
    render(<OutlineSheet />)

    const rows = document.querySelectorAll('.outline-row')
    expect(rows).toHaveLength(3)
    expect(rows[0].getAttribute('data-level')).toBe('1')
    expect(rows[1].getAttribute('data-level')).toBe('2')
    expect(rows[2].getAttribute('data-level')).toBe('3')
    // 缩进值写在 CSS 变量里（样式侧 padding-left 与拖拽热区共用），逐级递增
    const indent = (el: Element) =>
      Number.parseFloat((el as HTMLElement).style.getPropertyValue('--outline-indent')) || 0
    expect(indent(rows[0])).toBe(0)
    expect(indent(rows[1])).toBeGreaterThan(indent(rows[0]))
    expect(indent(rows[2])).toBeGreaterThan(indent(rows[1]))
  })

  it('升降级按钮改层级（← 升级 / → 降级）', async () => {
    const user = userEvent.setup()
    openPanel([node('第一章'), node('第二章'), node('第三章')])
    render(<OutlineSheet />)

    // 第二章降一级：前面有第一章（1 级）可当父级。第三章不受影响，仍是 1 级
    await user.click(screen.getByRole('button', { name: '把「第二章」降一级' }))
    expect(state().outline.nodes.map((n) => n.level)).toEqual([1, 2, 1])

    // 再升回来
    await user.click(screen.getByRole('button', { name: '把「第二章」升一级' }))
    expect(state().outline.nodes.map((n) => n.level)).toEqual([1, 1, 1])
  })

  it('升降级按钮在两个方向上都有边界：一级不能再升、三级不能再降', () => {
    openPanel([node('第一章'), node('第一节', 2), node('第一条', 3)])
    render(<OutlineSheet />)

    expect((screen.getByRole('button', { name: '把「第一章」升一级' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '把「第一条」降一级' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('没有前置同级可当父级时降级按钮禁用', () => {
    openPanel([node('孤立条目', 1), node('另一个孤立条目', 1)])
    render(<OutlineSheet />)
    // 前面有 1 级节点……所以这两个其实互为父级候选，改用真正孤立的场景
    expect((screen.getByRole('button', { name: '把「孤立条目」降一级' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('子树会超出层级上限时降级按钮置灰（不能可点却没反应）', () => {
    // A(1) B(2) C(2) D(3)：C 带着 3 级子节点 D，降级会让 D 变成 4 级
    openPanel([node('A', 1), node('B', 2), node('C', 2), node('D', 3)])
    render(<OutlineSheet />)

    const down = screen.getByRole('button', { name: '把「C」降一级' }) as HTMLButtonElement
    expect(down.disabled).toBe(true)
  })

  it('只读模式下拖拽手柄提示的是只读，而不是「无需排序」', () => {
    openPanel([node('第一章'), node('第二章')])
    useApp.setState({ readOnly: true })
    render(<OutlineSheet />)

    const handle = screen.getByRole('button', { name: '拖动「第一章」调整同级顺序' }) as HTMLButtonElement
    expect(handle.disabled).toBe(true)
    expect(handle.title).toContain('只读')
    expect(handle.title).not.toContain('无需排序')
  })

  it('只读模式下升降级与拖拽都被禁用', () => {
    openPanel([node('第一章'), node('第二章')])
    useApp.setState({ readOnly: true })
    render(<OutlineSheet />)

    expect((screen.getByRole('button', { name: '把「第一章」降一级' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '拖动「第一章」调整同级顺序' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('同级只有自己时拖拽手柄禁用', () => {
    openPanel([node('第一章'), node('第一节', 2)])
    render(<OutlineSheet />)
    // 一级只有「第一章」一个；二级也只有「第一节」一个
    expect((screen.getByRole('button', { name: '拖动「第一章」调整同级顺序' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '拖动「第一节」调整同级顺序' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('待同步节点可以直接「已同步」，标记随之消失', async () => {
    const user = userEvent.setup()
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, sheet: 'outline' })
    useApp.setState({
      outline: {
        version: 1,
        nodes: [{ id: 'n甲', title: '第一章', level: 1, paragraphIds: [doc.paragraphs[0].id], editedAt: 5000 }],
        sourceSig: sourceSignature(doc.paragraphs),
        extractedAt: 1000,
        adopted: true,
      },
    })
    render(<OutlineSheet />)

    expect(screen.getByText('待同步')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '已同步' }))
    expect(state().outline.nodes[0].editedAt).toBeUndefined()
    expect(screen.queryByText('待同步')).toBeNull()
  })

  it('条目上显示正文段落范围，点一下定位过去', async () => {
    const user = userEvent.setup()
    const doc = docWith(['甲段', '乙段', '丙段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, sheet: 'outline' })
    useApp.setState({
      outline: {
        version: 1,
        nodes: [
          { id: 'n-第一章', title: '第一章', level: 1, paragraphIds: [doc.paragraphs[0].id, doc.paragraphs[1].id] },
          { id: 'n-第二章', title: '第二章', level: 1, paragraphIds: [doc.paragraphs[2].id] },
        ],
        sourceSig: sourceSignature(doc.paragraphs),
        extractedAt: Date.now(),
        adopted: true,
      },
    })
    render(<OutlineSheet />)

    expect(screen.getByRole('button', { name: '跳到「第一章」覆盖的第 1–2 段' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '跳到「第二章」覆盖的第 3 段' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '跳到「第一章」覆盖的第 1–2 段' }))
    // 定位要收起面板，否则手机上根本看不到正文
    expect(state().sheet).toBeNull()
    expect(state().locatedRange).toEqual({ from: 1, to: 2 })
  })

  it('没有映射到段落的条目显示「0 段」而不是可点的范围', () => {
    openPanel([node('第一章'), node('第二章')])
    render(<OutlineSheet />)
    expect(screen.getAllByText('0 段')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /跳到/ })).toBeNull()
  })

  it('未写正文的条目显示「尚无正文」标记', () => {
    openPanel([node('正文已删', 1, ['gone']), node('还没写', 1, [])])
    render(<OutlineSheet />)
    expect(screen.getAllByText('尚无正文')).toHaveLength(2)
  })

  it('面板收起时清掉行内编辑态（下次打开是干净的面板）', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<OutlineSheet />)
    openPanel([node('第一章')])
    rerender(<OutlineSheet />)

    await user.click(screen.getByRole('button', { name: '编辑「第一章」' }))
    expect(screen.getByLabelText('编辑「第一章」的标题')).toBeTruthy()

    useApp.setState({ sheet: null })
    rerender(<OutlineSheet />)
    useApp.setState({ sheet: 'outline' })
    rerender(<OutlineSheet />)
    expect(screen.queryByLabelText('编辑「第一章」的标题')).toBeNull()
  })
})
