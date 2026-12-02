// ============================================================
// 拖拽排序手势层（useDragSort）的契约。
//
// 为什么要专门测：落点换算最容易错（「把元素从前面移走后，后面的缝隙要左移一位」），
// 而 jsdom 里 elementFromPoint / getBoundingClientRect 都是空实现，只能在这里显式 stub。
//
// 注意：接收结果的数组必须放在组件外（模块级），否则 hook 的 setState 触发重渲染时
// 组件内的数组会被重建、断言永远是空 —— 这个坑在本文件里踩过一次。
// ============================================================

import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useDragSort } from '../components/useDragSort'

/** 每行高 100：第 index 行占 [index*100, index*100+100) */
const ROW_H = 100

/** 模块级：跨重渲染保留 */
let drops: { from: number; to: number }[] = []

function stubGeometry(count: number): void {
  // jsdom 根本没有 elementFromPoint 这个方法，只能直接挂
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    writable: true,
    value: (_x: number, y: number) => {
      const index = Math.floor(y / ROW_H)
      if (index < 0 || index >= count) return null
      return document.querySelector(`[data-drag-row="${index}"]`)
    },
  })
  // 行高 100、行间不重叠
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const raw = this.getAttribute('data-drag-row')
    const index = raw === null ? null : Number(raw)
    if (index === null) {
      return { top: 0, bottom: 0, height: 0, y: 0, left: 0, right: 0, width: 0, x: 0, toJSON: () => ({}) } as DOMRect
    }
    return {
      top: index * ROW_H,
      bottom: index * ROW_H + ROW_H,
      height: ROW_H,
      y: index * ROW_H,
      left: 0,
      right: 100,
      width: 100,
      x: 0,
      toJSON: () => ({}),
    } as DOMRect
  })
}

function Harness({ count, enabled = true }: { count: number; enabled?: boolean }) {
  const drag = useDragSort({ enabled, count, onDrop: (from, to) => drops.push({ from, to }) })
  return (
    <ul>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} data-drag-row={i}>
          <button
            type="button"
            data-testid={`handle-${i}`}
            onPointerDown={(e: ReactPointerEvent<HTMLElement>) => drag.onHandlePointerDown(i, e)}
            onPointerMove={drag.onHandlePointerMove}
            onPointerUp={drag.onHandlePointerUp}
            onPointerCancel={drag.onHandlePointerCancel}
          >
            ⠿
          </button>
          <span data-testid={`state-${i}`}>
            {drag.isDragging(i) ? 'dragging' : (drag.placeholderAt(i) ?? '')}
          </span>
        </li>
      ))}
      <output data-testid="drops">{JSON.stringify(drops)}</output>
    </ul>
  )
}

/** 按下第 from 行手柄 → 移到 y → 松手；返回提交结果 */
function dragFromTo(from: number, toY: number): string {
  const handle = screen.getByTestId(`handle-${from}`)
  fireEvent.pointerDown(handle, { clientY: from * ROW_H + 50, clientX: 0, button: 0, pointerId: 1 })
  fireEvent.pointerMove(handle, { clientY: toY, clientX: 0, pointerId: 1 })
  fireEvent.pointerUp(handle, { clientY: toY, clientX: 0, pointerId: 1 })
  return (screen.getByTestId('drops') as HTMLElement).textContent ?? ''
}

describe('useDragSort', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    drops = []
  })

  it('往下拖到第 3 行上半区：插到它前面（含「移走一位」修正）', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    // 第 0 行 → y=250 落在第 2 行上半：缝隙 2，移走前面元素后是 1
    expect(dragFromTo(0, 250)).toBe(JSON.stringify([{ from: 0, to: 1 }]))
  })

  it('往下拖到第 3 行下半区：插到它后面', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    // 第 0 行 → y=280 落在第 2 行下半：缝隙 3，移走后是 2
    expect(dragFromTo(0, 280)).toBe(JSON.stringify([{ from: 0, to: 2 }]))
  })

  it('往上拖不需要修正位移', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    expect(dragFromTo(3, 110)).toBe(JSON.stringify([{ from: 3, to: 1 }]))
  })

  it('松手在列表外视为取消，不提交', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    expect(dragFromTo(1, 99999)).toBe('[]')
  })

  it('拖回原位置不提交（无变化不写盘）', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    expect(dragFromTo(2, 250)).toBe('[]')
  })

  it('enabled=false 时按下不进入拖动', () => {
    stubGeometry(5)
    render(<Harness count={5} enabled={false} />)
    const handle = screen.getByTestId('handle-0')
    fireEvent.pointerDown(handle, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('')
  })

  it('拖动中 enabled 变 false（退出排序）会取消拖动，不留残留状态', () => {
    stubGeometry(5)
    const { rerender } = render(<Harness count={5} />)
    const handle = screen.getByTestId('handle-0')
    fireEvent.pointerDown(handle, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 退出排序模式：enabled=false
    rerender(<Harness count={5} enabled={false} />)
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('')
    // 之后再划过手柄也不该出现幽灵占位
    fireEvent.pointerMove(handle, { clientY: 280, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-2') as HTMLElement).textContent).toBe('')
  })

  it('setPointerCapture 不可用时，window 上的兜底 pointerup 仍能收尾（不会永久冻结）', () => {
    stubGeometry(5)
    // 模拟不支持/抛错的浏览器
    Object.defineProperty(Element.prototype, 'setPointerCapture', {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error('no pointer capture')
      },
    })
    render(<Harness count={5} />)
    const handle = screen.getByTestId('handle-0')
    fireEvent.pointerDown(handle, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 手指/鼠标在手柄外松开：window 上的监听负责复位
    fireEvent.pointerUp(window, { clientY: 50, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('')
  })

  it('多指场景：另一个触点抬起不打断正在进行的拖动', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    const handle = screen.getByTestId('handle-0')
    fireEvent.pointerDown(handle, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 第二根手指（pointerId=2）在 window 上抬起：不该取消 pointerId=1 的拖动
    fireEvent.pointerUp(window, { clientY: 300, clientX: 0, pointerId: 2 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 真正的手势触点抬起才收尾
    fireEvent.pointerUp(window, { clientY: 300, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('')
  })

  it('拖动中另一根手指点另一行手柄：不覆盖本次手势，也不会误提交排序', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    const handleA = screen.getByTestId('handle-0')
    const handleB = screen.getByTestId('handle-3')

    fireEvent.pointerDown(handleA, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    fireEvent.pointerMove(handleA, { clientY: 280, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 手指 B 点另一行的手柄：不该接管这次拖动
    fireEvent.pointerDown(handleB, { clientY: 350, clientX: 0, button: 0, pointerId: 2 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')
    // B 的移动也不能驱动占位线
    fireEvent.pointerMove(handleB, { clientY: 120, clientX: 0, pointerId: 2 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // B 抬起：不该产生一次「真实排序」
    fireEvent.pointerUp(handleB, { clientY: 120, clientX: 0, pointerId: 2 })
    expect((screen.getByTestId('drops') as HTMLElement).textContent).toBe('[]')
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // A 正常松手才提交、且 from 仍是第 0 行
    fireEvent.pointerUp(handleA, { clientY: 280, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('drops') as HTMLElement).textContent).toBe(JSON.stringify([{ from: 0, to: 2 }]))
  })

  it('另一根手指被系统取消（pointercancel）不会作废本次拖动', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    const handleA = screen.getByTestId('handle-0')
    const handleB = screen.getByTestId('handle-3')

    fireEvent.pointerDown(handleA, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 手指 B 按在同一/另一手柄上后被系统取消：不该终止 A 的拖动
    fireEvent.pointerDown(handleB, { clientY: 350, clientX: 0, button: 0, pointerId: 2 })
    fireEvent.pointerCancel(handleB, { clientY: 350, clientX: 0, pointerId: 2 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')

    // 本次手势自己的触点被取消才收尾
    fireEvent.pointerCancel(handleA, { clientY: 50, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('')
  })

  it('拖动中给出落点反馈：被拖行标 dragging，目标行给出 before / after 占位', () => {
    stubGeometry(5)
    render(<Harness count={5} />)
    const handle = screen.getByTestId('handle-0')
    fireEvent.pointerDown(handle, { clientY: 50, clientX: 0, button: 0, pointerId: 1 })

    fireEvent.pointerMove(handle, { clientY: 280, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-0') as HTMLElement).textContent).toBe('dragging')
    expect((screen.getByTestId('state-2') as HTMLElement).textContent).toBe('after')

    fireEvent.pointerMove(handle, { clientY: 210, clientX: 0, pointerId: 1 })
    expect((screen.getByTestId('state-2') as HTMLElement).textContent).toBe('before')
  })
})
