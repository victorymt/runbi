// ============================================================
// 设置页里 FIM 区块的交互测试。
// 重点：FIM 是可选能力，默认关闭；开关、地址、模型名必须能直接写进 settings，
// 地址没填时不能让人误以为已经启用。
// ============================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { set } from 'idb-keyval'
import { saveSettings } from '../lib/storage'
import { hasAiProxy, postAi } from '../lib/ai-request'
import { SettingsSheet } from '../components/SettingsSheet'
import { testFimConnection } from '../lib/ai'
import { useApp } from '../store'
import { seedState } from './helpers'

// 只替换 FIM 测试函数：其它用例仍然用真实实现/真实 fetch
vi.mock('../lib/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ai')>()
  return { ...actual, testFimConnection: vi.fn() }
})

async function hydrateSettings() {
  await useApp.getState().hydrate()
  return useApp.getState().settings
}

function openSettings(): void {
  seedState({ sheet: 'settings' })
}

describe('SettingsSheet · FIM', () => {
  beforeEach(() => {
    openSettings()
  })

  it('新安装和旧版设置自动使用本站中转，保留手动直连的选择', async () => {
    const probe = vi.fn(async () => new Response(null, { status: 204, headers: { 'X-Runbi-Proxy': 'ready' } }))
    sessionStorage.clear()
    vi.stubGlobal('fetch', probe)
    vi.stubGlobal('AbortSignal', { timeout: undefined })
    try {
      await set('runbi:settings', undefined)
      expect((await hydrateSettings()).useProxy).toBe(true)
      await set('runbi:settings', { baseUrl: 'https://custom.test/v1', apiKey: 'test' })
      const settings = await hydrateSettings()
      expect(settings.useProxy).toBe(true)
      expect(settings.baseUrl).toBe('https://custom.test/v1')
      expect(probe).toHaveBeenCalledWith('/api/ai-proxy', expect.objectContaining({ method: 'HEAD', credentials: 'omit' }))
      await set('runbi:settings', { ...settings, useProxy: false })
      expect((await hydrateSettings()).useProxy).toBe(false)
      expect(probe).toHaveBeenCalledTimes(1)
    } finally {
      sessionStorage.clear()
      vi.unstubAllGlobals()
    }
  })

  it('中转探测为慢网保留 1.5 秒，超过预算时结束等待', async () => {
    sessionStorage.clear()
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
      signal?.addEventListener('abort', () => reject(new Error('timeout')))
    }))
    try {
      const completed = vi.fn()
      const pending = hasAiProxy().then(completed)
      await vi.advanceTimersByTimeAsync(1499)
      expect(completed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(completed).toHaveBeenCalledWith(false)
      await pending
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('探测失败后编辑模型名不会永久关闭中转', async () => {
    sessionStorage.clear()
    const probe = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'X-Runbi-Proxy': 'ready' } }))
    vi.stubGlobal('fetch', probe)
    try {
      await set('runbi:settings', undefined)
      const settings = await hydrateSettings()
      expect(settings.useProxy).toBeUndefined()
      await saveSettings({ ...settings, model: 'test-model' })
      expect(await hydrateSettings()).toMatchObject({ model: 'test-model', useProxy: true })
      expect(probe).toHaveBeenCalledTimes(2)
    } finally {
      sessionStorage.clear()
      vi.unstubAllGlobals()
    }
  })

  it.each([false, true])('探测不阻塞编辑，首个请求等待结果，期间手动直连 %s', async (manual) => {
    sessionStorage.clear()
    await set('runbi:settings', undefined)
    seedState({ ready: false })
    let finishProbe!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => { finishProbe = resolve })
    const fetchMock = vi.fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValue(new Response('{}', { headers: { 'X-Runbi-Proxy': 'upstream' } }))
    vi.stubGlobal('fetch', fetchMock)
    const hydration = hydrateSettings()
    try {
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
      expect(useApp.getState().ready).toBe(true)
      expect(useApp.getState().checkingProxy).toBe(true)
      const { settings, updateSettings } = useApp.getState()
      const url = 'https://model.test/v1/chat/completions'
      const request = postAi(url, settings, {})
      const controller = new AbortController()
      const cancelled = postAi(url, settings, {}, controller.signal)
      controller.abort()
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
      updateSettings({ model: 'edited' })
      if (manual) updateSettings({ useProxy: false })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      finishProbe(new Response(null, { status: 204, headers: { 'X-Runbi-Proxy': 'ready' } }))
      await request
      expect(await hydration).toMatchObject({ model: 'edited', useProxy: !manual })
      expect(useApp.getState().checkingProxy).toBe(false)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[1][0]).toBe(manual ? url : '/api/ai-proxy')
    } finally {
      finishProbe(new Response(null, { status: 404 }))
      await hydration
      sessionStorage.clear()
      vi.unstubAllGlobals()
    }
  })

  it('明确告知 Key 和内容的去向，切换后同步设置', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)
    const toggle = screen.getByRole('checkbox', { name: '通过本站中转' }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(screen.getByText(/转发 API Key 和请求内容/)).toBeTruthy()
    await user.click(toggle)
    expect(useApp.getState().settings.useProxy).toBe(true)
    expect(screen.getByText(/AI 请求经本站服务器转发/)).toBeTruthy()
    await user.click(toggle)
    expect(useApp.getState().settings.useProxy).toBe(false)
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

  it('自动窗口输入支持清空重输，失焦时才夹取写回', async () => {
    const user = userEvent.setup()
    render(<SettingsSheet />)

    const prev = screen.getByLabelText('自动带上前几段') as HTMLInputElement
    // 受控数字框如果在 onChange 就夹取/拒绝空串，清空会被旧值回填，「3 改成 0」会变成 30 → 9
    await user.clear(prev)
    expect(prev.value).toBe('')
    await user.type(prev, '0')
    await user.tab()
    expect(useApp.getState().settings.autoPrev).toBe(0)
    expect((screen.getByLabelText('自动带上前几段') as HTMLInputElement).value).toBe('0')

    // 多位数越界：失焦后夹到上限
    const next = screen.getByLabelText('自动带上后几段') as HTMLInputElement
    fireEvent.change(next, { target: { value: '12' } })
    fireEvent.blur(next)
    expect(useApp.getState().settings.autoNext).toBe(5)
  })

  it('温度输入的小数按精度提交，不会被取整', () => {
    render(<SettingsSheet />)
    const temp = screen.getByLabelText('温度 temperature') as HTMLInputElement

    // jsdom 的 number input 会把 "0." 规范化成 "0"，这里直接模拟最终输入值：
    // 提交时必须保留 1 位小数，不能被 Math.round 成 1
    fireEvent.change(temp, { target: { value: '0.5' } })
    expect(temp.value).toBe('0.5')
    fireEvent.blur(temp)
    expect(useApp.getState().settings.temperature).toBe(0.5)

    fireEvent.change(temp, { target: { value: '9' } })
    fireEvent.blur(temp)
    expect(useApp.getState().settings.temperature).toBe(2) // 夹到上限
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
