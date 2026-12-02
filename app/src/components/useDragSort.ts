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
  /** 手势被打断（系统取消）：按 pointerId 过滤，别的触点被系统取消不该终止本次拖动 */
  onHandlePointerCancel: (e: ReactPointerEvent<HTMLElement>) => void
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

/**
 * elementFromPoint 反查落点：行上带 data-drag-row，子元素也能 closest 找到。
 * 顺手把行元素一起返回，落点的「上半/下半」判定复用同一个元素（少一次查询 + 布局读取）。
 */
function rowAtPoint(clientX: number, clientY: number): { index: number; rect: DOMRect } | null {
  const el = document.elementFromPoint(clientX, clientY)
  const row = el instanceof Element ? el.closest('[data-drag-row]') : null
  if (!row) return null
  const raw = row.getAttribute('data-drag-row')
  const index = raw === null ? Number.NaN : Number(raw)
  if (!Number.isInteger(index)) return null
  return { index, rect: row.getBoundingClientRect() }
}

/** 指针落在该行的上半还是下半 → 插到前面还是后面 */
function positionInRow(clientY: number, rect: DOMRect): 'before' | 'after' {
  return clientY > rect.top + rect.height / 2 ? 'after' : 'before'
}

export function useDragSort({ enabled, count, onDrop }: UseDragSortOptions): DragSortHandlers {
  const [state, setState] = useState<DragSortState>({
    draggingIndex: null,
    overIndex: null,
    overPosition: 'before',
  })
  const fromIndexRef = useRef<number | null>(null)
  /** 本次手势的触点 id：拖动中忽略其它触点（多指误点不能改排序） */
  const activePointerRef = useRef<number | null>(null)

  // window 上兜底监听的解绑函数（用 ref 间接引用，避免 cancel 与它互相依赖）
  const detachWindowEndRef = useRef<(() => void) | null>(null)

  const cancel = useCallback(() => {
    fromIndexRef.current = null
    activePointerRef.current = null
    detachWindowEndRef.current?.()
    detachWindowEndRef.current = null
    setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
  }, [])

  // 组件卸载时也要解绑，别把监听留在 window 上
  useEffect(() => cancel, [cancel])

  // 列表长度变了（增删动作）或不再允许拖动（退出排序 / 关闭面板 / 进入编辑）：
  // 下标和手势都已失效，必须复位。否则残留的 fromIndexRef 会让下次「只是划过手柄」就
  // 出现幽灵占位线，残留的 draggingIndex 会让某行一直停在拖动态。
  useEffect(() => {
    cancel()
  }, [count, enabled, cancel])

  // Esc 取消拖动：拖动中用户可能想放弃。
  // 必须用**捕获阶段** + stopImmediatePropagation：拖动通常发生在 sheet 里，而 Sheet 自己也在
  // window 上监听 Esc 关面板。两个同目标同阶段的监听器之间 stopPropagation 无效，
  // 只有捕获阶段先跑 + stopImmediatePropagation 才能真正把 Esc 留在拖动手势里，
  // 否则一次「想放弃拖动」会连整个面板一起关掉（浏览器验证报过这个 bug）。
  useEffect(() => {
    if (state.draggingIndex === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      cancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [state.draggingIndex, cancel])

  const onHandlePointerDown = useCallback(
    (index: number, e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return
      if (e.button !== 0) return // 只响应左键 / 单指
      // 已经在拖：忽略其它触点的按下。否则第二根手指点另一行会覆盖 fromIndex，
      // 之后任一指抬起都会算出一次「真实排序」，一次误点就改动数据。
      if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return
      e.preventDefault()
      e.stopPropagation()
      activePointerRef.current = e.pointerId
      fromIndexRef.current = index
      setState({ draggingIndex: index, overIndex: index, overPosition: 'before' })
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // 捕获失败也没关系：下面 window 上的兜底监听会负责收尾
      }
      // 只收尾本次手势的触点：多指/笔+手指混用时，另一根手指抬起不该打断拖动
      const pointerId = e.pointerId
      const finish = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        cancel()
      }
      // 覆盖前先解绑上一轮：同一触点未收尾就又起手（快速连点 / capture 丢失重发）时会留下孤儿监听，
      // 之后任意 pointerup 都会多触发一次 cancel。上面按 pointerId 的守卫已经挡住「另一根手指」，
      // 这里挡的是同一触点重入，属纵深防御（行为上难以观测，故没有对应变异）。
      detachWindowEndRef.current?.()
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
      detachWindowEndRef.current = () => {
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
      }
    },
    [enabled, cancel],
  )

  const onHandlePointerMove = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (fromIndexRef.current === null) return
    // 只认本次手势的触点：另一根手指的移动不能驱动占位线
    if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return
    e.preventDefault()
    const hit = rowAtPoint(e.clientX, e.clientY)
    if (!hit) {
      setState((prev) => (prev.overIndex === null ? prev : { ...prev, overIndex: null }))
      return
    }
    const { index: overIndex, rect } = hit
    const overPosition = positionInRow(e.clientY, rect)
    setState((prev) =>
      prev.overIndex === overIndex && prev.overPosition === overPosition
        ? prev
        : { ...prev, overIndex, overPosition },
    )
  }, [])

  const onHandlePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      // 只认本次手势的触点：另一个触点的手柄 up 不该提交排序
      if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return
      const from = fromIndexRef.current
      fromIndexRef.current = null
      activePointerRef.current = null
      if (from === null) {
        setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
        return
      }
      // 正常松手：显式解绑 window 兜底监听，不依赖同一次 pointerup 再冒到 window
      detachWindowEndRef.current?.()
      detachWindowEndRef.current = null
      const hit = rowAtPoint(e.clientX, e.clientY)
      setState({ draggingIndex: null, overIndex: null, overPosition: 'before' })
      if (!hit) return // 松手在列表外：当作取消
      const position = positionInRow(e.clientY, hit.rect)
      const to = dropIndex(from, hit.index, position)
      if (to !== from) onDrop(from, to)
    },
    [onDrop],
  )

  const onHandlePointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      // 与 move/up 一致：只有本次手势的触点被取消才终止拖动。
      // 否则第二根手指按在手柄上又被系统取消，会把第一根手指正在进行的拖动一起作废。
      if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return
      cancel()
    },
    [cancel],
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
    onHandlePointerCancel,
    cancel,
    isDragging,
    placeholderAt,
  }
}
