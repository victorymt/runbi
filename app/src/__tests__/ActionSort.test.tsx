// ============================================================
// 动作列表排序模式的界面契约：
// - 排序模式下才出现拖拽手柄；编辑/删除入口收起（避免拖动中误删）
// - 手柄的键盘等价路径（↑/↓ 单步、Home/End 两端）
// - 只有一个动作时排序按钮禁用
// - 「恢复默认排序」的禁用态与点击效果
// 拖拽手势本身（pointer 事件）在浏览器里测，这里覆盖可点/可键盘的部分。
// ============================================================

import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionEditorSheet } from '../components/ActionEditorSheet'
import { createAction } from '../lib/actions'
import { useApp } from '../store'
import { seedState } from './helpers'

const state = () => useApp.getState()
const labels = () => state().settings.actions.map((a) => a.label)

function openEditor(): void {
  seedState({ sheet: 'actions' })
}

describe('动作排序模式', () => {
  beforeEach(() => {
    openEditor()
  })

  it('默认不是排序模式：没有手柄，编辑/删除入口在', () => {
    render(<ActionEditorSheet />)
    expect(screen.queryByLabelText(/拖动《/)).toBeNull()
    expect(screen.getByRole('button', { name: '编辑动作《润色》' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '排序' })).toBeTruthy()
  })

  it('进入排序模式后出现拖拽手柄，编辑与删除入口收起', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))

    expect(screen.getByRole('button', { name: /拖动《润色》调整顺序/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '编辑动作《润色》' })).toBeNull()
    expect(screen.queryByRole('button', { name: '删除动作《润色》' })).toBeNull()
    // 排序模式里也提示了删除暂时不可用
    expect(screen.getByText(/排序模式下暂不提供删除/)).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '完成排序' }))
    expect(screen.getByRole('button', { name: '编辑动作《润色》' })).toBeTruthy()
  })

  it('手柄的 ↑/↓ 移动一格，Home/End 移到两端（键盘等价路径）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))

    const handle = screen.getByRole('button', { name: /拖动《改写》调整顺序/ })
    handle.focus()
    await user.keyboard('{ArrowUp}')
    expect(labels().slice(0, 3)).toEqual(['改写', '润色', '续写'])

    await user.keyboard('{ArrowDown}')
    expect(labels().slice(0, 3)).toEqual(['润色', '改写', '续写'])

    await user.keyboard('{Home}')
    expect(labels()[0]).toBe('改写')
    await user.keyboard('{End}')
    expect(labels()[labels().length - 1]).toBe('改写')
  })

  it('只有一个动作时排序按钮禁用（没有可排的东西）', () => {
    seedState({ sheet: 'actions', settings: { ...state().settings, actions: [createAction({ id: 'only', label: '唯一', instruction: 'x' })] } })
    render(<ActionEditorSheet />)
    const sortBtn = screen.getByRole('button', { name: '排序' }) as HTMLButtonElement
    expect(sortBtn.disabled).toBe(true)
    expect(sortBtn.title).toContain('只有一个动作')
  })

  it('「恢复默认排序」在已是默认顺序时禁用，打乱后可点并生效', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    const reset = screen.getByRole('button', { name: '恢复默认排序' }) as HTMLButtonElement
    expect(reset.disabled).toBe(true)

    // 打乱顺序
    state().moveAction('shorten', 0)
    expect(labels()[0]).toBe('缩写')
    await user.click(screen.getByRole('button', { name: '恢复默认排序' }))
    expect(labels()).toEqual(['润色', '改写', '续写', '扩写', '缩写'])
  })

  it('排序模式下「恢复默认排序」也被禁用（先完成排序）', async () => {
    const user = userEvent.setup()
    state().moveAction('shorten', 0)
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))
    expect((screen.getByRole('button', { name: '恢复默认排序' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '恢复默认' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('内置与自定义动作在同一列表里，排序交互一致', async () => {
    const user = userEvent.setup()
    state().saveAction(createAction({ id: 'act-mine', label: '客户版', instruction: '改成客户能看懂的说法' }))
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))

    // 自定义动作同样有手柄，且能移到最前
    const mine = screen.getByRole('button', { name: /拖动《客户版》调整顺序/ })
    mine.focus()
    await user.keyboard('{Home}')
    expect(labels()[0]).toBe('客户版')
    // 内置动作的手柄也还在
    expect(screen.getByRole('button', { name: /拖动《润色》调整顺序/ })).toBeTruthy()
  })

  it('排序模式中动作降到 1 个时，「完成排序」仍可点（不能把用户卡在排序模式）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))
    // 外部把动作删到只剩一个（面板内删除入口在排序模式下是收起的）
    act(() => {
      useApp.setState({
        settings: { ...state().settings, actions: [createAction({ id: 'only', label: '唯一', instruction: 'x' })] },
      })
    })
    const done = screen.getByRole('button', { name: '完成排序' }) as HTMLButtonElement
    expect(done.disabled).toBe(false)
    await user.click(done)
    expect(screen.getByRole('button', { name: '排序' })).toBeTruthy()
  })

  it('拖动中按 Esc 只取消拖动，不会连面板一起关掉', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))

    // 模拟一次进行中的拖动（jsdom 里 elementFromPoint 不存在，用 pointerdown 起手即可）
    const handle = screen.getByRole('button', { name: /拖动《润色》调整顺序/ })
    fireEvent.pointerDown(handle, { clientY: 10, clientX: 0, button: 0, pointerId: 1 })
    expect(document.querySelector('.action-row--dragging')).not.toBeNull()

    // Esc：拖动被取消（无残留拖动态），但 sheet 仍然打开、仍在排序模式
    await user.keyboard('{Escape}')
    expect(document.querySelector('.action-row--dragging')).toBeNull()
    expect(state().sheet).toBe('actions')
    expect(screen.getByRole('button', { name: '完成排序' })).toBeTruthy()
  })

  it('面板关闭后退出排序模式（下次打开是干净的列表）', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))
    expect(screen.getByRole('button', { name: '完成排序' })).toBeTruthy()

    seedState({ sheet: null })
    rerender(<ActionEditorSheet />)
    seedState({ sheet: 'actions' })
    rerender(<ActionEditorSheet />)
    expect(screen.getByRole('button', { name: '排序' })).toBeTruthy()
  })

  it('拖动中列表长度变化会取消拖动状态（不会用失效下标提交）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '排序' }))
    // 排序模式下删除入口收起，这里直接改 store 模拟外部变化
    act(() => state().deleteAction('expand'))
    expect(screen.getByRole('button', { name: '完成排序' })).toBeTruthy()
    // 顺序表还在、数量少了一个，且没有残留的 dragging 样式
    expect(document.querySelector('.action-row--dragging')).toBeNull()
    expect(document.querySelectorAll('.action-row')).toHaveLength(4)
  })
})
