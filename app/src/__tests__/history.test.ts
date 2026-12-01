// ============================================================
// 撤销 / 重做的 store 行为测试。
// 覆盖的是「用户能直接撞上」的时序和原子性：连续输入怎么合并、回车/退格是否一步撤销、
// 接受 AI 结果能不能退、多标签会不会串历史、只读模式是否锁住。纯栈逻辑在 test-lib.mjs。
// ============================================================

import { clear } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HISTORY_COALESCE_MS } from '../lib/history'
import { makeParagraph } from '../lib/paragraphs'
import { saveDoc } from '../lib/storage'
import { useApp } from '../store'
import type { Doc, ParkedTab } from '../types'
import { makeDoc, makeRun, seedState } from './helpers'

function docWith(texts: string[], title = '测试文档'): Doc {
  const base = makeDoc(texts[0] ?? '')
  return { ...base, title, paragraphs: texts.map((t) => makeParagraph(t)) }
}

const state = () => useApp.getState()

function seedDoc(doc: Doc, activeIndex = 0): void {
  seedState({ doc, activeParagraphId: doc.paragraphs[activeIndex]?.id ?? null })
}

const textAt = (index = 0): string => state().doc?.paragraphs[index]?.text ?? ''

describe('撤销 / 重做', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('编辑后能撤销回上一版，再重做回来', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    state().setParagraphText(pid, '改过')
    expect(textAt()).toBe('改过')
    expect(state().history.past).toHaveLength(1)

    state().undo()
    expect(textAt()).toBe('原文')
    expect(state().history.past).toHaveLength(0)
    expect(state().history.future).toHaveLength(1)

    state().redo()
    expect(textAt()).toBe('改过')
    expect(state().history.future).toHaveLength(0)
  })

  it('连续输入合并成一步；停顿超过窗口后再另起一步', () => {
    vi.useFakeTimers()
    const doc = docWith(['a'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    vi.setSystemTime(10_000)
    state().setParagraphText(pid, 'ab')
    vi.setSystemTime(10_000 + HISTORY_COALESCE_MS - 50)
    state().setParagraphText(pid, 'abc')
    expect(state().history.past).toHaveLength(1)

    vi.setSystemTime(10_000 + HISTORY_COALESCE_MS * 3)
    state().setParagraphText(pid, 'abcd')
    expect(state().history.past).toHaveLength(2)

    // 第一下撤销只退最后那一串独立输入
    state().undo()
    expect(textAt()).toBe('abc')
    // 再撤销才退到整串连续输入之前
    state().undo()
    expect(textAt()).toBe('a')
  })

  it('撤销之后再编辑会清空重做栈', () => {
    const doc = docWith(['a'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    state().setParagraphText(pid, 'ab')
    state().undo()
    expect(state().history.future).toHaveLength(1)

    state().setParagraphText(pid, 'ax')
    expect(state().history.future).toHaveLength(0)
    state().redo()
    expect(textAt()).toBe('ax')
  })

  it('回车切段是一步撤销：撤销后整段原文回来', () => {
    const doc = docWith(['前半后半'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    state().splitParagraph(pid, ['前半', '后半'])
    expect(state().doc?.paragraphs).toHaveLength(2)
    expect(state().history.past).toHaveLength(1)

    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(1)
    expect(textAt()).toBe('前半后半')

    state().redo()
    expect(state().doc?.paragraphs).toHaveLength(2)
    expect(textAt(1)).toBe('后半')
  })

  it('段首退格合并是一步撤销：撤销后两段都回来', () => {
    const doc = docWith(['上一段', '下一段'])
    seedDoc(doc)
    const second = state().doc!.paragraphs[1].id

    expect(state().mergeParagraphUp(second)).toBe(true)
    expect(state().doc?.paragraphs).toHaveLength(1)
    expect(textAt()).toBe('上一段下一段')
    expect(state().history.past).toHaveLength(1)

    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(2)
    expect(textAt(0)).toBe('上一段')
    expect(textAt(1)).toBe('下一段')
  })

  it('删除段落 / 改标题也能撤销', () => {
    const doc = docWith(['A', 'B'])
    seedDoc(doc)
    const second = state().doc!.paragraphs[1].id

    state().removeParagraph(second)
    expect(state().doc?.paragraphs).toHaveLength(1)
    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(2)
    expect(textAt(1)).toBe('B')

    state().renameDoc('新标题')
    expect(state().doc?.title).toBe('新标题')
    state().undo()
    expect(state().doc?.title).toBe('测试文档')
  })

  it('接受 AI 结果（替换 / 插入）都能一步撤销', () => {
    const doc = docWith(['原文段落'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    useApp.setState({
      run: makeRun({ targetParagraphId: pid, mode: 'replace', status: 'done', text: 'AI 改写的段落' }),
    })
    state().acceptRun()
    expect(textAt()).toBe('AI 改写的段落')
    state().undo()
    expect(textAt()).toBe('原文段落')

    useApp.setState({
      run: makeRun({ targetParagraphId: pid, mode: 'append', status: 'done', text: 'AI 新增的一段' }),
    })
    state().acceptRun()
    expect(state().doc?.paragraphs).toHaveLength(2)
    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(1)
  })

  it('切换标签各自保留历史，撤销只作用于当前文档', async () => {
    const a = docWith(['A1', 'A2'], '文档 A')
    const b = docWith(['B1'], '文档 B')
    await saveDoc(a)
    await saveDoc(b)
    await state().openDoc(a.id)

    const aPid = state().doc!.paragraphs[0].id
    state().setParagraphText(aPid, 'A1 改过')
    await state().openDoc(b.id) // A 转入后台，它的历史跟着一起挂起

    const bPid = state().doc!.paragraphs[0].id
    state().setParagraphText(bPid, 'B1 改过')
    state().undo() // 只撤销 B
    expect(textAt()).toBe('B1')

    state().switchTab(a.id)
    expect(textAt()).toBe('A1 改过')
    state().undo() // 撤销 A 自己的历史
    expect(textAt()).toBe('A1')

    // 切回 B：B 的撤销结果和重做栈都还在
    state().switchTab(b.id)
    expect(textAt()).toBe('B1')
    expect(state().history.future).toHaveLength(1)
  })

  it('撤销后 updatedAt 会刷新，文档列表里的排序不会倒退', () => {
    const doc = docWith(['原文'])
    const staleDoc: Doc = { ...doc, updatedAt: 1 }
    seedDoc(staleDoc)
    const pid = staleDoc.paragraphs[0].id

    state().setParagraphText(pid, '改过')
    const edited = state().doc!.updatedAt
    expect(edited).toBeGreaterThan(1)

    state().undo()
    // 恢复的是旧内容，但「这次撤销」本身是新的变更
    expect(state().doc!.updatedAt).toBeGreaterThanOrEqual(edited)
    expect(state().doc!.updatedAt).toBeGreaterThan(1)
  })

  it('撤销时停掉进行中的生成，已完成的结果卡保留', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id
    state().setParagraphText(pid, '改过')

    useApp.setState({ run: makeRun({ targetParagraphId: pid, status: 'streaming', text: '' }) })
    state().undo()
    expect(state().run).toBeNull()

    // 已经生成完的结果卡不归撤销管：撤销只改正文
    useApp.setState({ run: makeRun({ targetParagraphId: pid, status: 'done', text: 'AI 结果' }) })
    state().redo()
    expect(state().run?.status).toBe('done')
  })

  it('目标段落已不存在时接受 AI 结果会提示，而不是静默丢弃', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const missing = makeParagraph('已经被删掉的段落')
    useApp.setState({ run: makeRun({ targetParagraphId: missing.id, status: 'done', text: 'AI 结果' }) })

    state().acceptRun()
    expect(state().run).toBeNull()
    expect(state().toasts.some((t) => t.text.includes('目标段落已被删除'))).toBe(true)
    expect(textAt()).toBe('原文')
  })

  it('合并 / 删除段落会清掉上下文里指向它的引用', () => {
    const doc = docWith(['A', 'B'])
    seedDoc(doc)
    const second = doc.paragraphs[1].id
    useApp.setState({
      contextCards: [
        {
          id: 'c1',
          kind: 'paragraphs',
          label: '第 2 段',
          paragraphIds: [second],
          source: 'user',
          enabled: true,
        },
      ],
      autoExcluded: [second],
    })

    state().mergeParagraphUp(second)
    expect(state().contextCards).toHaveLength(0)
    expect(state().autoExcluded).toEqual([])
  })

  it('撤销把后来新增的段落撤掉时，会清掉指向它的上下文引用', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    state().splitParagraph(pid, ['原', '文'])
    const added = state().doc!.paragraphs[1].id
    useApp.setState({
      contextCards: [
        {
          id: 'c2',
          kind: 'paragraphs',
          label: '新段',
          paragraphIds: [added],
          source: 'user',
          enabled: true,
        },
      ],
    })

    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(1)
    expect(state().contextCards.some((c) => c.paragraphIds?.includes(added) ?? false)).toBe(false)
  })

  it('切分结果没有变化时不留历史，第一次撤销不会「没反应」', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id

    expect(state().splitParagraph(pid, ['原文'])).toBe(pid)
    expect(state().history.past).toHaveLength(0)
    expect(state().doc?.paragraphs).toHaveLength(1)
  })

  it('段首合并会带上 DOM 里还没同步进 store 的实时文本', () => {
    const doc = docWith(['上一段', '下一段'])
    seedDoc(doc)
    const second = doc.paragraphs[1].id

    // 模拟非受控 textarea 里 DOM 比 store 新（输入法上屏 / 移动端没派发 change）
    expect(state().mergeParagraphUp(second, '下一段里刚打的新字')).toBe(true)
    expect(textAt()).toBe('上一段下一段里刚打的新字')

    // 撤销合并不能把「只存在于 DOM 的实时文本」一起吞掉：要回到两段、且第二段含新字
    state().undo()
    expect(state().doc?.paragraphs).toHaveLength(2)
    expect(textAt(1)).toBe('下一段里刚打的新字')
  })

  it('后台标签缺 history 字段（旧结构）时切过去也能正常编辑和撤销', () => {
    const a = docWith(['A'], '文档 A')
    seedDoc(a)
    const b = docWith(['B'], '文档 B')
    // 模拟旧版本恢复出来的 ParkedTab：没有 history 字段
    useApp.setState({
      tabIds: [a.id, b.id],
      parkedTabs: {
        [b.id]: {
          doc: b,
          activeParagraphId: b.paragraphs[0].id,
          contextCards: [],
          autoExcluded: [],
        } as unknown as ParkedTab,
      },
    })

    state().switchTab(b.id)
    expect(state().doc?.id).toBe(b.id)
    // 兜底为空历史后，第一次编辑不能抛 TypeError
    state().setParagraphText(b.paragraphs[0].id, 'B 改过')
    expect(state().history.past).toHaveLength(1)
    state().undo()
    expect(state().doc?.paragraphs[0].text).toBe('B')
  })

  it('只读模式下撤销 / 重做不生效', () => {
    const doc = docWith(['原文'])
    seedDoc(doc)
    const pid = doc.paragraphs[0].id
    state().setParagraphText(pid, '改过')
    useApp.setState({ readOnly: true })

    state().undo()
    expect(textAt()).toBe('改过')
    state().redo()
    expect(textAt()).toBe('改过')
    expect(state().readOnly).toBe(true)
  })
})
