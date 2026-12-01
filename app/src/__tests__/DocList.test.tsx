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
})
