// ============================================================
// 文档列表（DocList）的渲染测试。
// ============================================================

import { render, screen } from '@testing-library/react'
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
    expect(badge.className).toContain('list-item-badge')
    // 徽标必须是负责省略的容器的兄弟，而不是被塞进去一起裁
    expect(badge.closest('.list-item-title-text')).toBeNull()
    // 不靠内联样式
    expect(badge.getAttribute('style')).toBeNull()
  })

  it('没有打开的文档时不显示徽标', () => {
    seedState({ docMetas: [meta('d1', '文档')], tabIds: [] })
    render(<DocList />)
    expect(screen.queryByText('已打开')).toBeNull()
  })
})
