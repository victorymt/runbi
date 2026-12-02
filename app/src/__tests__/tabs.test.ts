// ============================================================
// 多文档标签页的 store 行为测试。
//
// 核心不变量：
// 1. 同一篇文档最多一个标签；再次打开只是切过去
// 2. 切换标签保留各自的 activeParagraphId / 上下文卡片
// 3. 编辑只作用于激活文档，后台文档的内容不会被串改
// 4. 关闭 / 删除文档时标签同步收敛，最后一个标签关掉就回列表
// ============================================================

import { clear } from 'idb-keyval'
import { emptyOutline } from '../lib/outline'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useApp } from '../store'
import { makeParagraph } from '../lib/paragraphs'
import { loadOpenTabs, saveDoc, saveOpenTabs } from '../lib/storage'
import type { Doc } from '../types'
import { makeDoc, makeRun, seedState } from './helpers'

function docWith(texts: string[]): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const state = () => useApp.getState()

async function openFresh(doc: Doc): Promise<void> {
  await saveDoc(doc)
  await state().openDoc(doc.id)
}

describe('多文档标签页', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  it('打开多篇文档各占一个标签，切换后各自的光标位置还在', async () => {
    const a = docWith(['A1', 'A2'])
    const b = docWith(['B1', 'B2'])
    await openFresh(a)
    expect(state().tabIds).toEqual([a.id])

    // 把光标停在 A 的第 2 段
    state().setActiveParagraph(a.paragraphs[1].id)
    expect(state().activeParagraphId).toBe(a.paragraphs[1].id)

    await openFresh(b)
    expect(state().tabIds).toEqual([a.id, b.id])
    expect(state().doc?.id).toBe(b.id)

    // 切回 A：光标仍在第 2 段（不是回到第 1 段）
    state().switchTab(a.id)
    expect(state().doc?.id).toBe(a.id)
    expect(state().activeParagraphId).toBe(a.paragraphs[1].id)
  })

  it('重复打开同一篇文档只是切过去，不会多出一个标签', async () => {
    const a = docWith(['A1'])
    const b = docWith(['B1'])
    await openFresh(a)
    await openFresh(b)
    expect(state().tabIds).toHaveLength(2)

    // b 是当前激活的，再从列表点 a（a 在后台）
    await state().openDoc(a.id)
    expect(state().tabIds).toEqual([a.id, b.id])
    expect(state().doc?.id).toBe(a.id)

    // 再点一次当前激活的那篇
    await state().openDoc(a.id)
    expect(state().tabIds).toEqual([a.id, b.id])
  })

  it('编辑只作用于激活文档，后台文档的内容不会被串改', async () => {
    const a = docWith(['A1'])
    const b = docWith(['B1'])
    await openFresh(a)
    await openFresh(b)

    state().setParagraphText(b.paragraphs[0].id, 'B 改过了')
    state().switchTab(a.id)

    // 切到 A 后，A 的正文没有变化
    expect(state().doc?.paragraphs[0].text).toBe('A1')
    // 再切回 B，B 的改动还在
    state().switchTab(b.id)
    expect(state().doc?.paragraphs[0].text).toBe('B 改过了')
  })

  it('关闭激活标签自动切到另一个，并还原那篇的段落光标', async () => {
    const a = docWith(['A1', 'A2'])
    const b = docWith(['B1', 'B2'])
    await openFresh(a)
    // A 的光标停在第二段
    state().setActiveParagraph(a.paragraphs[1].id)
    await openFresh(b)
    expect(state().doc?.id).toBe(b.id)

    state().closeTab(b.id)

    expect(state().tabIds).toEqual([a.id])
    expect(state().doc?.id).toBe(a.id)
    // 关键：不是回到第 1 段，而是 A 原来的位置
    expect(state().activeParagraphId).toBe(a.paragraphs[1].id)
    expect(state().parkedTabs[b.id]).toBeUndefined()
  })

  it('关掉最后一个标签回到文档列表', async () => {
    const a = docWith(['A1'])
    await openFresh(a)

    state().closeTab(a.id)

    expect(state().tabIds).toEqual([])
    expect(state().doc).toBeNull()
    expect(state().listOpen).toBe(true)
  })

  it('回列表不关闭标签，再点同一篇只是切回编辑器', async () => {
    const a = docWith(['A1'])
    await openFresh(a)

    state().backToList()
    expect(state().listOpen).toBe(true)
    expect(state().tabIds).toEqual([a.id])
    expect(state().doc?.id).toBe(a.id)

    await state().openDoc(a.id)
    expect(state().listOpen).toBe(false)
    expect(state().tabIds).toEqual([a.id])
  })

  it('回列表会中断生成，不让请求在后台空跑', () => {
    const a = docWith(['A1'])
    seedState({
      doc: a,
      activeParagraphId: a.paragraphs[0].id,
      tabIds: [a.id],
      run: makeRun({ status: 'streaming', text: '半截' }),
    })

    state().backToList()

    expect(state().run).toBeNull()
    expect(state().listOpen).toBe(true)
    expect(state().tabIds).toEqual([a.id])
  })

  it('删除文档会关掉它对应的标签（后台的也会）', async () => {
    const a = docWith(['A1'])
    const b = docWith(['B1'])
    await openFresh(a)
    await openFresh(b)
    state().switchTab(a.id) // 激活 a，b 在后台

    await state().deleteDoc(b.id)
    expect(state().tabIds).toEqual([a.id])
    expect(state().parkedTabs[b.id]).toBeUndefined()

    await state().deleteDoc(a.id)
    expect(state().tabIds).toEqual([])
    expect(state().listOpen).toBe(true)
  })

  it('切到刷新恢复出来的标签时，会自动补上上下文卡片', () => {
    const a = docWith(['A1', 'A2'])
    const b = docWith(['B1'])
    // 模拟刷新恢复出来的后台标签：它有正文，但上下文卡片是空的
    seedState({
      doc: b,
      activeParagraphId: b.paragraphs[0].id,
      tabIds: [a.id, b.id],
      parkedTabs: {
        [a.id]: {
          doc: a,
          activeParagraphId: a.paragraphs[0].id,
          contextCards: [],
          autoExcluded: [],
          outline: emptyOutline(),
          history: { past: [], future: [] },
        },
      },
    })

    state().switchTab(a.id)

    // A 的第 2 段会作为「后文」自动进入上下文，否则直接点润色只会带目标段
    expect(state().contextCards.some((c) => c.source === 'auto')).toBe(true)
  })

  describe('跨刷新保留', () => {
    it('刷新后恢复上次打开的标签和激活项', async () => {
      const a = docWith(['A1'])
      const b = docWith(['B1'])
      await saveDoc(a)
      await saveDoc(b)
      await saveOpenTabs({ tabIds: [a.id, b.id], activeId: b.id, listOpen: false })

      // 模拟一次全新启动：store 先清空，再走 hydrate
      seedState()
      await state().hydrate()

      expect(state().tabIds).toEqual([a.id, b.id])
      expect(state().doc?.id).toBe(b.id)
      expect(state().parkedTabs[a.id]?.doc.id).toBe(a.id)
      expect(state().listOpen).toBe(false)
    })

    it('已被删除的文档不会被恢复，激活项失效时回退到第一个', async () => {
      const a = docWith(['A1'])
      await saveDoc(a)
      await saveOpenTabs({ tabIds: [a.id, 'ghost-doc'], activeId: 'ghost-doc', listOpen: false })

      seedState()
      await state().hydrate()

      expect(state().tabIds).toEqual([a.id])
      expect(state().doc?.id).toBe(a.id)
    })

    it('持久化里有重复的标签 id 时不会恢复出重复标签', async () => {
      const a = docWith(['A1'])
      await saveDoc(a)
      await saveOpenTabs({ tabIds: [a.id, a.id], activeId: a.id, listOpen: false })

      seedState()
      await state().hydrate()

      expect(state().tabIds).toEqual([a.id])
    })

    it('关闭标签后快照立即更新，刷新不会把关掉的标签带回来', async () => {
      const a = docWith(['A1'])
      const b = docWith(['B1'])
      await openFresh(a)
      await openFresh(b)

      state().closeTab(a.id)

      await vi.waitFor(async () => {
        const saved = await loadOpenTabs()
        expect(saved?.tabIds).toEqual([b.id])
        expect(saved?.activeId).toBe(b.id)
      })
    })

    it('停在文档列表的状态也会被记住', async () => {
      const a = docWith(['A1'])
      await openFresh(a)
      state().backToList()

      await vi.waitFor(async () => {
        expect((await loadOpenTabs())?.listOpen).toBe(true)
      })

      seedState()
      await state().hydrate()
      expect(state().listOpen).toBe(true)
      expect(state().tabIds).toEqual([a.id])
    })
  })
})
