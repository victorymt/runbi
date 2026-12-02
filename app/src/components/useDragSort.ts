// ============================================================
// 拖拽排序的通用手势层（指针事件，触屏和鼠标共用一套）。
//
// 为什么不用 HTML5 dragstart/dragover：移动端浏览器基本不支持 HTML5 拖拽，
// 而这是手机优先的应用。指针事件在 Android Chrome / iOS Safari 上都能用。
//
// 为什么只有「拖拽手柄」能起手：整行都能拖的话，手机上就没法滚动了
// （手指按下就被当成拖动）。手柄 + setPointerCapture 让手指划出列表也继续收到事件。
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { dropIndex } from '../lib/actions'

export interface DragSortState {
  /** 正在拖动的行下标（null = 没在拖） */
  draggingIndex: number | null
  /** 当前落点行下标 */
  overIndex: number | null
  /** 落点在目标行的上半（before）还是下半（after） */
  overPosition: 'before' | 'after'
}

export interface DragSortHandlers {
  state: DragSortState
  /** 挂在拖拽手柄上：按下起手 */
  onHandlePointerDown: (index: number, e: ReactPointerEvent<HTMLElement>) => void
  /** 挂在同一个手柄上：移动时更新落点 */
  onHandlePointerMove: (e: ReactPointerEvent<HTMLElement>) => void
  /** 挂在同一个手柄上：松手提交 */
  onHandlePointerUp: (e: ReactPointerEvent<HTMLElement>) => void
  /** 手势被打断（系统取消、Esc） */
  onHandlePointerCancel: () => void
  cancel: () => void
  isDragging: (index: number) => boolean
  /** 第 index 行要不要显示插入占位线：在它的上方（before）还是下方（after） */
  placeholderAt: (index: number) => 'before' | 'after' | null
}

interface UseDragSortOptions {
  /** 是否允许拖动（排序模式 / 只读锁） */
  enabled: boolean
  /** 当前列表长度：增删时取消进行中的拖动（下标已失效） */
  count: number
  /** 松手落定：from 原下标，to 最终下标（已修正移走造成的位移） */
  onDrop: (from: number, to: number) => void
}

/** elementFromPoint 反查行下标：行上带 data-drag-row，子元素也能 closest 找到 */
function indexAtPoint(clientX: number, clientY: number): number | null {
  const el = document.elementFromPoint(clientX, clientY)
  const row = el instanceof Element ? el.closest('[data-drag-row]') : null
  if (!row) return null
  const raw = row.getAttribute('data-drag-row')
  const index = raw === null ? Number.NaN : Number(raw)
  return Number.isInteger(index) ? index : null
}

/** 指针落在该行的上半还是下半 → 插到前面还是后面 */
function positionInRow(clientY: number, index: number): 'before' | 'after' {
  const row = document.querySelector(`[data-drag-row="${index}"]`)
  if (!(row instanceof Element)) return 'before'
  const rect = row.getBoundingClientRect()
  return clientY > rect.top + rect.height / 2 ? 'after' : 'before'
}

export function useDragSort({ enabled, count, onDrop }: UseDragSortOptions): DragSortHandlers {
  const [state, setState] = useState<DragSortState>({
    draggingIndex: null,
    overIndex: null,
    overPosition: 'before',
  })
  const fromIndexRef = useRef<number | null>(null)

  const cancel = useCallback(() => {
    fromIndexRef.current = null
    setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
  }, [])

  // 列表长度变了（增删动作）：进行中的下标已失效，直接取消
  useEffect(() => {
    cancel()
  }, [count, cancel])

  // Esc 取消拖动：拖动中用户可能想放弃
  useEffect(() => {
    if (state.draggingIndex === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [state.draggingIndex, cancel])

  const onHandlePointerDown = useCallback(
    (index: number, e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return
      if (e.button !== 0) return // 只响应左键 / 单指
      e.preventDefault()
      e.stopPropagation()
      fromIndexRef.current = index
      setState({ draggingIndex: index, overIndex: index, overPosition: 'before' })
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // 个别浏览器在合成事件里会抛；没有捕获也能靠冒泡走完
      }
    },
    [enabled],
  )

  const onHandlePointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (fromIndexRef.current === null) return
    e.preventDefault()
    const overIndex = indexAtPoint(e.clientX, e.clientY)
    if (overIndex === null) {
      setState((prev) => (prev.overIndex === null ? prev : { ...prev, overIndex: null }))
      return
    }
    const overPosition = positionInRow(e.clientY, overIndex)
    setState((prev) =>
      prev.overIndex === overIndex && prev.overPosition === overPosition
        ? prev
        : { ...prev, overIndex, overPosition },
    )
  }, [])

  const onHandlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const from = fromIndexRef.current
      fromIndexRef.current = null
      if (from === null) {
        setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
        return
      }
      const overIndex = indexAtPoint(e.clientX, e.clientY)
      setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
      if (overIndex === null) return // 松手在列表外：当作取消
      const position = positionInRow(e.clientY, overIndex)
      const to = dropIndex(from, overIndex, position)
      if (to !== from) onDrop(from, to)
    },
    [onDrop],
  )

  const isDragging = useCallback((index: number) => state.draggingIndex === index, [state.draggingIndex])

  const placeholderAt = useCallback(
    (index: number): 'before' | 'after' | null => {
      if (state.draggingIndex === null || state.overIndex !== index) return null
      if (state.draggingIndex === index) return null
      return state.overPosition
    },
    [state.draggingIndex, state.overIndex, state.overPosition],
  )

  return {
    state,
    onHandlePointerDown,
    onHandlePointerMove,
    onHandlePointerUp,
    onHandlePointerCancel: cancel,
    cancel,
    isDragging,
    placeholderAt,
  }
}
