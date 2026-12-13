import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { clear } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../components/Editor'
import { VersionsSheet } from '../components/VersionsSheet'
import * as storage from '../lib/storage'
import { useApp } from '../store'
import { seedState } from './helpers'

const state = useApp.getState
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('历史版本面板', () => {
  beforeEach(async () => {
    await clear()
    seedState()
    await state().importText('下着雨。\n风停了。', '河岸')
  })

  it('开关共用同一个面板，滑出时释放焦点，过渡后清掉旧稿且不再读盘', async () => {
    const reads = vi.spyOn(storage, 'loadDocVersions')
    const { container } = render(<VersionsSheet />)
    const sheet = container.querySelector('.sheet')!
    expect(sheet.getAttribute('aria-hidden')).toBe('true')
    expect(reads).not.toHaveBeenCalled()
    act(() => state().openSheet('versions'))
    expect(screen.getByRole('dialog')).toBe(sheet)
    const input = await screen.findByRole('textbox', { name: '版本名称' })
    input.focus()
    expect(document.activeElement).toBe(input)
    act(() => state().closeSheet())
    expect(container.querySelector('.sheet')).toBe(sheet)
    expect(sheet.classList.contains('sheet--open')).toBe(false)
    expect(sheet.getAttribute('aria-hidden')).toBe('true')
    expect(sheet.contains(document.activeElement)).toBe(false)
    expect(sheet.contains(input)).toBe(true)
    await waitFor(() => expect(sheet.contains(input)).toBe(false))
    expect(container.querySelector('.sheet')).toBe(sheet)
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('滑出期间快速重开时回到版本列表，不继承先前的预览和名称草稿', async () => {
    const user = userEvent.setup()
    await state().saveVersion(state().doc!.id, '首版')
    state().openSheet('versions')
    render(<VersionsSheet />)
    await user.type(await screen.findByRole('textbox', { name: '版本名称' }), '未存草稿')
    await user.click(screen.getByRole('button', { name: /首版/ }))
    await user.click(button('版本全文'))
    expect(screen.getByRole('article')).toBeTruthy()
    act(() => state().closeSheet())
    act(() => state().openSheet('versions'))
    expect(screen.queryByRole('article')).toBeNull()
    const input = await screen.findByRole('textbox', { name: '版本名称' }) as HTMLInputElement
    expect(input.value).toBe('')
    expect(screen.getByRole('button', { name: /首版/ })).toBeTruthy()
  })

  it('退出时保留最新标题直到滑出结束', async () => {
    render(<VersionsSheet />)
    act(() => state().openSheet('versions'))
    await screen.findByRole('textbox', { name: '版本名称' })
    act(() => state().renameDoc('河岸新稿'))
    vi.useFakeTimers()
    try {
      act(() => state().closeSheet())
      act(() => vi.advanceTimersByTime(280))
      expect(screen.getByText('河岸新稿')).toBeTruthy()
      act(() => vi.advanceTimersByTime(50))
      expect(screen.queryByText('河岸新稿')).toBeNull()
    } finally {
      vi.useRealTimers()
      await act(async () => { await state().exportLibraryBackup() })
    }
  })

  it('从菜单保存命名版本，对比与阅读全文，确认后恢复并可撤销', async () => {
    const user = userEvent.setup()
    const doc = state().doc!
    render(<><Editor /><VersionsSheet /></>)
    async function openVersions() {
      await user.click(button('更多'))
      await user.click(screen.getByRole('menuitem', { name: '历史版本' }))
    }
    await openVersions()
    const name = await screen.findByRole('textbox', { name: '版本名称' })
    expect(button('保存版本').disabled).toBe(true)
    await user.type(name, ' 雨天初稿 ')
    await user.click(button('保存版本'))
    await user.click(await screen.findByRole('button', { name: /雨天初稿/ }))
    expect(button('恢复此版本').disabled).toBe(true)
    await user.click(button('关闭'))
    act(() => {
      state().setParagraphText(doc.paragraphs[0].id, '天晴了。')
      state().renameDoc('河岸的午后')
    })
    await openVersions()
    await user.click(await screen.findByRole('button', { name: /雨天初稿/ }))
    expect(screen.getByText(/当前稿 → 所选版本/)).toBeTruthy()
    await user.click(button('版本全文'))
    expect(screen.getByRole('article').textContent).toBe('河岸下着雨。\n\n风停了。')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await user.click(button('恢复此版本'))
    expect(state().doc?.title).toBe('河岸的午后')
    await user.click(button('恢复此版本'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(screen.getByDisplayValue('下着雨。')).toBeTruthy()
    expect(screen.getByDisplayValue('河岸')).toBeTruthy()
    await user.click(button('撤销'))
    expect(screen.getByDisplayValue('天晴了。')).toBeTruthy()
    await openVersions()
    expect(await screen.findByRole('button', { name: /恢复前的稿件/ })).toBeTruthy()
    await act(async () => { await state().exportLibraryBackup() })
  })

  it('删除要确认，取消后原版本还可查看，确认后当前稿不变', async () => {
    const user = userEvent.setup()
    const doc = state().doc!
    await state().saveVersion(doc.id, '待删除')
    state().openSheet('versions')
    render(<VersionsSheet />)
    await user.click(await screen.findByRole('button', { name: /待删除/ }))
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    await user.click(button('删除版本'))
    expect(await storage.loadDocVersions(doc.id)).toHaveLength(1)
    await user.click(button('删除版本'))
    expect(await screen.findByText('还没有保存过版本')).toBeTruthy()
    expect(await storage.loadDocVersions(doc.id)).toEqual([])
    expect(state().doc).toBe(doc)
  })

  it('只读模式可查看版本，隐藏所有写入操作', async () => {
    const user = userEvent.setup()
    await state().saveVersion(state().doc!.id, '只读预览')
    state().setReadOnly(true)
    state().openSheet('versions')
    render(<VersionsSheet />)
    await user.click(await screen.findByRole('button', { name: /只读预览/ }))
    expect(screen.queryByText('恢复此版本')).toBeNull()
    expect(screen.queryByText('删除版本')).toBeNull()
    await user.click(button('返回列表'))
    expect(screen.queryByText('保存版本')).toBeNull()
  })

  it('读取错误可重试，不误报空列表', async () => {
    const user = userEvent.setup()
    vi.spyOn(storage, 'loadDocVersions').mockRejectedValueOnce(new Error('read failed'))
    state().openSheet('versions')
    render(<VersionsSheet />)
    await screen.findByRole('alert')
    expect(screen.queryByText('还没有保存过版本')).toBeNull()
    await user.click(button('重试'))
    expect(await screen.findByText('还没有保存过版本')).toBeTruthy()
  })
})
