import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { VersionDiff } from '../components/VersionDiff'
import type { DocVersion } from '../lib/versions'
import type { Doc, Paragraph } from '../types'

const first = { id: 'a', text: '第一段' }
const second = { id: 'b', text: '第二段' }

function preview(current: Paragraph[], saved: Paragraph[], title = '甲稿') {
  const doc: Doc = { id: 'doc', title: '甲稿', paragraphs: current, createdAt: 1, updatedAt: 3 }
  const version: DocVersion = {
    id: 'v1',
    title,
    name: '初稿',
    savedAt: 2,
    paragraphs: saved,
    activeParagraphId: saved[0].id,
    automatic: false,
  }
  return render(<VersionDiff doc={doc} version={version} />).container
}

describe('版本恢复预览', () => {
  it('从当前稿到所选版本标出标题和正文的删改', () => {
    const container = preview([first], [{ id: first.id, text: '第三段' }], '乙稿')
    expect(Array.from(container.querySelectorAll('del'), (el) => el.textContent)).toEqual(['甲', '一'])
    expect(Array.from(container.querySelectorAll('ins'), (el) => el.textContent)).toEqual(['乙', '三'])
  })

  it('增删段落不会让后续未改动的段落误报为移动', () => {
    const container = preview([first, second, { id: 'c', text: '' }], [{ id: 'd', text: '前言' }, first, second])
    expect(container.querySelector('del')?.textContent).toBe('（空段）')
    expect(container.querySelector('ins')?.textContent).toBe('前言')
    expect(screen.queryByText(first.text)).toBeNull()
    expect(screen.queryByText(second.text)).toBeNull()
  })

  it('仅调换段落顺序也能看到原位置和目标位置', () => {
    preview([first, second], [second, first])
    expect(screen.getByText('第 2 段 → 第 1 段')).toBeTruthy()
    expect(screen.getByText('第 1 段 → 第 2 段')).toBeTruthy()
    expect(screen.getByText(first.text)).toBeTruthy()
    expect(screen.getByText(second.text)).toBeTruthy()
  })

  it('前文增删导致段号变化时，文字修改只显示目标段号', () => {
    const third = { id: 'c', text: '第三段' }
    preview([first, second, third], [first, { ...third, text: '第三段修订' }])
    expect(screen.getByText('删除第 2 段')).toBeTruthy()
    expect(screen.getByText('第 2 段')).toBeTruthy()
    expect(screen.getByText('修订').tagName).toBe('INS')
    expect(screen.queryByText('第 3 段 → 第 2 段')).toBeNull()
  })

  it('内容未变时提示一致，版本名和时间戳不参与对比', () => {
    preview([first], [{ ...first }])
    expect(screen.getByText('标题和正文与当前稿一致。')).toBeTruthy()
  })

  it('限制一次渲染的变化段落数', () => {
    const saved = Array.from({ length: 42 }, (_, i) => ({ id: `${i}`, text: `旧稿${i}` }))
    const container = preview([{ id: '0', text: '原文' }], saved)
    expect(screen.getByText(/共 42 段有变化/)).toBeTruthy()
    expect(container.querySelectorAll('ins')).toHaveLength(40)
  })

  it('极长段落即使有相同前缀也整段对比', () => {
    const text = '长'.repeat(33_000)
    const container = preview([{ id: '0', text }], [{ id: '0', text: '长旧稿' }])
    expect(screen.getByText('第 1 段 · 整段对比')).toBeTruthy()
    expect(container.querySelector('del')?.textContent).toBe(text)
    expect(container.querySelector('ins')?.textContent).toBe('长旧稿')
  })
})
