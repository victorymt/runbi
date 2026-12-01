// ============================================================
// 设置页里 FIM 区块的交互测试。
// 重点：FIM 是可选能力，默认关闭；开关、地址、模型名必须能直接写进 settings，
// 地址没填时不能让人误以为已经启用。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { SettingsSheet } from '../components/SettingsSheet'
import { useApp } from '../store'
import { seedState } from './helpers'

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

  it('手动改地址会写进 settings（不是只改界面）', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    await user.click(screen.getByRole('button', { name: '启用 FIM 补全' }))
    const urlInput = screen.getByLabelText('FIM 接口地址')
    await user.type(urlInput, 'http://127.0.0.1:5301/beta/completions')

    expect(useApp.getState().settings.fim.endpoint).toBe('http://127.0.0.1:5301/beta/completions')
  })
})
