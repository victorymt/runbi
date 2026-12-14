// ============================================================
// 上下文卡片的持久化与可修改性（store 层）。
// 持久化只存「手动卡片 + 自动排除列表」；自动卡片是按当前段落重建的派生数据。
// 这里的用例都走真实 IndexedDB（fake-indexeddb）+ 重新打开文档，模拟刷新后的恢复。
// ============================================================

import { clear, set } from 'idb-keyval'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeParagraph } from '../lib/paragraphs'
import { DEFAULT_SETTINGS, loadDocContext, loadSettings, saveDoc, saveDocContext, saveOpenTabs } from '../lib/storage'
import { useApp } from '../store'
import type { Doc } from '../types'
import { makeDoc, seedState, sleep } from './helpers'

function docWith(texts: string[], title = '测试文档'): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const state = () => useApp.getState()

/** 等 IndexedDB 写入队列落盘（enqueueWrite 是串行 promise 链） */
async function flushWrites(ms = 40): Promise<void> {
  await sleep(ms)
}

const userCards = () => state().contextCards.filter((c) => c.source === 'user')

describe('上下文持久化', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  it('手动卡片 + 自动排除会按文档保存，重新打开后恢复（含停用状态）', async () => {
    const doc = docWith(['第一段', '第二段', '第三段'])
    await saveDoc(doc)
    await state().openDoc(doc.id)

    state().addNoteToContext('主角是女性，三十岁。', '人物设定')
    const noteId = userCards()[0].id
    state().addParagraphsToContext([doc.paragraphs[2].id])
    state().toggleContextCard(noteId) // 停用备注
    await flushWrites()

    // 模拟刷新：内存清空，IndexedDB 保留
    seedState()
    await state().openDoc(doc.id)

    const users = userCards()
    expect(users).toHaveLength(2)
    expect(users[0].label).toBe('人物设定')
    expect(users[0].text).toBe('主角是女性，三十岁。')
    expect(users[0].enabled).toBe(false)
    expect(users[1].paragraphIds).toEqual([doc.paragraphs[2].id])
    // 自动卡片由当前段落重建，不依赖持久化
    expect(state().contextCards.some((c) => c.source === 'auto')).toBe(true)
  })

  it('删掉的自动卡片刷新后仍不出现，点「恢复自动上下文」能加回来', async () => {
    const doc = docWith(['A', 'B', 'C'])
    await saveDoc(doc)
    await state().openDoc(doc.id)

    const autoForB = state().contextCards.find(
      (c) => c.source === 'auto' && c.paragraphIds?.includes(doc.paragraphs[1].id),
    )
    expect(autoForB).toBeTruthy()
    state().removeContextCard(autoForB!.id)
    expect(state().autoExcluded).toContain(doc.paragraphs[1].id)
    await flushWrites()

    seedState()
    await state().openDoc(doc.id)
    // 排除记录恢复：第二段不会作为自动卡回来
    expect(
      state().contextCards.some((c) => c.source === 'auto' && c.paragraphIds?.includes(doc.paragraphs[1].id)),
    ).toBe(false)
    expect(state().autoExcluded).toContain(doc.paragraphs[1].id)

    state().resetAutoExcluded()
    expect(state().autoExcluded).toEqual([])
    expect(
      state().contextCards.some((c) => c.source === 'auto' && c.paragraphIds?.includes(doc.paragraphs[1].id)),
    ).toBe(true)
  })

  it('切换目标后不会重复添加手动段落，也不能用自动卡绕过手动停用', async () => {
    const doc = docWith(['第一段', '第二段', '第三段'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    const id = doc.paragraphs[2].id
    state().addParagraphsToContext([id])
    state().rebuildAutoContext(1)
    const matching = () => state().contextCards.filter((c) => c.paragraphIds?.includes(id))
    expect(matching()).toHaveLength(1)
    expect(matching()[0].source).toBe('user')
    state().toggleContextCard(matching()[0].id)
    state().rebuildAutoContext(1)
    expect(matching().some((c) => c.enabled)).toBe(false)
  })

  it('删除文档会一起删掉它的上下文配置', async () => {
    const doc = docWith(['A'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addNoteToContext('这条笔记不该留下')
    await flushWrites()
    expect((await loadDocContext(doc.id)).cards).toHaveLength(1)

    await state().deleteDoc(doc.id)
    expect((await loadDocContext(doc.id)).cards).toHaveLength(0)
  })

  it('刷新恢复标签时，上下文跟着标签一起恢复', async () => {
    const doc = docWith(['甲', '乙'])
    await saveDoc(doc)
    await saveDocContext(doc.id, {
      version: 1,
      cards: [
        {
          id: 'c-note',
          kind: 'note',
          label: '语气要求',
          text: '语气克制，少用形容词。',
          source: 'user',
          enabled: true,
        },
      ],
      autoExcluded: [],
    })
    await saveOpenTabs({ tabIds: [doc.id], activeId: doc.id, listOpen: false })

    seedState()
    await state().hydrate()

    expect(state().doc?.id).toBe(doc.id)
    expect(userCards()).toHaveLength(1)
    expect(userCards()[0].text).toBe('语气克制，少用形容词。')
  })

  it('存储里的悬空段落引用在打开文档时被清掉', async () => {
    const doc = docWith(['真实段落'])
    await saveDoc(doc)
    await saveDocContext(doc.id, {
      version: 1,
      cards: [
        {
          id: 'gone-card',
          kind: 'paragraphs',
          label: '已经不存在的段落',
          paragraphIds: ['paragraph-that-was-deleted'],
          source: 'user',
          enabled: true,
        },
        { id: 'keep-note', kind: 'note', label: '保留', text: '备注', source: 'user', enabled: true },
      ],
      autoExcluded: ['paragraph-that-was-deleted'],
    })

    await state().openDoc(doc.id)
    expect(userCards().map((c) => c.id)).toEqual(['keep-note'])
    expect(state().autoExcluded).toEqual([])
  })
})

describe('上下文可修改性', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  it('备注可以改正文和标题；清空正文会被拒绝', async () => {
    const doc = docWith(['A'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addNoteToContext('旧内容', '旧标题')
    const id = userCards()[0].id

    state().updateContextCard(id, { text: '新内容', label: '新标题' })
    expect(userCards()[0].text).toBe('新内容')
    expect(userCards()[0].label).toBe('新标题')

    const before = userCards()[0].text
    state().updateContextCard(id, { text: '   ' })
    expect(userCards()[0].text).toBe(before)
    expect(state().toasts.some((t) => t.text.includes('备注内容不能为空'))).toBe(true)
  })

  it('清空标题会回到该类卡片的默认标题，而不是静默保留旧标题', async () => {
    const doc = docWith(['A'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addNoteToContext('旧内容', '旧标题')
    const id = userCards()[0].id

    state().updateContextCard(id, { label: '   ' })
    expect(userCards()[0].label).toBe('备注')
  })

  it('超长备注在加入时按上限截断（避免刷新后被静默截短）', async () => {
    const doc = docWith(['A'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addNoteToContext('长'.repeat(30000), '长备注')
    // CARD_TEXT_MAX = 20000：入口就截断，不用等 reload 才发现内容变短
    expect(Array.from(userCards()[0].text ?? '').length).toBe(20000)
  })

  it('自动卡片不开放编辑（内容由文档决定）', async () => {
    const doc = docWith(['A', 'B'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    const auto = state().contextCards.find((c) => c.source === 'auto')
    expect(auto).toBeTruthy()

    state().updateContextCard(auto!.id, { text: '想改自动卡', label: '想改标题' })
    const after = state().contextCards.find((c) => c.id === auto!.id)
    expect(after?.label).toBe(auto!.label)
  })

  it('手动卡片可以排序，且顺序会被持久化', async () => {
    const doc = docWith(['A', 'B', 'C', 'D'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addParagraphsToContext([doc.paragraphs[2].id, doc.paragraphs[3].id])
    const [first, second] = userCards()
    expect(first.paragraphIds).toEqual([doc.paragraphs[2].id])

    state().moveContextCard(second.id, -1)
    expect(userCards().map((c) => c.id)).toEqual([second.id, first.id])
    // 已经在最上面：再上移没变化
    state().moveContextCard(second.id, -1)
    expect(userCards().map((c) => c.id)).toEqual([second.id, first.id])
    await flushWrites()

    seedState()
    await state().openDoc(doc.id)
    expect(userCards().map((c) => c.id)).toEqual([second.id, first.id])
  })

  it('设置里的自动窗口越界 / 脏值会被夹到合法范围', async () => {
    await set('runbi:settings', { ...DEFAULT_SETTINGS, autoPrev: 99, autoNext: -3 })
    const loaded = await loadSettings()
    expect(loaded.autoPrev).toBe(9)
    expect(loaded.autoNext).toBe(0)

    await set('runbi:settings', { ...DEFAULT_SETTINGS, autoPrev: '3', autoNext: 1.5 })
    const loaded2 = await loadSettings()
    // 非整数 / 字符串类型不当真，回退默认值（3 / 1）
    expect(loaded2.autoPrev).toBe(3)
    expect(loaded2.autoNext).toBe(1)

    // 其余数值设置读回时也要夹：越界值不能原样进入请求参数
    await set('runbi:settings', {
      ...DEFAULT_SETTINGS,
      temperature: 9,
      maxTokens: 99999999,
      contextWindow: 5,
    })
    const loaded3 = await loadSettings()
    expect(loaded3.temperature).toBe(2)
    expect(loaded3.maxTokens).toBe(32768)
    expect(loaded3.contextWindow).toBe(1000)
  })

  it('改自动窗口设置后当前段落的自动卡立即按新窗口重建', async () => {
    const doc = docWith(['A', 'B', 'C', 'D'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    // 默认前 3 后 1：目标第 1 段只自动带后文第 2 段
    expect(state().contextCards.filter((c) => c.source === 'auto')).toHaveLength(1)

    state().updateSettings({ autoPrev: 0, autoNext: 2 })
    const autos = state().contextCards.filter((c) => c.source === 'auto')
    expect(autos.map((c) => c.paragraphIds?.[0])).toEqual([doc.paragraphs[1].id, doc.paragraphs[2].id])
  })

  it('设置里被写入越界窗口时，重建也按上限夹取（前后两侧）', async () => {
    // 30 段、目标在第 16 段：前后都足够长，能真正测到上界夹取
    const doc = docWith(Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段`))
    await saveDoc(doc)
    await state().openDoc(doc.id)
    // 绕过 updateSettings 的清洗（模拟导入设置 / 别的入口写脏值）
    useApp.setState({ settings: { ...DEFAULT_SETTINGS, autoPrev: 99, autoNext: 99 } })
    state().setActiveParagraph(doc.paragraphs[15].id)

    const autos = state().contextCards.filter((c) => c.source === 'auto')
    const prevAutos = autos.filter((c) => c.label.startsWith('前文'))
    const nextAutos = autos.filter((c) => c.label.startsWith('后文'))
    expect(prevAutos).toHaveLength(9) // AUTO_PREV_MAX
    expect(nextAutos).toHaveLength(5) // AUTO_NEXT_MAX
  })

  it('超长备注被截断时会给出提示', async () => {
    const doc = docWith(['A'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    state().addNoteToContext('长'.repeat(30000), '长备注')
    expect(state().toasts.some((t) => t.text.includes('已截断'))).toBe(true)
  })

  it('自动上下文窗口可配置（前 2 后 0）', async () => {
    // 目标段放在第 5 段：前 2 段 = 第 3、4 段，和默认前 3（第 2、3、4 段）能区分开
    const doc = docWith(['A', 'B', 'C', 'D', 'E', 'F'])
    await saveDoc(doc)
    await state().openDoc(doc.id)
    useApp.setState({
      settings: { ...DEFAULT_SETTINGS, autoPrev: 2, autoNext: 0 },
    })
    state().setActiveParagraph(doc.paragraphs[4].id)

    const autos = state().contextCards.filter((c) => c.source === 'auto')
    expect(autos.map((c) => c.paragraphIds?.[0])).toEqual([doc.paragraphs[2].id, doc.paragraphs[3].id])
  })
})
