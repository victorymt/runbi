// ============================================================
// 动作编辑器（ActionEditorSheet）的交互测试。
// 覆盖的都是「纯逻辑单测够不到、但用户能直接撞上」的路径。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionEditorSheet } from '../components/ActionEditorSheet'
import { useApp } from '../store'
import { FOLLOW_MAX_CHARS, FOLLOW_MAX_PARAS } from '../lib/context'
import { INSTRUCTION_MAX } from '../lib/actions'
import { seedState } from './helpers'

function openEditor(): void {
  seedState({ sheet: 'actions' })
}

function actionsOf() {
  return useApp.getState().settings.actions
}

describe('ActionEditorSheet', () => {
  beforeEach(() => {
    openEditor()
  })

  it('渲染动作列表，每个动作都有编辑/删除入口', () => {
    render(<ActionEditorSheet />)
    expect(screen.getByRole('dialog', { name: '动作与提示词' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '编辑动作《润色》' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '删除动作《缩写》' })).toBeTruthy()
  })

  /**
   * 回归用例：编辑态里删除当前动作后必须退出编辑态。
   * 修之前这里只调 deleteAction，draft 仍在 → isNew 变 true → 标题变成「新增动作」，
   * 再点保存会把刚删掉的动作用同一个 id 写回去。
   */
  it('编辑态删除当前动作后退出编辑态，保存按钮消失且动作不会被写回', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: '编辑动作《缩写》' }))
    expect(screen.getByRole('dialog', { name: '编辑动作' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '保存' })).toBeTruthy()
    expect(actionsOf().some((a) => a.id === 'shorten')).toBe(true)

    await user.click(screen.getByRole('button', { name: '删除这个动作' }))

    // 1) 退出编辑态：标题回到列表视图
    expect(screen.getByRole('dialog', { name: '动作与提示词' })).toBeTruthy()
    // 2) 没有「保存」可点，也就没有把动作写回去的路径
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
    // 3) 动作确实从数据里删掉了
    expect(actionsOf().some((a) => a.id === 'shorten')).toBe(false)
  })

  it('新增动作：填好名称和提示词后保存，动作进入列表并写入 settings', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: /新增动作/ }))
    expect(screen.getByRole('dialog', { name: '新增动作' })).toBeTruthy()

    const labelInput = screen.getByLabelText('按钮文字')
    await user.clear(labelInput)
    await user.type(labelInput, '公文化')
    await user.type(screen.getByLabelText('发给 AI 的提示词'), '把【目标段落】改写成公文体。')

    await user.click(screen.getByRole('button', { name: '保存' }))

    expect(screen.getByRole('dialog', { name: '动作与提示词' })).toBeTruthy()
    const added = actionsOf().find((a) => a.label === '公文化')
    expect(added).toBeTruthy()
    expect(added?.instruction).toBe('把【目标段落】改写成公文体。')
    expect(screen.getByText('公文化')).toBeTruthy()
  })

  it('改写动作可关闭紧邻后文衔接，保存后沿用原有动作配置字段', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)
    await user.click(screen.getByRole('button', { name: '编辑动作《改写》' }))
    const chip = screen.getByRole('button', { name: '衔接紧邻后文' })
    expect(screen.getByText(new RegExp(`后文最多取 ${FOLLOW_MAX_PARAS} 段、${FOLLOW_MAX_CHARS} 个字符`))).toBeTruthy()
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    await user.click(chip)
    await user.click(screen.getByRole('button', { name: '保存' }))
    expect(actionsOf().find((a) => a.id === 'rewrite')?.useFollowing).toBe(false)
  })

  it('「支持 FIM 补全」开关会随动作一起保存', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: '编辑动作《续写》' }))
    const chip = screen.getByRole('button', { name: '支持 FIM 补全' })
    // 内置续写默认开启 FIM（设置里真正启用后才生效）
    expect(chip.getAttribute('aria-pressed')).toBe('true')

    await user.click(chip)
    await user.click(screen.getByRole('button', { name: '保存' }))

    const cont = actionsOf().find((a) => a.id === 'continue')
    expect(cont?.useFim).toBe(false)
  })

  it('「替换本段」的动作不能开 FIM（开关禁用，UI 状态与真实行为一致）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: '编辑动作《润色》' }))
    const chip = screen.getByRole('button', { name: '支持 FIM 补全' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    expect(chip.getAttribute('aria-pressed')).toBe('false')
  })

  it('把续写改成「替换本段」后保存，useFim 会被归零（不会悄悄留在数据里）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: '编辑动作《续写》' }))
    expect(actionsOf().find((a) => a.id === 'continue')?.useFim).toBe(true)

    await user.click(screen.getByRole('button', { name: '替换本段' }))
    // 替换类动作的 FIM 开关应立刻变灰不可点
    expect((screen.getByRole('button', { name: '支持 FIM 补全' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: '保存' }))

    expect(actionsOf().find((a) => a.id === 'continue')?.defaultMode).toBe('replace')
    expect(actionsOf().find((a) => a.id === 'continue')?.useFim).toBe(false)
  })

  it('提示词为空时拒绝保存，并给出提示（不再承诺「留空兜底」）', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: /新增动作/ }))
    const labelInput = screen.getByLabelText('按钮文字')
    await user.clear(labelInput)
    await user.type(labelInput, '只有名字')
    await user.click(screen.getByRole('button', { name: '保存' }))

    // 仍停在编辑态，没有写进动作列表
    expect(screen.getByRole('dialog', { name: '新增动作' })).toBeTruthy()
    expect(actionsOf().some((a) => a.label === '只有名字')).toBe(false)
    expect(useApp.getState().toasts.some((t) => t.text === '提示词不能为空')).toBe(true)
  })

  it('提示词输入框有长度上限，与持久化清洗的上限一致', async () => {
    const user = userEvent.setup()
    render(<ActionEditorSheet />)

    await user.click(screen.getByRole('button', { name: /新增动作/ }))
    const instruction = screen.getByLabelText('发给 AI 的提示词') as HTMLTextAreaElement
    expect(instruction.maxLength).toBe(INSTRUCTION_MAX)
  })
})
