import { clear, set } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as storage from '../lib/storage'
import { useApp } from '../store'
import { makeRun, seedState } from './helpers'

const state = useApp.getState

async function prepareDraft() {
  await state().importText('第一段\n第二段', '初稿')
  const doc = state().doc!
  const second = doc.paragraphs[1].id
  state().setActiveParagraph(second)
  state().setParagraphText(second, '保存前刚写的内容')
  const saved = await state().saveVersion(doc.id, '第一版')
  if (!saved?.length) throw new Error('未能保存第一版')
  const [version] = saved
  state().setParagraphText(second, '正在修改的内容')
  return { docId: doc.id, second, version }
}

describe('文档版本', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    // 清空防抖队列，避免上一个用例的正文在下一个用例清库后才落盘。
    await state().exportLibraryBackup()
  })

  it('保存时取最新的内存稿，重启后当前稿与命名版本各自保留', async () => {
    const { docId, second, version } = await prepareDraft()
    await state().exportLibraryBackup()
    seedState()
    await state().hydrate()

    expect(state().doc?.paragraphs[1].text).toBe('正在修改的内容')
    expect(state().history.past).toHaveLength(0)
    const versions = await state().listVersions(docId)
    expect(versions).toEqual([version])
    expect(version).toMatchObject({
      name: '第一版',
      title: '初稿',
      activeParagraphId: second,
      automatic: false,
    })
    expect(version.paragraphs[1]).toEqual({ id: second, text: '保存前刚写的内容' })
  })

  it('恢复前自动留底，恢复后立即落盘并清除失效引用，支持整步撤销与重做', async () => {
    const { docId, second, version } = await prepareDraft()
    state().renameDoc('改稿')
    const third = state().insertParagraphBelow(second)!
    state().setParagraphText(third, '仅在改稿里出现')
    state().addParagraphsToContext([third])
    state().addNoteToContext('保留这条备注')
    state().addOutlineNode()
    const { doc: draft, outline } = state()
    expect(state().contextCards.some((c) => c.paragraphIds?.includes(third))).toBe(true)
    useApp.setState({ locatedRange: { from: 3, to: 3 } })

    expect(await state().restoreVersion(docId, version.id)).toBe(true)
    const restored = state().doc
    expect(restored).toMatchObject({
      id: docId,
      createdAt: draft!.createdAt,
      title: version.title,
      paragraphs: version.paragraphs,
    })
    expect(state().activeParagraphId).toBe(second)
    expect(state().locatedRange).toBeNull()
    expect(state().outline).toEqual(outline)
    expect(state().contextCards.some((c) => c.text === '保留这条备注')).toBe(true)
    expect(state().contextCards.some((c) => c.paragraphIds?.includes(third))).toBe(false)
    expect(await storage.loadDoc(docId)).toEqual(restored)
    // 确保恢复之前的待保存内容不会在下一次 flush 时把旧稿重新覆盖。
    await state().exportLibraryBackup()
    expect(await storage.loadDoc(docId)).toEqual(restored)
    const versions = await storage.loadDocVersions(docId)
    expect(versions).toHaveLength(2)
    expect(versions[0]).toMatchObject({
      automatic: true,
      title: '改稿',
      paragraphs: draft!.paragraphs,
      activeParagraphId: third,
    })
    expect(versions[1]).toEqual(version)

    state().undo()
    expect(state().doc).toMatchObject({ title: '改稿', paragraphs: draft!.paragraphs })
    expect(state().activeParagraphId).toBe(third)
    state().redo()
    expect(state().doc).toMatchObject({ title: '初稿', paragraphs: version.paragraphs })
  })

  it('只读时可浏览历史，禁止新增、删除和恢复', async () => {
    const { docId, version } = await prepareDraft()
    const draft = state().doc
    state().setReadOnly(true)
    expect(await state().saveVersion(docId, '只读稿')).toBeNull()
    expect(await state().deleteVersion(docId, version.id)).toBeNull()
    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(await state().listVersions(docId)).toEqual([version])
    expect(state().doc).toBe(draft)
  })

  it('有待处理的 AI 结果时拒绝恢复，保留结果与当前稿', async () => {
    const { docId, version, second } = await prepareDraft()
    const draft = state().doc
    const run = makeRun({ targetParagraphId: second })
    useApp.setState({ run })
    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(await state().listVersions(docId)).toEqual([version])
    expect(state().run).toBe(run)
    expect(state().doc).toBe(draft)
  })

  it('已删除的版本不能再恢复，也不应产生多余的自动版本', async () => {
    const { docId, version } = await prepareDraft()
    const draft = state().doc
    expect(await state().deleteVersion(docId, version.id)).toEqual([])
    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(await storage.loadDocVersions(docId)).toEqual([])
    expect(state().doc).toBe(draft)
  })

  it('自动留底失败时不替换正文，不污染撤销历史，尚未写盘的编辑仍能保存', async () => {
    const { docId, version } = await prepareDraft()
    const { doc, history } = state()
    vi.spyOn(storage, 'addDocVersion').mockRejectedValueOnce(new DOMException('空间不足', 'QuotaExceededError'))
    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().doc).toBe(doc)
    expect(state().history).toEqual(history)
    await state().exportLibraryBackup()
    expect(await storage.loadDoc(docId)).toEqual(doc)
    expect(await storage.loadDocVersions(docId)).toEqual([version])
  })

  it('导出遇到损坏的版本时指出文档名，拒绝生成缺稿的备份', async () => {
    const { docId } = await prepareDraft()
    await set(`runbi:doc-versions:${docId}`, [null])
    expect(await state().exportLibraryBackup()).toBeNull()
    expect(state().toasts.at(-1)?.text).toContain('《初稿》的历史版本')
  })

  it('恢复写入失败时移除本次留底，保留原稿和旧版本', async () => {
    const { docId, version } = await prepareDraft()
    await state().exportLibraryBackup()
    const draft = state().doc
    vi.spyOn(storage, 'saveDoc').mockRejectedValueOnce(new Error('写入失败'))
    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().doc).toBe(draft)
    expect(await storage.loadDoc(docId)).toEqual(draft)
    expect(await storage.loadDocVersions(docId)).toEqual([version])
  })

  it('自动留底过程中产生的新编辑不能被覆盖', async () => {
    const { docId, version, second } = await prepareDraft()
    const addVersion = storage.addDocVersion
    vi.spyOn(storage, 'addDocVersion').mockImplementationOnce(async (id, snapshot) => {
      const versions = await addVersion(id, snapshot)
      state().setParagraphText(second, '恢复期间的新内容')
      return versions
    })

    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().doc?.paragraphs[1].text).toBe('恢复期间的新内容')
    await state().exportLibraryBackup()
    expect(await storage.loadDoc(docId)).toEqual(state().doc)
    expect(await storage.loadDocVersions(docId)).toEqual([version])
  })

  it('自动留底期间切到另一篇，不能把恢复结果写到前台或后台标签', async () => {
    await state().createDoc('另一篇')
    const other = state().doc!
    const { docId, version } = await prepareDraft()
    const draft = state().doc
    const addVersion = storage.addDocVersion
    vi.spyOn(storage, 'addDocVersion').mockImplementationOnce(async (id, snapshot) => {
      const versions = await addVersion(id, snapshot)
      state().switchTab(other.id)
      return versions
    })

    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().doc).toEqual(other)
    expect(state().parkedTabs[docId].doc).toEqual(draft)
    await state().exportLibraryBackup()
    expect(await storage.loadDoc(docId)).toEqual(draft)
    expect(await storage.loadDoc(other.id)).toEqual(other)
    expect(await storage.loadDocVersions(docId)).toEqual([version])
  })

  it('恢复稿写盘完成时已切入只读，磁盘也要退回原稿', async () => {
    const { docId, version } = await prepareDraft()
    const draft = state().doc
    await state().exportLibraryBackup()
    const saveDoc = storage.saveDoc
    vi.spyOn(storage, 'saveDoc').mockImplementationOnce(async (doc) => {
      const metas = await saveDoc(doc)
      state().setReadOnly(true)
      return metas
    })

    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().readOnly).toBe(true)
    expect(state().doc).toBe(draft)
    expect(await storage.loadDoc(docId)).toEqual(draft)
    expect(await storage.loadDocVersions(docId)).toEqual([version])
  })

  it('恢复中断且原稿写回失败时保留救援副本并提示用户', async () => {
    const { docId, version } = await prepareDraft()
    await state().exportLibraryBackup()
    const draft = state().doc!
    const saveDoc = storage.saveDoc
    vi.spyOn(storage, 'saveDoc').mockImplementationOnce(async (doc) => {
      const metas = await saveDoc(doc)
      state().setReadOnly(true)
      return metas
    }).mockRejectedValueOnce(new Error('无法写回'))

    expect(await state().restoreVersion(docId, version.id)).toBe(false)
    expect(state().doc).toBe(draft)
    expect(state().toasts.at(-1)?.text).toContain('原稿未能写回')
    const versions = await storage.loadDocVersions(docId)
    expect(versions[0]).toMatchObject({ automatic: true, paragraphs: draft.paragraphs })
    expect(versions[1]).toEqual(version)
  })
})
