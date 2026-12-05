// ============================================================
// 编辑器顶栏 ⋯ 菜单中的「复制全文 / 导出 Markdown / 导出纯文本」交互测试。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../components/Editor'
import { downloadDocFile } from '../lib/export'
import { useApp } from '../store'
import { makeDoc, seedState } from './helpers'

describe('Editor 导出菜单', () => {
  beforeEach(() => {
    seedState()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('⋯ 菜单提供复制全文、导出 Markdown、导出纯文本，并按对应格式触发下载', async () => {
    const user = userEvent.setup()
    const base = makeDoc('第一段内容')
    const doc = {
      ...base,
      title: '测试文稿',
      paragraphs: [
        { id: 'p1', text: '第一段内容' },
        { id: 'p2', text: '第二段内容' },
      ],
    }
    seedState({ doc, activeParagraphId: 'p1', listOpen: false })

    const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:mock-url')
    const revokeObjectURL = vi.fn<(url: string) => void>()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    render(<Editor />)

    await user.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.getByRole('menuitem', { name: '复制全文' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '导出 Markdown' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '导出纯文本' })).toBeTruthy()

    await user.click(screen.getByRole('menuitem', { name: '导出 Markdown' }))
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(anchorClick).toHaveBeenCalledTimes(1)
    const blobArg = createObjectURL.mock.calls[0]?.[0] as Blob | undefined
    expect(blobArg).toBeInstanceOf(Blob)
    expect(await blobArg!.text()).toBe('# 测试文稿\n\n第一段内容\n\n第二段内容')
    expect(useApp.getState().toasts.some((t) => t.text.includes('MD'))).toBe(true)
  })

  it('downloadDocFile 在 click 抛错时仍清理临时 <a> 元素，不残留 DOM', () => {
    const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:mock-url')
    const revokeObjectURL = vi.fn<(url: string) => void>()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('blocked')
    })

    const ok = downloadDocFile({ title: '测试', paragraphs: [{ id: 'p1', text: '正文' }] }, 'txt')
    expect(ok).toBe(false)
    expect(document.body.querySelectorAll('a[download]')).toHaveLength(0)
  })
})
