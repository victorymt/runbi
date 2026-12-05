// ============================================================
// 长文本性能第一档契约测试：
// 1. ParagraphBlock 的 React.memo 在父组件重渲染且 props 不变时跳过兄弟段落重渲染；
// 2. 多个段落共享单一 window resize 监听，忽略纯高度变化（软键盘），宽度变化分批同步，卸载后清理监听；
// 3. 大文档（>= 200 段）查找输入带 120ms 防抖，清空/Enter 可立即响应。
// ============================================================

import { Profiler } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '../components/Editor'
import { OutlineBar } from '../components/OutlineBar'
import { ParagraphBlock } from '../components/ParagraphBlock'
import { FIND_DEBOUNCE_MS, FIND_DEBOUNCE_PARAS } from '../lib/find'
import { useApp } from '../store'
import type { Paragraph } from '../types'
import { seedState } from './helpers'

describe('长文本性能第一档优化', () => {
  beforeEach(() => {
    seedState()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('ParagraphBlock 经 React.memo 包裹，props 未变时父组件重渲染不会连带重渲染兄弟段落', () => {
    let textReads = 0
    const para: Paragraph = {
      id: 'p-stable',
      get text() {
        textReads += 1
        return '保持不变的段落内容'
      },
    }
    const doc = {
      id: 'doc-memo',
      title: 'Memo 测试',
      paragraphs: [para],
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({ doc, docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 9 }], activeParagraphId: null })

    function Wrapper({ tick }: { tick: number }) {
      return (
        <div data-tick={tick}>
          <ParagraphBlock para={para} index={0} isLast active={false} inContext={false} />
        </div>
      )
    }

    const { rerender } = render(<Wrapper tick={1} />)
    expect(textReads).toBeGreaterThan(0)
    textReads = 0

    rerender(<Wrapper tick={2} />)
    rerender(<Wrapper tick={3} />)
    expect(textReads).toBe(0)
  })

  it('多段仅注册 1 个 resize 监听：忽略软键盘高度变化、宽度变化同帧批处理，卸载后移除', async () => {
    const paragraphs = Array.from({ length: 10 }, (_, i) => ({
      id: `p-${i}`,
      text: `第 ${i + 1} 段测试文字`,
    }))
    const doc = {
      id: 'doc-resize',
      title: 'Resize 批处理',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 80 }],
      activeParagraphId: 'p-0',
    })

    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true })

    vi.useFakeTimers()
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(42)
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')

    const { unmount } = render(
      <div>
        {paragraphs.map((p, i) => (
          <ParagraphBlock
            key={p.id}
            para={p}
            index={i}
            isLast={i === paragraphs.length - 1}
            active={i === 0}
            inContext={false}
          />
        ))}
      </div>,
    )

    const resizeAdds = addSpy.mock.calls.filter(([type]) => type === 'resize')
    expect(resizeAdds).toHaveLength(1)

    await act(async () => {
      await Promise.resolve()
    })
    scrollSpy.mockClear()

    // 仅高度变化（innerWidth 没变，等价于手机软键盘弹起/收起）：零重排
    act(() => {
      window.dispatchEvent(new Event('resize'))
      vi.runAllTimers()
    })
    expect(scrollSpy).toHaveBeenCalledTimes(0)

    // 宽度变化（连续触发两次）：合批到同一帧，仅对 10 个段落各读取一次 scrollHeight
    Object.defineProperty(window, 'innerWidth', { value: 640, configurable: true })
    act(() => {
      window.dispatchEvent(new Event('resize'))
      window.dispatchEvent(new Event('resize'))
      vi.runAllTimers()
    })
    expect(scrollSpy).toHaveBeenCalledTimes(10)

    unmount()
    const resizeRemoves = removeSpy.mock.calls.filter(([type]) => type === 'resize')
    expect(resizeRemoves).toHaveLength(1)

    Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true })
  })

  it('大文档（>= 200 段）查找输入防抖生效，超时后产出匹配且按 Enter 立即匹配', () => {
    const paragraphs = Array.from({ length: FIND_DEBOUNCE_PARAS + 5 }, (_, i) => ({
      id: `dp-${i}`,
      text: i === 120 ? '这里埋了一个 needle 关键词。' : `普通正文段落第 ${i + 1} 段`,
    }))
    const doc = {
      id: 'doc-large-find',
      title: '长文查找防抖',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 2000 }],
      activeParagraphId: 'dp-0',
    })

    vi.useFakeTimers()
    render(<Editor />)

    act(() => {
      fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    })
    const input = screen.getByRole('searchbox', { name: '查找正文' })

    // 防抖窗口内尚未扫描正则
    act(() => {
      fireEvent.change(input, { target: { value: 'needle' } })
    })
    expect(screen.queryByText('1 / 1')).toBeNull()

    // 到达防抖时间后显示匹配
    act(() => {
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS)
    })
    expect(screen.getByText('1 / 1')).toBeTruthy()
    expect(useApp.getState().doc?.paragraphs).toHaveLength(FIND_DEBOUNCE_PARAS + 5)

    // 再输入不匹配词后不等防抖直接按 Enter，也应立刻刷新结果
    act(() => {
      fireEvent.change(input, { target: { value: 'missing-term' } })
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(screen.getByText('0 / 0')).toBeTruthy()
  })

  it('多段同时挂载时合并 autosize 回流：所有 height = auto 写入排在首次 scrollHeight 读取之前', async () => {
    const paragraphs = Array.from({ length: 10 }, (_, i) => ({
      id: `mp-${i}`,
      text: `挂载段 ${i + 1}`,
    }))
    const doc = {
      id: 'doc-mount-batch',
      title: '挂载批处理',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 60 }],
      activeParagraphId: 'mp-0',
    })

    let observedContainer: HTMLDivElement | null = null
    const allAutoSnapshots: boolean[] = []
    const scrollSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => {
      if (observedContainer) {
        const tas = Array.from(observedContainer.querySelectorAll('textarea'))
        allAutoSnapshots.push(tas.length === 10 && tas.every((ta) => ta.style.height === 'auto'))
      }
      return 42
    })

    const { container } = render(
      <div>
        {paragraphs.map((p, i) => (
          <ParagraphBlock
            key={p.id}
            para={p}
            index={i}
            isLast={i === paragraphs.length - 1}
            active={i === 0}
            inContext={false}
          />
        ))}
      </div>,
    )
    observedContainer = container as HTMLDivElement

    await act(async () => {
      await Promise.resolve()
    })

    expect(scrollSpy).toHaveBeenCalledTimes(10)
    expect(allAutoSnapshots).toHaveLength(10)
    expect(allAutoSnapshots.every(Boolean)).toBe(true)
    const finalHeights = Array.from(container.querySelectorAll('textarea')).map((ta) => ta.style.height)
    expect(finalHeights.every((h) => h === '43px')).toBe(true)
  })

  it('OutlineBar 在大纲可见期间编辑正文不会触发重渲染', () => {
    const paragraphs = [
      { id: 'p1', text: '第一段正文' },
      { id: 'p2', text: '第二段正文' },
    ]
    const doc = {
      id: 'doc-outline-perf',
      title: '大纲栏重渲染测试',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 10 }],
      activeParagraphId: 'p1',
      outlineBarOpen: true,
      outline: {
        version: 1,
        nodes: [{ id: 'n1', title: '开篇', level: 1, paragraphIds: ['p1', 'p2'] }],
        sourceSig: '',
        extractedAt: 1000,
        adopted: true,
      },
    })

    let renderCount = 0
    render(
      <Profiler
        id="outline-bar"
        onRender={() => {
          renderCount += 1
        }}
      >
        <OutlineBar />
      </Profiler>,
    )
    expect(renderCount).toBe(1)
    renderCount = 0

    act(() => {
      useApp.getState().setParagraphText('p1', '第一段正文（持续输入中）')
      useApp.getState().setParagraphText('p1', '第一段正文（继续键入更多字）')
    })
    expect(renderCount).toBe(0)

    act(() => {
      useApp.getState().openSheet('settings')
    })
    expect(renderCount).toBeGreaterThan(0)
  })

  it('大文档（>= 200 段）查找开启期间编辑正文同样走防抖，不会每次按键同步重扫', () => {
    const paragraphs = Array.from({ length: FIND_DEBOUNCE_PARAS + 5 }, (_, i) => ({
      id: `dp-${i}`,
      text: i === 120 ? '这里埋了一个 needle 关键词。' : `普通正文段落第 ${i + 1} 段`,
    }))
    const doc = {
      id: 'doc-large-find-edit',
      title: '长文查找编辑防抖',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 2000 }],
      activeParagraphId: 'dp-0',
    })

    vi.useFakeTimers()
    render(<Editor />)

    act(() => {
      fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    })
    const input = screen.getByRole('searchbox', { name: '查找正文' })
    act(() => {
      fireEvent.change(input, { target: { value: 'needle' } })
    })
    act(() => {
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS)
    })
    expect(screen.getByText('1 / 1')).toBeTruthy()

    // 在防抖窗口内连续改写其他段落，计数暂保持旧快照；超时后刷新为 1 / 2
    act(() => {
      useApp.getState().setParagraphText('dp-10', '新增的 needle 命中')
    })
    expect(screen.getByText('1 / 1')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(FIND_DEBOUNCE_MS - 10)
    })
    expect(screen.getByText('1 / 1')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(10)
    })
    expect(screen.getByText('1 / 2')).toBeTruthy()
  })

  it('查找栏关闭时在 Editor 中键入正文仅触发 1 次重渲染，不会因 debouncedFind 二次重渲染', () => {
    const paragraphs = [
      { id: 'p1', text: '第一段正文' },
      { id: 'p2', text: '第二段正文' },
    ]
    const doc = {
      id: 'doc-editor-no-double-render',
      title: '单次渲染检验',
      paragraphs,
      createdAt: 1000,
      updatedAt: 1000,
    }
    seedState({
      doc,
      docMetas: [{ id: doc.id, title: doc.title, updatedAt: 1000, chars: 10 }],
      activeParagraphId: 'p1',
    })

    let renderCount = 0
    render(
      <Profiler
        id="editor-root"
        onRender={() => {
          renderCount += 1
        }}
      >
        <Editor />
      </Profiler>,
    )

    // 首轮编辑会把 canUndo 从 false 翻为 true（两次 store 更新）；热身后连续键入处于稳态，仅渲染 1 次
    act(() => {
      useApp.getState().setParagraphText('p1', '第一段正文（首轮热身）')
    })
    renderCount = 0

    act(() => {
      useApp.getState().setParagraphText('p1', '第一段正文（稳态键入）')
    })
    expect(renderCount).toBe(1)
  })
})
