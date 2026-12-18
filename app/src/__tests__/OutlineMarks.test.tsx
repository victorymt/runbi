// ============================================================
// 正文侧的大纲一致性标注（阶段四之二）。
//
// 关键契约：草稿态一律不标（否则点一次提取就满屏标记）、标记是派生的
// （撤销/改回来自动消失）、大纲外内容要能认出来。
// ============================================================

import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '../components/Editor'
import { useApp } from '../store'
import { sourceSignature } from '../lib/outline'
import type { OutlineNode } from '../types'
import { makeDoc, seedState } from './helpers'

const state = () => useApp.getState()

/** 种三段的文档 + 指定的大纲（p1 映射第一章，p3 不在大纲里） */
function seed(texts: string[], nodes: (ids: string[]) => OutlineNode[], adopted = true): void {
  const base = makeDoc(texts[0] ?? '')
  const doc = { ...base, title: '标注测试', paragraphs: texts.map((t) => ({ id: `p-${t}`, text: t })) }
  const ids = doc.paragraphs.map((p) => p.id)
  seedState({ doc, activeParagraphId: ids[0] })
  useApp.setState({
    outline: {
      version: 1,
      nodes: nodes(ids),
      sourceSig: sourceSignature(doc.paragraphs),
      extractedAt: 1000,
      adopted,
    },
  })
}

const node = (id: string, title: string, paragraphIds: string[], editedAt?: number): OutlineNode => ({
  id,
  title,
  level: 1,
  paragraphIds,
  ...(editedAt === undefined ? {} : { editedAt }),
})

describe('正文的大纲标注', () => {
  beforeEach(() => {
    seedState()
  })

  it('节点被改过的段落标「大纲待同步」并打点', () => {
    seed(['甲', '乙', '丙'], (ids) => [
      node('o1', '第一章', [ids[0]], 5000),
      node('o2', '第二章', [ids[1]]),
    ])
    render(<Editor />)

    const para = screen.getByLabelText('第 1 段正文').closest('.para')
    expect(para?.querySelector('.para-dot--stale')).toBeTruthy()
    expect(para?.querySelector('.para-badge--stale')?.textContent).toBe('大纲待同步')
    // 正常段落不标
    expect(screen.getByLabelText('第 2 段正文').closest('.para')?.querySelector('.para-dot')).toBeNull()
  })

  it('不属于任何大纲节点的段落标「大纲外内容」', () => {
    seed(['甲', '乙', '丙'], (ids) => [node('o1', '第一章', [ids[0], ids[1]])])
    render(<Editor />)

    const para = screen.getByLabelText('第 3 段正文').closest('.para')
    expect(para?.querySelector('.para-dot--orphan')).toBeTruthy()
    expect(para?.querySelector('.para-badge--orphan')?.textContent).toBe('大纲外内容')
  })

  it('草稿态一个都不标（避免点一次提取满屏标记）', () => {
    seed(
      ['甲', '乙', '丙'],
      (ids) => [node('o1', '第一章', [ids[0]], 5000)],
      false,
    )
    render(<Editor />)

    expect(document.querySelector('.para-dot')).toBeNull()
    expect(document.querySelector('.para-badge--stale')).toBeNull()
    expect(document.querySelector('.para-badge--orphan')).toBeNull()
  })

  it('没有大纲时不把全篇标成「大纲外内容」', () => {
    seed(['甲', '乙'], () => [])
    render(<Editor />)
    expect(document.querySelector('.para-dot')).toBeNull()
  })

  it('空段落不标（刚按回车新起一段时不该先看到提示）', () => {
    seed(['甲', ''], (ids) => [node('o1', '第一章', [ids[0]])])
    render(<Editor />)
    // 第 2 段是空的：不标「大纲外内容」
    expect(screen.getByLabelText('第 2 段正文').closest('.para')?.querySelector('.para-dot')).toBeNull()
  })

  it('跳转到不连续的映射时跳过中间未关联的段落', () => {
    seed(['甲', '乙', '丙'], (ids) => [node('o1', '第一章', [ids[0], ids[2]])])
    render(<Editor />)
    act(() => { state().locateOutlineNode('o1') })
    expect([...document.querySelectorAll('.para--located')].map((el) => el.getAttribute('data-para-index'))).toEqual(['1', '3'])
  })

  it('定位到某条大纲时，只有它覆盖的段落被高亮', () => {
    seed(['甲', '乙', '丙'], (ids) => [node('o1', '第一章', [ids[0], ids[1]])])
    const { rerender } = render(<Editor />)
    expect(document.querySelector('.para--located')).toBeNull()

    act(() => useApp.setState({ locatedRange: { from: 1, to: 2 } }))
    rerender(<Editor />)
    const located = document.querySelectorAll('.para--located')
    expect(located).toHaveLength(2)
    // 第 3 段不在范围内
    expect(document.querySelector('[data-para-index="3"]')?.classList.contains('para--located')).toBe(false)
  })

  it('当前条目覆盖的段落带常驻底色（不点也能看出这一节到哪儿）', () => {
    seed(['甲', '乙', '丙', '丁'], (ids) => [
      node('o1', '第一章', [ids[0], ids[1]]),
      node('o2', '第二章', [ids[2], ids[3]]),
    ])
    const { rerender } = render(<Editor />)
    const sectionIndexes = () =>
      [...document.querySelectorAll('.para--section')].map((el) => el.getAttribute('data-para-index'))

    // 光标在第 1 段 → 带子覆盖第 1–2 段
    expect(sectionIndexes()).toEqual(['1', '2'])

    // 光标移到第 3 段 → 带子跟着换到第 3–4 段（常驻，不需要点任何东西）
    act(() => useApp.setState({ activeParagraphId: state().doc!.paragraphs[2].id }))
    rerender(<Editor />)
    expect(sectionIndexes()).toEqual(['3', '4'])
  })

  it('上下文段落也带段落带（否则带子中间会破一个洞）', () => {
    seed(['甲', '乙'], (ids) => [node('o1', '第一章', [ids[0], ids[1]])])
    const doc = state().doc!
    useApp.setState({
      contextCards: [
        {
          id: 'c1',
          kind: 'paragraphs',
          label: '上下文',
          source: 'user',
          enabled: true,
          paragraphIds: [doc.paragraphs[0].id],
        },
      ],
    })
    render(<Editor />)
    const first = document.querySelector('[data-para-index="1"]')
    // 两个维度互不排斥：上下文是「进了提示词」，段落带是「属于这一节」
    expect(first?.classList.contains('para--ctx')).toBe(true)
    expect(first?.classList.contains('para--section')).toBe(true)
  })

  it('草稿态没有段落带（标记只在采纳后出现）', () => {
    seed(['甲', '乙'], (ids) => [node('o1', '第一章', [ids[0]])], false)
    render(<Editor />)
    expect(document.querySelectorAll('.para--section')).toHaveLength(0)
  })

  it('根节点给大纲条加对应的类（CSS 高度靠它，拼错就会塌成 0 高）', () => {
    seed(['甲', '乙', '丙'], (ids) => [node('o1', '第一章', [ids[0]])])
    const { rerender } = render(<Editor />)
    const appClass = () => document.querySelector('.app')?.className ?? ''
    expect(appClass()).toContain('app--bar')
    expect(appClass()).not.toContain('app--bar-collapsed')

    act(() => useApp.setState({ outlineBarOpen: false }))
    rerender(<Editor />)
    expect(appClass()).toContain('app--bar-collapsed')

    // 草稿态没有条，两个类都不该出现（否则正文底部多留一块空白）
    act(() =>
      useApp.setState({
        outlineBarOpen: true,
        outline: { ...state().outline, adopted: false },
      }),
    )
    rerender(<Editor />)
    expect(appClass()).not.toContain('app--bar')
  })

  it('标记是派生的：点「已同步」后段落标记消失', () => {
    seed(['甲'], (ids) => [node('o1', '第一章', [ids[0]], 5000)])
    const { rerender } = render(<Editor />)
    expect(document.querySelector('.para-dot--stale')).toBeTruthy()

    useApp.setState({ sheet: 'outline' })
    state().markOutlineNodeSynced('o1')
    rerender(<Editor />)
    expect(document.querySelector('.para-dot--stale')).toBeNull()
  })
})
