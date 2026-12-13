import { clear, del, get, set } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLibraryBackup, parseLibraryBackup, resolveBackupImportEntries, serializeLibraryBackup } from '../lib/backup'
import {
  DEFAULT_SETTINGS,
  addDocVersion,
  deleteDocData,
  deleteDocVersion,
  importLibraryEntries,
  loadAllDocEntries,
  loadDoc,
  loadDocContext,
  loadDocMetas,
  loadDocOutline,
  loadDocVersions,
  saveDoc,
} from '../lib/storage'
import type { DocVersion } from '../lib/versions'
import { useApp } from '../store'
import type { Doc } from '../types'

function doc(id: string): Doc {
  return { id, title: '现稿', paragraphs: [{ id: 'p', text: '现在的正文' }], createdAt: 1, updatedAt: 2 }
}

function version(id: string): DocVersion {
  return {
    id, name: '第一版', savedAt: 1, title: '旧稿', automatic: false,
    paragraphs: [{ id: 'old', text: `原文 ${id}` }], activeParagraphId: 'old',
  }
}

// 只让指定键的第一次读取失败，后续读取成功才能暴露「先吞错再覆盖原稿」。
function failNextRead(target: string) {
  const read = IDBObjectStore.prototype.get
  const spy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) {
    if (key === target) {
      spy.mockRestore()
      throw new Error('读取失败')
    }
    return read.call(this, key)
  })
}

describe('文档版本存储', () => {
  beforeEach(async () => {
    await clear()
    await saveDoc(doc('a'))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('并发保存不丢版本，最新操作排在前面，单个删除与整篇删除互不串文档', async () => {
    expect(await loadDocVersions('a')).toEqual([])
    await saveDoc(doc('b'))
    const source = version('1')
    const pending = addDocVersion('a', source)
    source.paragraphs[0].text = '不能改动旧稿'
    const [, latest] = await Promise.all([pending, addDocVersion('a', version('2')), addDocVersion('b', version('1'))])
    expect(latest).toEqual([version('2'), version('1')])
    expect(await loadDocVersions('a')).toEqual(latest)
    expect(await deleteDocVersion('a', '1')).toEqual([version('2')])
    expect(await loadDocVersions('a')).toEqual([version('2')])
    expect(await loadDocVersions('b')).toEqual([version('1')])
    await deleteDocData('a')
    expect(await loadDocVersions('a')).toEqual([])
    expect(await loadDocVersions('b')).toEqual([version('1')])
  })

  it('损坏的历史不会被解释成空列表、被新版本覆盖或从备份里静默丢弃', async () => {
    const bad = [{ ...version('bad'), paragraphs: [] }]
    await set('runbi:doc-versions:a', bad)
    await expect(loadDocVersions('a')).rejects.toThrow()
    await expect(addDocVersion('a', version('new'))).rejects.toThrow()
    await expect(loadAllDocEntries()).rejects.toThrow('《现稿》的历史版本')
    expect(await get('runbi:doc-versions:a')).toEqual(bad)
  })

  it('非数组索引能在下次保存时重建', async () => {
    await set('runbi:docs:index', { broken: true })
    await saveDoc({ ...doc('a'), title: '重新保存' })
    expect(await loadDocMetas()).toMatchObject([{ id: 'a', title: '重新保存' }])
  })

  it('索引读取异常时终止保存，避免空索引覆盖其他文档', async () => {
    failNextRead('runbi:docs:index')
    await expect(saveDoc(doc('b'))).rejects.toThrow('读取失败')
    expect(await loadDoc('b')).toBeNull()
    expect(await loadDocMetas()).toMatchObject([{ id: 'a' }])
  })

  it('删除前读索引失败时，保留正文、历史和其他文档的索引', async () => {
    await addDocVersion('a', version('1'))
    await saveDoc(doc('b'))
    const before = await loadDocMetas()
    failNextRead('runbi:docs:index')
    await expect(deleteDocData('a')).rejects.toThrow('读取失败')
    expect(await loadDoc('a')).toEqual(doc('a'))
    expect(await loadDocVersions('a')).toEqual([version('1')])
    expect(await loadDocMetas()).toEqual(before)
  })

  it.each(['merge', 'replace'] as const)('导入写入前读索引失败时中止 %s，不落盘新稿也不改旧库', async (mode) => {
    const [entry] = await loadAllDocEntries()
    failNextRead('runbi:docs:index')
    await expect(importLibraryEntries({ mode, entries: [{ ...entry, doc: doc('b') }] })).rejects.toThrow('读取失败')
    expect(await loadDoc('b')).toBeNull()
    expect(await loadAllDocEntries()).toEqual([entry])
  })

  it('合并导入检查同 ID 冲突时读索引失败，不能把本地稿当成新文档覆盖', async () => {
    const backup = buildLibraryBackup({ docs: await loadAllDocEntries(), settings: DEFAULT_SETTINGS })
    backup.docs[0].doc.title = '备份中的旧标题'
    failNextRead('runbi:docs:index')
    const result = await useApp.getState().importLibraryBackup(backup, { mode: 'merge', restoreSettings: false })
    expect(result.ok).toBe(false)
    expect(await loadDoc('a')).toEqual(doc('a'))
  })

  it('读取正文异常会中止导出，并在提示中指出该篇文档', async () => {
    failNextRead('runbi:doc:a')
    expect(await useApp.getState().exportLibraryBackup()).toBeNull()
    expect(useApp.getState().toasts.at(-1)?.text).toContain('无法读取《现稿》的正文')
  })

  it('整库导出与编辑器按同样规则读取旧格式的上下文', async () => {
    await set('runbi:doc-context:a', { cards: [{ id: 'n', kind: 'note', text: '备注' }, null] })
    const [entry] = await loadAllDocEntries()
    expect(entry.context).toEqual(await loadDocContext('a'))
    expect(entry.context.cards).toMatchObject([{ text: '备注', enabled: true }])
  })

  it('整库导出与编辑器按同样规则读取旧格式的大纲', async () => {
    await set('runbi:doc-outline:a', { nodes: [{ id: 'o', title: '  引子  ', level: 3 }] })
    const [entry] = await loadAllDocEntries()
    expect(entry.outline).toEqual(await loadDocOutline('a'))
    expect(entry.outline.nodes).toMatchObject([{ title: '引子', level: 1 }])
  })

  it.each([
    ['runbi:doc-context:a', '上下文和笔记'],
    ['runbi:doc-outline:a', '大纲'],
  ])('导出读取 %s 失败时中止并提示，重试时允许旧文档缺少该项', async (key, label) => {
    failNextRead(key)
    expect(await useApp.getState().exportLibraryBackup()).toBeNull()
    expect(useApp.getState().toasts.at(-1)?.text).toContain(`无法读取《现稿》的${label}`)
    const backup = await useApp.getState().exportLibraryBackup()
    expect(backup?.docs).toMatchObject([{ doc: doc('a'), context: { cards: [] }, outline: { nodes: [] } }])
  })

  it('导出跳过确实缺失正文的孤立索引，保留其余文档', async () => {
    await saveDoc(doc('b'))
    await del('runbi:doc:a')
    expect(await loadAllDocEntries()).toMatchObject([{ doc: doc('b') }])
  })

  it('同 ID 合并时历史随备份另存，覆盖旧版备份清掉同 ID 和已移除文档的旧稿', async () => {
    await addDocVersion('a', version('backup'))
    const backup = buildLibraryBackup({ docs: await loadAllDocEntries(), settings: DEFAULT_SETTINGS })
    const parsed = parseLibraryBackup(serializeLibraryBackup(backup))
    if (!parsed.ok) throw new Error(parsed.error)
    await addDocVersion('a', version('local'))
    const { entries } = resolveBackupImportEntries(parsed.backup.docs, new Set(['a']), 'merge', () => 'b')
    await importLibraryEntries({ entries, mode: 'merge' })
    expect(await loadDocVersions('a')).toEqual([version('local'), version('backup')])
    expect(await loadDocVersions('b')).toEqual([version('backup')])
    const { doc: manuscript, context, outline } = backup.docs[0]
    await importLibraryEntries({ entries: [{ doc: manuscript, context, outline }], mode: 'replace' })
    expect(await loadDocVersions('a')).toEqual([])
    expect(await loadDocVersions('b')).toEqual([])
  })

  it('索引写入中断时正文一起回滚，避免恢复失败却已覆盖原稿', async () => {
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const request = put.call(this, value, key)
      if (key === 'runbi:docs:index') request.addEventListener('success', () => this.transaction.abort())
      return request
    })
    await expect(saveDoc({ ...doc('a'), title: '未提交的改动' })).rejects.toBeDefined()
    expect(await loadDoc('a')).toEqual(doc('a'))
    expect((await loadDocMetas())[0].title).toBe('现稿')
  })
})
