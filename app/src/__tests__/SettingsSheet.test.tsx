// ============================================================
// 设置页里 FIM 区块的交互测试。
// 重点：FIM 是可选能力，默认关闭；开关、地址、模型名必须能直接写进 settings，
// 地址没填时不能让人误以为已经启用。
// ============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsSheet } from '../components/SettingsSheet'
import { testFimConnection } from '../lib/ai'
import { useApp } from '../store'
import { seedState } from './helpers'

// 只替换 FIM 测试函数：其它用例仍然用真实实现/真实 fetch
vi.mock('../lib/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ai')>()
  return { ...actual, testFimConnection: vi.fn() }
})

function openSettings(): void {
  seedState({ sheet: 'settings' })
}

describe('SettingsSheet · FIM', () => {
  beforeEach(() => {
    openSettings()
  })

  it('默认关闭，打开后才出现地址和模型名输入', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    expect(useApp.getState().settings.fim.enabled).toBe(false)
    expect(screen.queryByLabelText('FIM 接口地址')).toBeNull()

    await user.click(screen.getByRole('button', { name: '启用 FIM 补全' }))
    expect(useApp.getState().settings.fim.enabled).toBe(true)
    expect(screen.getByLabelText('FIM 接口地址')).toBeTruthy()
    expect(screen.getByLabelText('FIM 模型名（可选）')).toBeTruthy()
  })

  it('一键填入 DeepSeek FIM 端点与模型名', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    await user.click(screen.getByRole('button', { name: '填入 DeepSeek FIM' }))

    expect(useApp.getState().settings.fim).toEqual({
      enabled: true,
      endpoint: 'https://api.deepseek.com/beta/completions',
      model: 'deepseek-flash',
    })
    const urlInput = screen.getByLabelText('FIM 接口地址') as HTMLInputElement
    expect(urlInput.value).toBe('https://api.deepseek.com/beta/completions')
  })

  it('地址留空时说明仍走普通对话接口，且「测试 FIM」不可点', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    await user.click(screen.getByRole('button', { name: '启用 FIM 补全' }))

    expect(screen.getByText(/留空时仍走普通对话接口/)).toBeTruthy()
    const testButton = screen.getByRole('button', { name: '测试 FIM' }) as HTMLButtonElement
    expect(testButton.disabled).toBe(true)
  })

  it('测试 FIM 抛异常时，toast 带上具体原因（不是只说「失败」）', async () => {
    const user = userEvent.setup()
    vi.mocked(testFimConnection).mockRejectedValueOnce(new Error('boom'))
    render(<SettingsSheet />)

    await user.click(screen.getByRole('button', { name: '启用 FIM 补全' }))
    await user.type(screen.getByLabelText('FIM 接口地址'), 'http://127.0.0.1:5301/beta/completions')
    await user.click(screen.getByRole('button', { name: '测试 FIM' }))

    await waitFor(() => {
      expect(useApp.getState().toasts.some((t) => t.text.includes('FIM 连接失败：boom'))).toBe(true)
    })
    expect(screen.getByText('测试失败：boom')).toBeTruthy()
  })

  it('自动上下文窗口输入会写进 settings 并被夹到范围内', () => {
    render(<SettingsSheet />)

    // 数字输入框是受控的：用 change 事件模拟「选中后整体替换」，避免受控回写干扰逐字输入
    fireEvent.change(screen.getByLabelText('自动带上前几段'), { target: { value: '2' } })
    expect(useApp.getState().settings.autoPrev).toBe(2)

    fireEvent.change(screen.getByLabelText('自动带上后几段'), { target: { value: '9' } }) // 上限 5
    expect(useApp.getState().settings.autoNext).toBe(5)
  })

  it('手动改地址会写进 settings（不是只改界面）', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    await user.click(screen.getByRole('button', { name: '启用 FIM 补全' }))
    const urlInput = screen.getByLabelText('FIM 接口地址')
    await user.type(urlInput, 'http://127.0.0.1:5301/beta/completions')

    expect(useApp.getState().settings.fim.endpoint).toBe('http://127.0.0.1:5301/beta/completions')
  })
})
