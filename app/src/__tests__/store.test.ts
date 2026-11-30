// ============================================================
// store 的持久化行为测试（fake-indexeddb + 真实防抖计时器）。
// 覆盖的都是「并发/时序」类问题：这类 bug 靠肉眼审代码很容易漏。
// ============================================================

import { clear } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SAVE_DEBOUNCE_MS, useApp } from '../store'
import { INSTRUCTION_MAX } from '../lib/actions'
import { loadDoc, loadDocMetas, loadSettings, saveDoc } from '../lib/storage'
import { makeDoc, seedState, sleep } from './helpers'

describe('store 持久化', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  /**
   * 回归用例：编辑后立刻删文档，推迟的保存不能把已删除的文档写回来。
   */
  it('编辑后立刻删除文档，延迟保存不会把它写回来', async () => {
    const doc = makeDoc('原始内容')
    await saveDoc(doc)
    useApp.setState({ doc, activeParagraphId: doc.paragraphs[0].id })

    // 触发 500ms 防抖保存，但不等它触发就删掉
    useApp.getState().setParagraphText(doc.paragraphs[0].id, '改过的内容')
    await useApp.getState().deleteDoc(doc.id)

    // 越过防抖时间，确认没有任何补写
    await sleep(SAVE_DEBOUNCE_MS + 150)

    expect(await loadDoc(doc.id)).toBeNull()
    expect((await loadDocMetas()).some((m) => m.id === doc.id)).toBe(false)
  })

  /**
   * 回归用例：新建文档前必须先把上一条待保存的改动落盘，
   * 否则新建时自己的 saveDoc 会和 flush 并发，互相覆盖索引快照。
   */
  it('新建文档前会把上一条待保存的改动先行落盘', async () => {
    const docA = makeDoc('A 原始内容')
    await saveDoc(docA)
    useApp.setState({ doc: docA, activeParagraphId: docA.paragraphs[0].id })
    useApp.getState().setParagraphText(docA.paragraphs[0].id, 'A 的改动')

    await useApp.getState().createDoc('B')

    expect((await loadDoc(docA.id))?.paragraphs[0].text).toBe('A 的改动')
    expect((await loadDocMetas()).length).toBe(2)
  })

  it('并发新建文档不会让索引丢条目', async () => {
    await Promise.all([
      useApp.getState().createDoc('A'),
      useApp.getState().createDoc('B'),
      useApp.getState().createDoc('C'),
    ])
    const metas = await loadDocMetas()
    expect(metas.length).toBe(3)
  })

  it('连续快速改设置，落盘的是最后一次的值', async () => {
    for (let i = 0; i < 5; i += 1) {
      useApp.getState().updateSettings({ baseUrl: `https://x${i}.example.com/v1` })
    }
    // 写入是异步的：轮询等待真正落盘，而不是靠经验值 sleep
    await vi.waitFor(async () => {
      expect((await loadSettings()).baseUrl).toBe('https://x4.example.com/v1')
    })
  })
})

describe('store 动作管理', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  it('saveAction 会把超长提示词截断，内存态与持久化态一致', async () => {
    useApp.getState().saveAction({
      id: 'act-long',
      label: '长文',
      hint: '',
      instruction: '长'.repeat(INSTRUCTION_MAX + 300),
      defaultMode: 'replace',
    })

    const inMemory = useApp.getState().settings.actions.find((a) => a.id === 'act-long')
    expect(inMemory?.instruction.length).toBe(INSTRUCTION_MAX)

    await vi.waitFor(async () => {
      const onDisk = (await loadSettings()).actions.find((a) => a.id === 'act-long')
      expect(onDisk?.instruction.length).toBe(INSTRUCTION_MAX)
    })
  })

  it('至少保留一个动作，删到最后一个会被拒绝', () => {
    useApp.setState({
      settings: {
        ...useApp.getState().settings,
        actions: [{ id: 'only', label: '唯一', hint: '', instruction: '提示词', defaultMode: 'replace' }],
      },
    })

    useApp.getState().deleteAction('only')

    expect(useApp.getState().settings.actions.length).toBe(1)
    expect(useApp.getState().toasts.some((t) => t.text === '至少要保留一个动作')).toBe(true)
  })

  it('删除不存在的动作不会谎报成功，也不会误报「至少保留一个」', () => {
    useApp.getState().deleteAction('not-exists')

    expect(useApp.getState().settings.actions).toHaveLength(5)
    // 这两种提示都不该出现
    expect(useApp.getState().toasts.some((t) => t.text === '已删除动作')).toBe(false)
    expect(useApp.getState().toasts.some((t) => t.text === '至少要保留一个动作')).toBe(false)
  })

  it('只剩一个动作时删不存在的 id 也不会误报「至少保留一个」', () => {
    useApp.setState({
      settings: {
        ...useApp.getState().settings,
        actions: [{ id: 'only', label: '唯一', hint: '', instruction: '提示词', defaultMode: 'replace' }],
      },
    })

    useApp.getState().deleteAction('ghost')

    expect(useApp.getState().settings.actions).toHaveLength(1)
    expect(useApp.getState().toasts.some((t) => t.text === '至少要保留一个动作')).toBe(false)
  })

  it('resetActions 把动作列表恢复成内置默认值', () => {
    useApp.getState().deleteAction('expand')
    expect(useApp.getState().settings.actions.some((a) => a.id === 'expand')).toBe(false)

    useApp.getState().resetActions()

    const ids = useApp.getState().settings.actions.map((a) => a.id)
    expect(ids).toEqual(['polish', 'rewrite', 'continue', 'expand', 'shorten'])
  })
})
