import { useEffect, useRef } from 'react'
import { useApp } from '../store'
import type { ID } from '../types'

/**
 * 多文档标签栏。
 *
 * 只在打开了两篇以上时才出现：单篇时顶栏标题已经足够，手机上省一行高度。
 * 点标签切换，点 × 关闭；最右边的 ＋ 回到文档列表再开一篇。
 */
export function TabBar() {
  const tabIds = useApp((s) => s.tabIds)
  const activeDocId = useApp((s) => s.doc?.id ?? null)
  const activeTitle = useApp((s) => s.doc?.title ?? '')
  const parkedTabs = useApp((s) => s.parkedTabs)
  const switchTab = useApp((s) => s.switchTab)
  const closeTab = useApp((s) => s.closeTab)
  const backToList = useApp((s) => s.backToList)
  const activeTabRef = useRef<HTMLDivElement | null>(null)

  // 标签多到溢出时，当前标签可能在视区外：挂载/切换后把它滚进来。
  // jsdom 没有实现 scrollIntoView，测试里用可选调用兜底。
  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeDocId, tabIds.length])

  if (tabIds.length < 2) return null

  function titleOf(id: ID): string {
    if (id === activeDocId) return activeTitle || '未命名文档'
    const parked = parkedTabs[id]
    return parked?.doc.title || '未命名文档'
  }

  return (
    <div className="tabbar">
      <div className="tabbar-scroll" role="tablist" aria-label="打开的文档">
        {tabIds.map((id) => {
          const active = id === activeDocId
          const title = titleOf(id)
          return (
            <div
              key={id}
              ref={active ? activeTabRef : undefined}
              className={active ? 'tab tab--active' : 'tab'}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              title={title}
              onClick={() => switchTab(id)}
              onKeyDown={(e) => {
                // 焦点在内部的 × 上时，按键会冒泡到这里；不拦住的话按 Enter 会先切标签、
                // 还把按钮的默认点击 preventDefault 掉，键盘用户就没法关闭标签了
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  switchTab(id)
                }
              }}
            >
              <span className="tab-title">{title}</span>
              <button
                type="button"
                className="tab-close"
                aria-label={`关闭《${title}》`}
                onClick={(e) => {
                  e.stopPropagation()
                  closeTab(id)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
      <button type="button" className="tab-add" aria-label="打开文档列表" onClick={backToList}>
        ＋
      </button>
    </div>
  )
}
