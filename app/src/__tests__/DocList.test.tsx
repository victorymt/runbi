// ============================================================
// 文档列表（DocList）的渲染测试。
// ============================================================

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { DocList } from '../components/DocList'
import type { DocMeta } from '../types'
import { seedState } from './helpers'

function meta(id: string, title: string): DocMeta {
  return { id, title, updatedAt: Date.now(), chars: 6 }
}

describe('DocList', () => {
  beforeEach(() => {
    seedState()
  })

  it('已打开的文档带「已打开」徽标，长标题的省略不会把徽标一起裁掉', () => {
    seedState({
      docMetas: [
        meta('d1', '这是一个特别长的文档标题用来验证省略不会把徽标一起裁掉'),
        meta('d2', '普通的文档'),
      ],
      tabIds: ['d1'],
    })
    render(<DocList />)

    const badges = screen.getAllByText('已打开')
    expect(badges).toHaveLength(1)

    const badge = badges[0]
    expect(badge.className).toContain('doc-row-tag')
    // 徽标必须是负责省略的标题容器的兄弟，而不是被塞进去一起裁
    expect(badge.closest('.doc-row-title')).toBeNull()
    // 不靠内联样式
    expect(badge.getAttribute('style')).toBeNull()
    // 可访问名只由标题构成，字数额外走 aria-describedby，读屏不会把元信息读进标题
    const openBtn = badge.closest('.doc-row')?.querySelector('.doc-row-open') as HTMLButtonElement
    expect(openBtn.getAttribute('aria-label')).toBeNull()
    const describedBy = openBtn.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const metaEl = document.getElementById(describedBy!)
    expect(metaEl?.textContent).toContain('字')
    // 描述节点必须对名称计算隐藏，否则读屏会把字数重复读进标题
    expect(metaEl?.getAttribute('aria-hidden')).toBe('true')
  })

  it('没有打开的文档时不显示徽标', () => {
    seedState({ docMetas: [meta('d1', '文档')], tabIds: [] })
    render(<DocList />)
    expect(screen.queryByText('已打开')).toBeNull()
  })

  it('少于 4 篇文档时不显示搜索框；达到 4 篇时支持按标题筛选与清空', async () => {
    const user = userEvent.setup()
    seedState({
      docMetas: [meta('d1', '春雨'), meta('d2', '夏风'), meta('d3', '秋霜')],
      tabIds: [],
    })
    const { rerender } = render(<DocList />)
    expect(screen.queryByRole('searchbox', { name: '筛选文档' })).toBeNull()

    seedState({
      docMetas: [
        meta('d1', '春雨纪事'),
        meta('d2', '夏风札记'),
        meta('d3', 'Alpha Note'),
        meta('d4', '冬雪夜话'),
      ],
      tabIds: [],
    })
    rerender(<DocList />)

    const input = screen.getByRole('searchbox', { name: '筛选文档' })
    await user.type(input, 'alpha')
    expect(screen.getByText('Alpha Note')).toBeTruthy()
    expect(screen.queryByText('春雨纪事')).toBeNull()
    expect(screen.getByText('1 / 4 篇')).toBeTruthy()

    await user.clear(input)
    await user.type(input, '不存在的标题')
    expect(screen.getByText('没有匹配的文档')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '清空筛选' }))
    expect(screen.getByText('春雨纪事')).toBeTruthy()
    expect(screen.getByText('4 篇')).toBeTruthy()
  })
})
