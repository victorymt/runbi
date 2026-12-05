// ============================================================
// 整库导出与导入（BackupSheet + store + IndexedDB 持久化）集成测试。
// 覆盖：防抖落盘顺序、API Key 脱敏/保留、合并同 ID 副本、覆盖清空与墓碑清除、关闭重置。
// ============================================================

import { clear } from 'idb-keyval'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackupSheet } from '../components/BackupSheet'
import { DocList } from '../components/DocList'
import { SettingsSheet } from '../components/SettingsSheet'
import { serializeLibraryBackup, type LibraryBackup } from '../lib/backup'
import {
  DEFAULT_SETTINGS,
  loadAllDocEntries,
  loadDoc,
  loadDocContext,
  loadDocMetas,
  loadDocOutline,
  loadSettings,
  saveDoc,
  saveDocContext,
  saveDocOutline,
  saveSettings,
} from '../lib/storage'
import { SAVE_DEBOUNCE_MS, useApp } from '../store'
import { seedState, sleep } from './helpers'

function makeFileList(content: string, name = 'runbi-backup.json'): File {
  return new File([content], name, { type: 'application/json' })
}

function sampleBackup(over: Partial<LibraryBackup> = {}): LibraryBackup {
  return {
    app: 'runbi',
    version: 1,
    exportedAt: 1700000000000,
    includesApiKey: false,
    settings: {
      ...DEFAULT_SETTINGS,
      baseUrl: 'https://backup.example.com/v1',
      apiKey: '',
      model: 'backup-model',
    },
    docs: [
      {
        doc: {
          id: 'doc-a',
          title: '备份文档A',
          paragraphs: [{ id: 'pa-1', text: '来自备份的段落内容' }],
          createdAt: 1700000000000,
          updatedAt: 1700000001000,
        },
        context: {
          version: 1,
          cards: [{ id: 'ca-1', kind: 'note', label: '备注卡', text: '记住角色性格', source: 'user', enabled: true }],
          autoExcluded: ['pa-1'],
        },
        outline: {
          version: 1,
          nodes: [{ id: 'oa-1', title: '第一章', level: 1, paragraphIds: ['pa-1'] }],
          sourceSig: '1:9:来自备份的段落内容',
          extractedAt: 1700000000500,
          adopted: true,
        },
      },
    ],
    ...over,
  }
}

describe('BackupSheet 与整库备份持久化', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('入口：DocList 顶栏「备份」与 SettingsSheet「整库导出 / 导入」均可打开备份面板', async () => {
    const user = userEvent.setup()
    render(<DocList />)
    await user.click(screen.getByRole('button', { name: '整库备份与恢复' }))
    expect(useApp.getState().sheet).toBe('backup')

    seedState({ sheet: 'settings' })
    render(<SettingsSheet />)
    await user.click(screen.getByRole('button', { name: '整库导出 / 导入' }))
    expect(useApp.getState().sheet).toBe('backup')
  })

  it('导出前先落盘防抖中的编辑，且默认剥离 API Key、异常时清理临时 <a> 节点', async () => {
    const user = userEvent.setup()
    const doc = {
      id: 'doc-live',
      title: '编辑中文档',
      paragraphs: [{ id: 'p-live', text: '旧正文' }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    await saveDoc(doc)
    const settings = { ...DEFAULT_SETTINGS, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-local-secret', model: 'm1' }
    await saveSettings(settings)
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 3 }],
      activeParagraphId: 'p-live',
      settings,
      sheet: 'backup',
    })

    // 触发 500ms 防抖编辑，立刻点导出：必须先把新内容 flush 进备份里
    useApp.getState().setParagraphText('p-live', '刚改完还没到防抖时间的新正文')

    const createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => 'blob:backup-url')
    const revokeObjectURL = vi.fn<(url: string) => void>()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    render(<BackupSheet />)
    await user.click(screen.getByRole('button', { name: '导出整库备份（.json）' }))

    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(1)
    })
    const exportedBlob = createObjectURL.mock.calls[0]?.[0] as Blob
    const exported = JSON.parse(await exportedBlob.text()) as LibraryBackup
    expect(exported.docs[0].doc.paragraphs[0].text).toBe('刚改完还没到防抖时间的新正文')
    expect(exported.includesApiKey).toBe(false)
    expect(exported.settings?.apiKey).toBe('')
    expect(document.body.querySelectorAll('a[download]')).toHaveLength(0)

    // 勾选包含 API Key 后再导出，且模拟 click 抛错也必须清理 <a>
    await user.click(screen.getByRole('button', { name: '导出时包含 API Key（明文）' }))
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('blocked')
    })
    await user.click(screen.getByRole('button', { name: '导出整库备份（.json）' }))

    await waitFor(() => {
      expect(createObjectURL).toHaveBeenCalledTimes(2)
    })
    const exportedWithKey = JSON.parse(await (createObjectURL.mock.calls[1]?.[0] as Blob).text()) as LibraryBackup
    expect(exportedWithKey.includesApiKey).toBe(true)
    expect(exportedWithKey.settings?.apiKey).toBe('sk-local-secret')
    expect(document.body.querySelectorAll('a[download]')).toHaveLength(0)
  })

  it('导入非法文件会报错并保持现有数据不动', async () => {
    const existing = sampleBackup().docs[0].doc
    await saveDoc(existing)
    seedState({
      docMetas: [{ id: existing.id, title: existing.title, updatedAt: existing.updatedAt, chars: 9 }],
      sheet: 'backup',
    })

    const { container } = render(<BackupSheet />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [makeFileList('{broken', 'bad.json')] } })

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('不是有效的 JSON 文件')
    })
    expect((await loadDocMetas()).length).toBe(1)
  })

  it('合并导入：保留现有同 ID 文档并另存副本，按需恢复设置时保留本机 API Key', async () => {
    const user = userEvent.setup()
    const localDoc = {
      id: 'doc-a',
      title: '本机正在写的稿子',
      paragraphs: [{ id: 'p-local', text: '本机原文' }],
      createdAt: 2000,
      updatedAt: 2000,
    }
    await saveDoc(localDoc)
    const localSettings = { ...DEFAULT_SETTINGS, baseUrl: 'https://local.example/v1', apiKey: 'sk-keep-me', model: 'local-m' }
    await saveSettings(localSettings)
    seedState({
      doc: localDoc,
      docMetas: [{ id: 'doc-a', title: localDoc.title, updatedAt: 2000, chars: 4 }],
      tabIds: ['doc-a'],
      activeParagraphId: 'p-local',
      settings: localSettings,
      sheet: 'backup',
    })

    const { container } = render(<BackupSheet />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [makeFileList(serializeLibraryBackup(sampleBackup()))] } })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '合并导入（1 篇）' })).toBeTruthy()
    })

    await user.click(screen.getByRole('button', { name: '同时恢复设置与自定义动作' }))
    await user.click(screen.getByRole('button', { name: '合并导入（1 篇）' }))

    await waitFor(() => {
      expect(useApp.getState().sheet).toBeNull()
    })

    const entries = await loadAllDocEntries()
    expect(entries).toHaveLength(2)
    expect((await loadDoc('doc-a'))?.title).toBe('本机正在写的稿子')
    const copy = entries.find((e) => e.doc.id !== 'doc-a')
    expect(copy?.doc.title).toBe('备份文档A（导入）')
    expect(copy?.context.cards[0].text).toBe('记住角色性格')
    expect(copy?.outline.nodes[0].title).toBe('第一章')

    const persistedSettings = await loadSettings()
    expect(persistedSettings.baseUrl).toBe('https://backup.example.com/v1')
    expect(persistedSettings.apiKey).toBe('sk-keep-me')
    expect(useApp.getState().settings.apiKey).toBe('sk-keep-me')
  })

  it('覆盖整库：清空旧文档与孤立上下文/大纲，重置标签并清除同 ID 删除墓碑', async () => {
    const user = userEvent.setup()
    const staleDoc = {
      id: 'doc-old',
      title: '旧文档',
      paragraphs: [{ id: 'p-old', text: '会被清空' }],
      createdAt: 1000,
      updatedAt: 1000,
    }
    const deletedBeforeBackupDoc = sampleBackup().docs[0].doc
    await saveDoc(staleDoc)
    await saveDocContext(staleDoc.id, {
      version: 1,
      cards: [{ id: 'c-old', kind: 'note', label: '旧卡', text: '旧', source: 'user', enabled: true }],
      autoExcluded: [],
    })
    await saveDocOutline(staleDoc.id, {
      version: 1,
      nodes: [{ id: 'o-old', title: '旧大纲', level: 1, paragraphIds: ['p-old'] }],
      sourceSig: 's',
      extractedAt: 1000,
      adopted: true,
    })
    // 先把 doc-a 加进去再通过 store.deleteDoc 删除，在内存里留下 doc-a 墓碑
    await saveDoc(deletedBeforeBackupDoc)
    seedState({
      doc: staleDoc,
      docMetas: [
        { id: staleDoc.id, title: staleDoc.title, updatedAt: 1000, chars: 4 },
        { id: deletedBeforeBackupDoc.id, title: deletedBeforeBackupDoc.title, updatedAt: 1700000001000, chars: 9 },
      ],
      tabIds: [staleDoc.id],
      activeParagraphId: 'p-old',
    })
    await useApp.getState().deleteDoc(deletedBeforeBackupDoc.id)
    useApp.setState({ sheet: 'backup' })

    const { container } = render(<BackupSheet />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [makeFileList(serializeLibraryBackup(sampleBackup()))] } })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '覆盖整库（清空旧数据）' })).toBeTruthy()
    })
    await user.click(screen.getByRole('button', { name: '覆盖整库（清空旧数据）' }))
    await user.click(screen.getByRole('button', { name: '清空并恢复（1 篇）' }))

    await waitFor(() => {
      expect(useApp.getState().sheet).toBeNull()
    })

    // 旧文档及其上下文/大纲均被彻底清理，标签重置回列表
    expect(await loadDoc('doc-old')).toBeNull()
    expect((await loadDocContext('doc-old')).cards).toHaveLength(0)
    expect((await loadDocOutline('doc-old')).nodes).toHaveLength(0)
    expect(useApp.getState().tabIds).toEqual([])
    expect(useApp.getState().doc).toBeNull()
    expect(useApp.getState().listOpen).toBe(true)

    // 恢复回来的 doc-a 必须能继续正常编辑落盘（不能被之前 deleteDoc 的墓碑吞掉）
    await useApp.getState().openDoc('doc-a')
    useApp.getState().setParagraphText('pa-1', '恢复后的新编辑')
    await sleep(SAVE_DEBOUNCE_MS + 150)
    expect((await loadDoc('doc-a'))?.paragraphs[0].text).toBe('恢复后的新编辑')
  })

  it('关闭备份面板后重置明文 Key 勾选与导入预览状态', async () => {
    const user = userEvent.setup()
    seedState({ sheet: 'backup' })
    const { container, rerender } = render(<BackupSheet />)

    await user.click(screen.getByRole('button', { name: '导出时包含 API Key（明文）' }))
    expect(screen.getByRole('button', { name: '导出时包含 API Key（明文）' }).getAttribute('aria-pressed')).toBe('true')

    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [makeFileList(serializeLibraryBackup(sampleBackup()))] } })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '合并导入（1 篇）' })).toBeTruthy()
    })

    seedState({ sheet: null })
    rerender(<BackupSheet />)
    seedState({ sheet: 'backup' })
    rerender(<BackupSheet />)

    expect(screen.getByRole('button', { name: '导出时包含 API Key（明文）' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: '合并导入（1 篇）' })).toBeNull()
  })
})
