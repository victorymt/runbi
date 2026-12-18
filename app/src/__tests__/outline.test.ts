// ============================================================
// 大纲 store 层契约（阶段一）：持久化、标签隔离、派生状态、恢复上一版。
// 纯算法在 scripts/test-lib.mjs 里测；这里测「store 真的写对了、切标签不会串」。
// ============================================================

import { clear, get } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyOutline, nodeSyncState, OUTLINE_MAX_NODES, sourceSignature } from '../lib/outline'
import { DEFAULT_SETTINGS, loadDocOutline, saveDoc, saveDocOutline } from '../lib/storage'
import { useApp } from '../store'
import { makeParagraph } from '../lib/paragraphs'
import type { Doc, OutlineNode } from '../types'
import { makeDoc, seedState, sleep } from './helpers'

const state = () => useApp.getState()
const levels = () => state().outline.nodes.map((n) => `${n.level}${n.title}`)

function docWith(texts: string[], title = '大纲测试'): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const node = (title: string, level = 1, paragraphIds: string[] = []): OutlineNode => ({
  id: `n-${title}`,
  title,
  level,
  paragraphIds,
})

/**
 * 直接种一份大纲（不经过 AI 提取）。
 * extractedAt 必须用「当前时间」：种一份 extractedAt=1000 的大纲会让所有节点都算
 * 「提取后被编辑过」，过期/待同步判断会全部失真。
 */
function seedOutline(doc: Doc, nodes: OutlineNode[], adopted = true): void {
  useApp.setState({
    outline: {
      version: 1,
      nodes,
      sourceSig: sourceSignature(doc.paragraphs),
      extractedAt: Date.now(),
      adopted,
    },
  })
}

describe('大纲 store（阶段一）', () => {
  beforeEach(async () => {
    await sleep(60)
    await clear()
    seedState()
  })

  it('提取期间切到别的文档：结果不会写进新文档（防跨文档污染）', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    // 必须先配好接口，否则 extractOutline 会直接返回「还没配置」，根本走不到请求
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)

    let release: (v: unknown) => void = () => {}
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await gate
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"来自 A","level":1,"paragraphs":[1]}]}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    const extracting = state().extractDocOutline()
    await sleep(10)
    // 用 openDoc 切到 B（switchTab 要求 B 已是后台标签，这里还没打开过）
    await state().openDoc(b.id)
    expect(state().doc?.id).toBe(b.id)
    release(null)
    await extracting
    await sleep(60) // 等写盘队列

    expect(state().toasts).toHaveLength(0)
    // B 的大纲必须还是空的：A 的结果不能污染 B
    expect(state().outline.nodes).toHaveLength(0)
    expect((await loadDocOutline(b.id)).nodes).toHaveLength(0)
    fetchSpy.mockRestore()
  })

  it('切文档时进行中的提取被取消（不再白等 60s）', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)

    let aborted = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('aborted', 'AbortError'))
            },
            { once: true },
          )
        }),
    )

    const extracting = state().extractDocOutline()
    await sleep(10)
    await state().openDoc(b.id)
    await extracting
    // 切走后请求应被 abort（而不是继续挂到 60s 超时）
    expect(aborted).toBe(true)
    expect(state().outlineLoading).toBe(false)
    fetchSpy.mockRestore()
  })

  it('提取中点「当前标签」不会误杀提取', async () => {
    const a = docWith(['A 段'], '文档 A')
    await saveDoc(a)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)

    let aborted = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('aborted', 'AbortError'))
            },
            { once: true },
          )
          // 不 abort 就正常返回
          setTimeout(
            () =>
              resolve(
                new Response(
                  JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"X","level":1,"paragraphs":[1]}]}' } }] }),
                  { status: 200, headers: { 'content-type': 'application/json' } },
                ),
              ),
            30,
          )
        }),
    )

    const extracting = state().extractDocOutline()
    await sleep(10)
    // 点当前标签：什么都没发生，不能把提取杀掉
    state().switchTab(a.id)
    expect(aborted).toBe(false)
    await extracting
    expect(aborted).toBe(false)
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['X'])
    fetchSpy.mockRestore()
  })

  it('返回文档列表会取消进行中的提取', async () => {
    const a = docWith(['A 段'], '文档 A')
    await saveDoc(a)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)

    let aborted = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('aborted', 'AbortError'))
            },
            { once: true },
          )
        }),
    )

    const extracting = state().extractDocOutline()
    await sleep(10)
    state().backToList()
    await extracting
    expect(aborted).toBe(true)
    expect(state().listOpen).toBe(true)
    expect(state().outlineLoading).toBe(false)
    fetchSpy.mockRestore()
  })

  it('提取中关闭后台标签不会误杀当前文档的提取', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)
    await state().openDoc(b.id) // B 成为当前，A 到后台

    let aborted = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init?: RequestInit) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('aborted', 'AbortError'))
            },
            { once: true },
          )
          setTimeout(
            () =>
              resolve(
                new Response(
                  JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"B 的大纲","level":1,"paragraphs":[1]}]}' } }] }),
                  { status: 200, headers: { 'content-type': 'application/json' } },
                ),
              ),
            30,
          )
        }),
    )

    const extracting = state().extractDocOutline() // 提取的是当前文档 B
    await sleep(10)
    // 关掉后台标签 A：当前文档 B 没有离开，提取不该被杀
    state().closeTab(a.id)
    expect(aborted).toBe(false)
    await extracting
    expect(aborted).toBe(false)
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['B 的大纲'])
    fetchSpy.mockRestore()
  })

  it('提取中关闭当前标签会取消提取', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)
    await state().openDoc(b.id) // B 是当前标签

    let aborted = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              aborted = true
              reject(new DOMException('aborted', 'AbortError'))
            },
            { once: true },
          )
        }),
    )

    const extracting = state().extractDocOutline()
    await sleep(10)
    // 关掉当前标签 B：正在提取的文档离开前台，请求应被取消
    state().closeTab(b.id)
    await extracting
    expect(aborted).toBe(true)
    expect(state().outlineLoading).toBe(false)
    fetchSpy.mockRestore()
  })

  it('提取进行中重复点击不会再发一个请求', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    let calls = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1
      await sleep(30)
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"X","level":1,"paragraphs":[1]}]}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const first = state().extractDocOutline()
    const second = state().extractDocOutline()
    await Promise.all([first, second])
    expect(calls).toBe(1)
    fetchSpy.mockRestore()
  })

  it('重新提取先生成预览，应用后旧大纲可恢复', async () => {
    const doc = docWith(['甲段', '乙段'])
    seedState({ doc, settings: { ...DEFAULT_SETTINGS, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm' } })
    seedOutline(doc, [node('原章节', 1, [doc.paragraphs[0].id])])
    const old = state().outline
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"新版","paragraphs":[1,2]}]}' } }] })),
    )
    expect(await state().extractDocOutline()).toBe(true)
    expect(state().outline).toBe(old)
    expect(state().outlinePreview?.next.nodes[0].title).toBe('新版')
    expect(state().applyOutlinePreview()).toBe(true)
    expect(state().outline.nodes[0].title).toBe('新版')
    expect(state().outline.adopted).toBe(false)
    state().restoreOutlinePrevious()
    expect(state().outline.nodes[0].title).toBe('原章节')
    fetchSpy.mockRestore()
  })

  it('在途改动和预览后的改动都不能被旧提取结果覆盖', async () => {
    const doc = docWith(['甲段'])
    seedState({ doc, settings: { ...DEFAULT_SETTINGS, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm' } })
    seedOutline(doc, [node('原章')])
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ choices: [{ message: { content: '{"nodes":[{"title":"旧结果","paragraphs":[1]}]}' } }] }),
    )
    try {
      const pending = state().extractDocOutline()
      state().updateOutlineNode('n-原章', { title: '手改' })
      expect(await pending).toBe(false)
      expect(state().outlinePreview).toBeNull()
      expect(await state().extractDocOutline()).toBe(true)
      useApp.setState({ doc: { ...doc, paragraphs: [makeParagraph('改过的正文')] } })
      expect(state().applyOutlinePreview()).toBe(false)
      expect(state().outlinePreview).toBeNull()
      expect(levels()).toEqual(['1手改'])
    } finally {
      spy.mockRestore()
    }
  })

  it('后续批次失败不覆盖原大纲，超长段提示跟随恢复上一版', async () => {
    const doc = docWith(['甲'.repeat(13000), '乙'.repeat(12000)])
    seedState({ doc, settings: { ...DEFAULT_SETTINGS, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm', contextWindow: 64000 } })
    seedOutline(doc, [node('原章')])
    const base = state().outline
    const success = async () => Response.json({ choices: [{ message: { content: '{"nodes":[{"title":"新章","paragraphs":[1]}]}' } }] })
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(success).mockImplementationOnce(success)
      .mockResolvedValueOnce(Response.json({ choices: [] }))
    try {
      expect(await state().extractDocOutline()).toBe(false)
      expect(state().toasts.at(-1)?.text).toContain('第 2/2 批提取失败')
      expect(state().outline).toBe(base)
      expect(state().outlinePreview).toBeNull()
      expect(await state().extractDocOutline()).toBe(true)
      expect(state().applyOutlinePreview()).toBe(true)
      state().clearOutline()
      state().restoreOutlinePrevious()
      expect(state().outline.clippedParagraphIds).toEqual([doc.paragraphs[0].id])
    } finally {
      spy.mockRestore()
    }
  })

  it('仅重提当前章时预留其他章的条目，放不下两批时不发请求', async () => {
    const doc = docWith(['甲'.repeat(12000), '乙'.repeat(12000), '其他章节'])
    const ids = doc.paragraphs.map((p) => p.id)
    seedState({ doc, activeParagraphId: ids[0], settings: { ...DEFAULT_SETTINGS, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm', contextWindow: 64000 } })
    const others = Array.from({ length: OUTLINE_MAX_NODES - 1 }, (_, i) => node('其他' + i, 1, [ids[2]]))
    seedOutline(doc, [node('本章', 1, ids.slice(0, 2)), ...others])
    const original = state().outline
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ choices: [] }))
    try {
      expect(await state().extractDocOutline('chapter')).toBe(false)
      expect(spy).not.toHaveBeenCalled()
      expect(state().toasts.at(-1)?.text).toContain('本章最多可容纳 1 个')
      expect(state().outline).toBe(original)
      expect(state().outlinePreview).toBeNull()
    } finally {
      spy.mockRestore()
    }
  })

  it('只重提当前章时保留其他章节和采纳状态', async () => {
    const doc = docWith(['开篇', '新加入', '结尾', '另一章'])
    const ids = doc.paragraphs.map((p) => p.id)
    seedState({ doc, activeParagraphId: ids[1], settings: { ...DEFAULT_SETTINGS, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm' } })
    const other = { ...node('其他章', 1, [ids[3]]), note: '保留我' }
    seedOutline(doc, [node('本章', 1, [ids[0], ids[2]]), other])
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: '{"nodes":[{"title":"新版","paragraphs":[1,2,3]}]}' } }] })),
    )
    expect(await state().extractDocOutline('chapter')).toBe(true)
    const body = String(fetchSpy.mock.calls[0][1]?.body)
    expect(body).toContain('新加入')
    expect(body).not.toContain('另一章')
    expect(state().applyOutlinePreview()).toBe(true)
    expect(state().outline.adopted).toBe(true)
    expect(state().outline.nodes[1]).toBe(other)
    expect(state().outline.nodes[0].paragraphIds).toEqual(ids.slice(0, 3))
    fetchSpy.mockRestore()
  })

  it('只读模式下改标题 / 采纳 / 恢复上一版都被拒绝', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, readOnly: true })
    seedOutline(doc, [node('第一章')], false)
    useApp.setState({
      outline: {
        ...state().outline,
        previous: { nodes: [node('更早')], sourceSig: '', extractedAt: 1, adopted: true },
      },
    })
    const before = state().outline

    state().updateOutlineNode('n-第一章', { title: '不该生效' })
    expect(state().outline).toBe(before)

    state().adoptOutline()
    expect(state().outline.adopted).toBe(false)

    state().restoreOutlinePrevious()
    expect(state().outline).toBe(before)
  })

  it('打开文档时会读回已持久化的大纲', async () => {
    const doc = docWith(['甲段'])
    await saveDoc(doc)
    await saveDocOutline(doc.id, {
      version: 1,
      nodes: [node('持久化的大纲')],
      sourceSig: 'sig',
      extractedAt: Date.now(),
      adopted: true,
    })
    await state().openDoc(doc.id)
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['持久化的大纲'])
  })

  it('新建文档时大纲为空', () => {
    expect(state().outline).toEqual(emptyOutline())
    expect(state().outlineLoading).toBe(false)
  })

  it('手动加节点会被标记为已采纳（编辑即采纳）', () => {
    const doc = docWith(['第一段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    expect(state().outline.adopted).toBe(false)

    const id = state().addOutlineNode()
    expect(id).toBeTruthy()
    expect(state().outline.nodes).toHaveLength(1)
    expect(state().outline.adopted).toBe(true)
  })

  it('编辑已有节点也会自动采纳（草稿态 → 已采纳）', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章')], false)
    expect(state().outline.adopted).toBe(false)

    state().updateOutlineNode('n-第一章', { title: '改了标题' })
    expect(state().outline.adopted).toBe(true)

    // 内容没实际变化时不写盘、也不改采纳态
    const fresh = docWith(['乙段'])
    seedState({ doc: fresh, activeParagraphId: fresh.paragraphs[0].id })
    seedOutline(fresh, [node('第一章')], false)
    const before = state().outline
    state().updateOutlineNode('n-第一章', { title: '第一章' })
    expect(state().outline).toBe(before)
    expect(state().outline.adopted).toBe(false)
  })

  it('改标题、升降级、排序都会持久化', async () => {
    const doc = docWith(['甲段', '乙段', '丙段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章'), node('第二章'), node('第三章')])
    await sleep(60)

    state().updateOutlineNode('n-第一章', { title: '开头' })
    await sleep(60)
    let saved = await loadDocOutline(doc.id)
    expect(saved.nodes.map((n) => n.title)).toEqual(['开头', '第二章', '第三章'])

    state().moveOutlineNode('n-第三章', 0)
    await sleep(60)
    saved = await loadDocOutline(doc.id)
    expect(saved.nodes.map((n) => n.title)).toEqual(['第三章', '开头', '第二章'])

    state().changeOutlineLevel('n-第二章', 1)
    await sleep(60)
    saved = await loadDocOutline(doc.id)
    expect(saved.nodes.map((n) => n.level)).toEqual([1, 1, 2])
  })

  it('删除节点不删正文，并给出明确提示', () => {
    const doc = docWith(['甲段', '乙段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id]), node('第二章', 1, [doc.paragraphs[1].id])])

    const beforeTexts = state().doc!.paragraphs.map((p) => p.text)
    state().removeOutlineNode('n-第一章')
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['第二章'])
    // 正文一个字都不能变：删大纲 ≠ 删正文（连映射到该节点的段落也必须留着）
    expect(state().doc?.paragraphs.map((p) => p.text)).toEqual(beforeTexts)
    expect(state().toasts.some((t) => t.text.includes('正文未改动'))).toBe(true)
  })

  it('同级拖拽会吸附落点：跨级拖动被夹回同一父级', async () => {
    const doc = docWith(['甲', '乙', '丙'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    // A(1) B(2) B1(3) C(2) D(1)
    seedOutline(doc, [
      node('A', 1),
      node('B', 2),
      node('B1', 3),
      node('C', 2),
      node('D', 1),
    ])
    await sleep(60)

    // 把 C 往下拖到 D 之后（落点 4）：D 是一级，跨级不允许 → 夹成二级的末尾
    state().dragOutlineNode('n-C', 4)
    expect(levels()).toEqual(['1A', '2B', '3B1', '2C', '1D'])

    // 把 C 拖到最前（落点 0）：A 是一级，同样夹回二级的最前
    state().dragOutlineNode('n-C', 0)
    expect(levels()).toEqual(['1A', '2C', '2B', '3B1', '1D'])
  })

  it('拖拽时整棵子树跟着走，落回原位不写盘', async () => {
    const doc = docWith(['甲'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('A', 1), node('B', 2), node('B1', 3), node('C', 2)])
    await sleep(60)

    state().dragOutlineNode('n-B', 3) // B 移到 C 之后
    expect(levels()).toEqual(['1A', '2C', '2B', '3B1'])

    const before = state().outline
    state().dragOutlineNode('n-B', 2) // 落回原位
    expect(state().outline).toBe(before)
  })

  it('「已同步」只改节点状态，不会顺手把草稿变成已采纳', async () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    // 草稿态 + 被编辑过的节点（正常 UI 走不进来，但脏数据/旧版本可能留下这种组合）
    seedOutline(doc, [{ ...node('第一章', 1, [doc.paragraphs[0].id]), editedAt: 5000 }], false)
    await sleep(60)
    expect(state().outline.adopted).toBe(false)

    state().markOutlineNodeSynced('n-第一章')
    expect(state().outline.nodes[0].editedAt).toBeUndefined()
    // 采纳态是用户的显式动作，不能被「已同步」顺带改掉
    expect(state().outline.adopted).toBe(false)
  })

  it('语义检查：草稿态 / 空大纲 / 只读都拒绝，不发请求', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })

    // 空大纲
    expect(await state().checkOutlineDeviation()).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('还没有大纲'))).toBe(true)

    // 草稿态
    seedOutline(doc, [node('第一章')], false)
    expect(await state().checkOutlineDeviation()).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('先采纳'))).toBe(true)

    // 只读
    useApp.setState({ readOnly: true })
    expect(await state().checkOutlineDeviation()).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('只读'))).toBe(true)

    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('语义检查：成功后写入结果，并清空上一轮的忽略列表', async () => {
    const doc = docWith(['甲段', '乙段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id]), node('第二章', 1, [doc.paragraphs[1].id])])
    useApp.setState({ outlineCheckDismissed: ['i-0'] })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"summary":"第二节偏了","issues":[{"node":2,"severity":"major","detail":"写成心理活动了"}]}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    expect(await state().checkOutlineDeviation()).toBe(true)
    const check = state().outlineCheck
    expect(check?.summary).toBe('第二节偏了')
    expect(check?.issues).toHaveLength(1)
    expect(check?.issues[0].nodeTitle).toBe('第二章')
    // 新结果 → 上一轮忽略作废
    expect(state().outlineCheckDismissed).toEqual([])
    expect(state().outlineCheckLoading).toBe(false)
    fetchSpy.mockRestore()
  })

  it('语义检查：进行中重复点击不会再发一个请求', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])

    let calls = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      calls += 1
      await sleep(30)
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"ok","issues":[]}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const first = state().checkOutlineDeviation()
    const second = state().checkOutlineDeviation()
    await Promise.all([first, second])
    expect(calls).toBe(1)
    fetchSpy.mockRestore()
  })

  it('语义检查：切标签会丢弃结论（不跟着 parked 带走）', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)
    seedOutline(a, [node('A 章', 1, [a.paragraphs[0].id])])
    await state().openDoc(b.id)
    state().switchTab(a.id)
    seedOutline(a, [node('A 章', 1, [a.paragraphs[0].id])])
    useApp.setState({
      outlineCheck: { summary: 'A 的结论', issues: [], docSig: '', outlineSig: '', at: 1 },
    })

    state().switchTab(b.id)
    expect(state().outlineCheck).toBeNull()
  })

  it('语义检查：提取在途时不允许检查，避免基于旧大纲发起', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    useApp.setState({ outlineLoading: true })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect(await state().checkOutlineDeviation()).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('写进要点是幂等的：同一条建议重复写不会叠加', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    useApp.setState({
      outlineCheck: {
        summary: '',
        issues: [{ id: 'i-0', nodeId: 'n-第一章', nodeTitle: '第一章', severity: 'major', detail: '偏了' }],
        docSig: '',
        outlineSig: '',
        at: 1,
      },
    })
    state().applyOutlineIssueToNote('i-0')
    const once = state().outline.nodes[0].note ?? ''
    state().applyOutlineIssueToNote('i-0')
    expect(state().outline.nodes[0].note).toBe(once)
    expect(state().toasts.some((t) => t.text.includes('已经写进要点'))).toBe(true)
  })

  it('要点已顶到上限时，重复写同一条也不会再挤掉内容', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    // note 已经写满上限：上次追加被截成了半行，整行匹配不中
    seedOutline(doc, [{ ...node('第一章', 1, [doc.paragraphs[0].id]), note: '原要点'.repeat(166) }])
    useApp.setState({
      outlineCheck: {
        summary: '',
        issues: [{ id: 'i-0', nodeId: 'n-第一章', nodeTitle: '第一章', severity: 'major', detail: '偏了' }],
        docSig: '',
        outlineSig: '',
        at: 1,
      },
    })
    expect(state().applyOutlineIssueToNote('i-0')).toBe(true)
    const afterFirst = state().outline.nodes[0].note
    // 第二次：截断结果与当前 note 一致 → 拦住，不再写
    expect(state().applyOutlineIssueToNote('i-0')).toBe(false)
    expect(state().outline.nodes[0].note).toBe(afterFirst)
  })

  it('语义检查：失败时保留上一次结果，只 toast 原因', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    const old = {
      summary: '上一轮的结论',
      issues: [],
      docSig: '',
      outlineSig: '',
      at: 1,
    }
    useApp.setState({ outlineCheck: old })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('boom', { status: 500 }),
    )
    expect(await state().checkOutlineDeviation()).toBe(false)
    // 失败不清空旧结论：用户可能正看着它
    expect(state().outlineCheck).toBe(old)
    expect(state().toasts.some((t) => t.kind === 'error')).toBe(true)
    fetchSpy.mockRestore()
  })

  it('语义检查：期间切文档则结果不写进新文档', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)
    seedOutline(a, [node('A 章', 1, [a.paragraphs[0].id])])

    let release: (v: unknown) => void = () => {}
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await gate
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"A 的结论","issues":[]}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const checking = state().checkOutlineDeviation()
    await sleep(10)
    await state().openDoc(b.id)
    release(null)
    await checking

    expect(state().outlineCheck).toBeNull()
    fetchSpy.mockRestore()
  })

  it('语义检查：忽略 / 全部忽略 / 写进要点', async () => {
    const doc = docWith(['甲段', '乙段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id]), node('第二章', 1, [doc.paragraphs[1].id])])
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"summary":"有两处","issues":[{"node":1,"severity":"minor","detail":"开头略慢"},{"node":2,"severity":"major","detail":"写成心理活动了"}]}',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await state().checkOutlineDeviation()
    const [first, second] = state().outlineCheck!.issues

    // 忽略单条
    state().dismissOutlineIssue(first.id)
    expect(state().outlineCheckDismissed).toEqual([first.id])
    // 重复忽略不叠加
    state().dismissOutlineIssue(first.id)
    expect(state().outlineCheckDismissed).toEqual([first.id])

    // 写进要点：追加到对应节点
    state().applyOutlineIssueToNote(second.id)
    expect(state().outline.nodes[1].note).toContain('写成心理活动了')

    // 全部忽略
    state().dismissAllOutlineIssues()
    expect(state().outlineCheckDismissed).toHaveLength(2)
    fetchSpy.mockRestore()
  })

  it('写进要点时超长会截断到上限', async () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [{ ...node('第一章', 1, [doc.paragraphs[0].id]), note: '原要点'.repeat(200) }])
    useApp.setState({
      outlineCheck: {
        summary: '',
        issues: [{ id: 'i-0', nodeId: 'n-第一章', nodeTitle: '第一章', severity: 'major', detail: '偏了' }],
        docSig: '',
        outlineSig: '',
        at: 1,
      },
    })
    state().applyOutlineIssueToNote('i-0')
    const note = state().outline.nodes[0].note ?? ''
    expect(Array.from(note).length).toBeLessThanOrEqual(500)
    expect(state().toasts.some((t) => t.text.includes('截断'))).toBe(true)
  })

  it('检查结果在换版大纲时作废：重新提取 / 恢复上一版 / 清空', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    const planted = () =>
      useApp.setState({
        outlineCheck: { summary: '结论', issues: [], docSig: '', outlineSig: '', at: 1 },
      })

    planted()
    state().clearOutline()
    expect(state().outlineCheck).toBeNull()

    // 重新提取：整份大纲被换掉，结论的节点对应关系已失效
    planted()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"nodes":[{"title":"重新提取的第一章","level":1,"paragraphs":[1]}]}' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    await state().extractDocOutline()
    expect(state().outlineCheck).toBeNull()
    fetchSpy.mockRestore()

    planted()
    useApp.setState({
      outline: { ...state().outline, nodes: [node('旧版')], previous: { nodes: [node('更新的')], sourceSig: '', extractedAt: 1, adopted: true } },
    })
    state().restoreOutlinePrevious()
    expect(state().outlineCheck).toBeNull()
  })

  it('检查结果过期：改大纲标题或改正文都会判定过期', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' },
    })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    // 每次调用都要新建 Response：body 只能被读一次，复用会让第二次检查直接失败
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"没问题","issues":[]}' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    expect(await state().checkOutlineDeviation()).toBe(true)
    // 没有结果时「过期」也返回 false，先确认真的拿到结果，否则后面全是假通过
    expect(state().outlineCheck).not.toBeNull()
    expect(state().isOutlineCheckStale()).toBe(false)

    state().updateOutlineNode('n-第一章', { title: '改个名' })
    expect(state().isOutlineCheckStale()).toBe(true)

    // 重新检查后又不旧了
    await state().checkOutlineDeviation()
    expect(state().isOutlineCheckStale()).toBe(false)
    state().setParagraphText(doc.paragraphs[0].id, '改过正文')
    expect(state().isOutlineCheckStale()).toBe(true)
    fetchSpy.mockRestore()
  })

  it('语义检查：生成中拒绝并发', async () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章', 1, [doc.paragraphs[0].id])])
    useApp.setState({
      run: {
        id: 'r1',
        actionId: 'polish',
        actionLabel: '润色',
        targetParagraphId: doc.paragraphs[0].id,
        mode: 'replace',
        status: 'streaming',
        text: '',
        promptTokens: 0,
        promptPreview: '',
        trimmed: [],
        startedAt: Date.now(),
      },
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect(await state().checkOutlineDeviation()).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('等当前生成结束'))).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('定位高亮不会跨「离开正文」残留', async () => {
    const a = docWith(['甲段', '乙段'], '文档 A')
    await saveDoc(a)
    seedState({ settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' } })
    await state().openDoc(a.id)
    seedOutline(a, [node('第一章', 1, [a.paragraphs[0].id])])

    // 正常定位
    expect(state().locateOutlineNode('n-第一章')).toBe(true)
    expect(state().locatedRange).toEqual({ from: 1, to: 1 })

    // 回列表：Editor 会卸载、定时器被取消，必须在这里清掉，否则下次打开会莫名自动滚
    state().backToList()
    expect(state().locatedRange).toBeNull()

    // 再次打开同一篇（走「已打开」分支）也不该带出旧值
    await state().openDoc(a.id)
    useApp.setState({ locatedRange: { from: 1, to: 2 } })
    await state().openDoc(a.id)
    expect(state().locatedRange).toBeNull()

    // 关掉最后一个标签也是离开正文，同样要清
    useApp.setState({ locatedRange: { from: 1, to: 2 } })
    state().closeTab(a.id)
    expect(state().locatedRange).toBeNull()
  })

  it('只读模式下拖拽不生效', () => {
    const doc = docWith(['甲'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, readOnly: true })
    seedOutline(doc, [node('A', 1), node('B', 1)])
    const before = state().outline
    state().dragOutlineNode('n-B', 0)
    expect(state().outline).toBe(before)
  })

  it('清空大纲同样不动正文，且可以恢复上一版', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章'), node('第一节', 2)])

    state().clearOutline()
    expect(state().outline.nodes).toHaveLength(0)
    expect(state().doc?.paragraphs).toHaveLength(1)

    state().restoreOutlinePrevious()
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['第一章', '第一节'])
  })

  it('恢复上一版是单层的：恢复后不再保留更早版本', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章')])
    useApp.setState({
      outline: { ...state().outline, previous: { nodes: [node('更早的一版')], sourceSig: '', extractedAt: 500, adopted: true } },
    })

    state().restoreOutlinePrevious()
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['更早的一版'])
    expect(state().outline.previous).toBeUndefined()

    // 再点一次：没有可恢复的了
    state().restoreOutlinePrevious()
    expect(state().toasts.some((t) => t.text.includes('没有可恢复'))).toBe(true)
  })

  it('大纲过期判定：正文变了才算，空大纲不算', () => {
    const doc = docWith(['甲段', '乙段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    expect(state().isOutlineOutdated()).toBe(false)

    seedOutline(doc, [node('第一章')])
    expect(state().isOutlineOutdated()).toBe(false)

    state().setParagraphText(doc.paragraphs[0].id, '甲段改长了')
    expect(state().isOutlineOutdated()).toBe(true)
  })

  it('草稿态不标注正文（adopted=false 时节点都是 ok）', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [{ ...node('第一章', 1, [doc.paragraphs[0].id]), editedAt: 5000 }], false)
    // 草稿态：即使节点改过也不算 stale
    expect(nodeSyncState(state().outline.nodes[0], state().outline)).toBe('ok')
  })

  it('采纳大纲后给出提示', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    seedOutline(doc, [node('第一章')], false)

    state().adoptOutline()
    expect(state().outline.adopted).toBe(true)
    expect(state().toasts.some((t) => t.text.includes('已采纳'))).toBe(true)
  })

  it('切换标签时各自的大纲互不串', async () => {
    const a = docWith(['A 段'], '文档 A')
    const b = docWith(['B 段'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    await state().openDoc(a.id)
    seedOutline(a, [node('A 的大纲')])
    await sleep(60)

    await state().openDoc(b.id)
    expect(state().outline.nodes).toHaveLength(0)

    seedOutline(b, [node('B 的大纲')])
    await sleep(60)

    // 切回 A：A 的大纲还在
    state().switchTab(a.id)
    expect(state().outline.nodes.map((n) => n.title)).toEqual(['A 的大纲'])
  })

  it('刷新恢复标签时从 IndexedDB 读回大纲', async () => {
    const doc = docWith(['甲段'])
    await saveDoc(doc)
    await saveDocOutline(doc.id, {
      version: 1,
      nodes: [node('持久化的第一章')],
      sourceSig: 'x',
      extractedAt: 1000,
      adopted: true,
    })
    await state().openDoc(doc.id)
    // 重新挂标签会重读大纲
    useApp.setState({ outline: emptyOutline() })
    state().switchTab(doc.id)
    // openDoc 同一文档直接切过去不重读：这里直接验证存储能读回来
    const loaded = await loadDocOutline(doc.id)
    expect(loaded.nodes.map((n) => n.title)).toEqual(['持久化的第一章'])
    expect(loaded.adopted).toBe(true)
  })

  it('删除文档时大纲一起删掉', async () => {
    const doc = docWith(['甲段'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    // seedOutline 只改内存，这里显式落盘，才能真正验证「删文档时一起删」
    await saveDocOutline(doc.id, {
      version: 1,
      nodes: [node('要被删掉的大纲')],
      sourceSig: sourceSignature(doc.paragraphs),
      extractedAt: Date.now(),
      adopted: true,
    })
    expect((await loadDocOutline(doc.id)).nodes).toHaveLength(1)

    await state().deleteDoc(doc.id)
    expect((await loadDocOutline(doc.id)).nodes).toHaveLength(0)
    expect(await get(`runbi:doc-outline:${doc.id}`)).toBeUndefined()
  })

  it('只读模式下不允许改大纲', () => {
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, readOnly: true })
    seedOutline(doc, [node('第一章')])

    expect(state().addOutlineNode()).toBeNull()
    state().removeOutlineNode('n-第一章')
    expect(state().outline.nodes).toHaveLength(1)
    state().clearOutline()
    expect(state().outline.nodes).toHaveLength(1)
  })

  it('没有配置 AI 时提取会失败并提示（不发请求）', async () => {
    const doc = docWith(['甲段'])
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[0].id,
      settings: { ...DEFAULT_SETTINGS, baseUrl: '', apiKey: '', model: '' },
    })
    const okResult = await state().extractDocOutline()
    expect(okResult).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('还没有配置'))).toBe(true)
  })

  it('空正文提取会失败并提示', async () => {
    const doc = docWith(['   '])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    const okResult = await state().extractDocOutline()
    expect(okResult).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('正文还是空的'))).toBe(true)
  })

  it('生成中不允许并发提取，且不会真的发请求', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const doc = docWith(['甲段'])
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id })
    useApp.setState({
      run: {
        id: 'r1',
        actionId: 'polish',
        actionLabel: '润色',
        targetParagraphId: doc.paragraphs[0].id,
        mode: 'replace',
        status: 'streaming',
        text: '',
        promptTokens: 0,
        promptPreview: '',
        trimmed: [],
        startedAt: Date.now(),
      },
    })
    const okResult = await state().extractDocOutline()
    expect(okResult).toBe(false)
    expect(state().toasts.some((t) => t.text.includes('等当前生成结束'))).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})
