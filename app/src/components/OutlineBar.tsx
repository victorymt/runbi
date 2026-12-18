// ============================================================
// 正文下方的大纲条。
//
// 为什么需要它：手机上大纲面板是全屏 sheet，打开就看不见正文 —— 而「照着大纲改正文」
// 恰恰要两个同时在场。分屏在 390pt 宽上两边都不够用，所以取更省的一条：
// 把大纲压成一行可横向滑动的条目，常驻在正文和底部动作条之间；
// 当前光标所在段落属于哪一条，那一条就高亮 —— 用户不用展开面板也知道自己在写第几节。
// ============================================================

import { useCallback, useMemo } from 'react'
import type { JSX } from 'react'
import { useApp } from '../store'
import { nodeForParagraph, outlineNumbers } from '../lib/outline'

/**
 * 大纲条该不该出现、是否展开。
 * Editor 需要同一份判断来给根节点加类（决定正文底部留白），抽出来避免两处条件漂移。
 */
export function useOutlineBar(): { visible: boolean; open: boolean } {
  // 只关心文档是否存在，避免每次键入正文都触发大纲条重渲染
  const doc = useApp((s) => s.doc !== null)
  const sheet = useApp((s) => s.sheet)
  const outline = useApp((s) => s.outline)
  const open = useApp((s) => s.outlineBarOpen)
  // 没有采纳的大纲就没有结构可看；面板打开时它被盖住，也没必要留位置
  const visible = Boolean(doc && outline.nodes.length && outline.adopted && sheet === null)
  return { visible, open }
}

export function OutlineBar(): JSX.Element | null {
  const outline = useApp((s) => s.outline)
  const activeId = useApp((s) => s.activeParagraphId)
  const toggle = useApp((s) => s.toggleOutlineBar)
  const locateNode = useApp((s) => s.locateOutlineNode)
  const openSheet = useApp((s) => s.openSheet)

  // 展开态只从 hook 取一处：两处各自订阅同一个 primitive 不会多渲染，
  // 但以后在 hook 里改 open 的语义时会静默不同步
  const { visible, open } = useOutlineBar()
  const nodes = outline.nodes
  const numbers = useMemo(() => outlineNumbers(nodes), [nodes])
  const currentId = useMemo(
    () => nodeForParagraph(nodes, activeId)?.id ?? null,
    [nodes, activeId],
  )
  // 用 callback ref 而不是 useEffect 滚：条目区会被收起/展开整块卸载再挂载，
  // 用 effect 得把 open、条目数、可见性都塞进依赖，漏一个就会出现「展开了但当前条目
  // 仍停在屏幕外、高亮白做」——这正是实测踩到的坑。ref 在挂载时天然被调用，不依赖依赖数组。
  const scrollCurrentIntoView = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return
    el.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [])

  if (!visible) return null

  if (!open) {
    return (
      <div className="outline-bar outline-bar--collapsed">
        <button
          type="button"
          className="outline-bar-toggle"
          onClick={toggle}
          aria-label="展开大纲条"
        >
          大纲
          <span className="outline-bar-caret">▾</span>
        </button>
      </div>
    )
  }

  return (
    <div className="outline-bar" role="navigation" aria-label="大纲">
      {/* 条目区单独一层可横向滚动：把「编辑 / 收起」也放进去的话，
          它们要么被一起滚走、要么用 sticky 压在条目上（实测会盖住当前条目） */}
      <div className="outline-bar-scroll">
        {nodes.map((node, index) => {
          const isCurrent = node.id === currentId
          return (
            <button
              key={node.id}
              ref={isCurrent ? scrollCurrentIntoView : undefined}
              type="button"
              className={`outline-chip${isCurrent ? ' outline-chip--current' : ''}`}
              data-level={node.level}
              aria-current={isCurrent ? 'true' : undefined}
              title={node.note ? `${node.title} · ${node.note}` : node.title}
              onClick={() => locateNode(node.id)}
            >
              <span aria-hidden="true" className="outline-chip-number">{numbers[index]}</span>
              {node.title}
            </button>
          )
        })}
      </div>
      <div className="outline-bar-actions">
        <button
          type="button"
          className="outline-bar-edit"
          onClick={() => openSheet('outline')}
          aria-label="编辑大纲"
          title="编辑大纲"
        >
          编辑
        </button>
        <button
          type="button"
          className="outline-bar-collapse"
          onClick={toggle}
          aria-label="收起大纲条"
          title="收起"
        >
          ▾
        </button>
      </div>
    </div>
  )
}
