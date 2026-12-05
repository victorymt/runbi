import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type {
  ChangeEvent,
  CompositionEvent,
  FocusEvent,
  JSX,
  KeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from 'react'
import { useApp } from '../store'
import { isCaretAtBoundary, type CaretMoveDir } from '../lib/paragraphs'
import type { ID, Paragraph } from '../types'
import type { ParagraphMark } from '../lib/outline'

// ============================================================
// 模块级注册表：store 只记录「哪一段被激活」，但真正把焦点/光标
// 放回 textarea 需要等 React 渲染完。切段、合并都要用它做跨段聚焦。
// ============================================================

interface EditorEntry {
  el: HTMLTextAreaElement
  /** 该 textarea 当前是否处于输入法组合（拼音）状态 */
  composing: boolean
}

const editors = new Map<ID, EditorEntry>()

let resizeListening = false
let resizeScheduled: number | null = null
let resizeScheduledType: 'raf' | 'timer' | null = null
let lastViewportWidth = typeof window !== 'undefined' ? window.innerWidth : 0

function batchAutosizeElements(els: HTMLTextAreaElement[]): void {
  if (els.length === 0) return
  // 写 -> 读 -> 写 三阶段批处理：把 N 次强制同步回流压成 1 次
  for (const el of els) el.style.height = 'auto'
  const heights = els.map((el) => el.scrollHeight + 1)
  for (let i = 0; i < els.length; i += 1) {
    els[i].style.height = `${heights[i]}px`
  }
}

function batchAutosizeAll(): void {
  resizeScheduled = null
  resizeScheduledType = null
  const els: HTMLTextAreaElement[] = []
  for (const entry of editors.values()) els.push(entry.el)
  batchAutosizeElements(els)
}

const pendingAutosize = new Set<HTMLTextAreaElement>()
let autosizeQueued = false

function flushPendingAutosize(): void {
  autosizeQueued = false
  if (pendingAutosize.size === 0) return
  const els = Array.from(pendingAutosize).filter((el) => el.isConnected)
  pendingAutosize.clear()
  batchAutosizeElements(els)
}

/**
 * 首屏挂载与批量替换会把同一 commit 里的多个段落同时排入微任务队列，
 * 合并为一次 write -> read -> write，避免每个 textarea 独立触发强制回流。
 */
function scheduleBatchAutosize(el: HTMLTextAreaElement): void {
  pendingAutosize.add(el)
  if (autosizeQueued) return
  autosizeQueued = true
  queueMicrotask(flushPendingAutosize)
}

function cancelScheduledResize(): void {
  if (resizeScheduled === null) return
  if (
    resizeScheduledType === 'raf' &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(resizeScheduled)
  } else if (typeof window !== 'undefined') {
    window.clearTimeout(resizeScheduled)
  }
  resizeScheduled = null
  resizeScheduledType = null
}

function handleViewportResize(): void {
  if (typeof window === 'undefined') return
  const width = window.innerWidth
  // 手机软键盘弹起/收起只改视口高度、不改文本折行宽度，直接跳过避免全篇重排
  if (width === lastViewportWidth) return
  lastViewportWidth = width
  if (resizeScheduled !== null) return
  if (typeof window.requestAnimationFrame === 'function') {
    resizeScheduledType = 'raf'
    resizeScheduled = window.requestAnimationFrame(batchAutosizeAll)
  } else {
    resizeScheduledType = 'timer'
    resizeScheduled = window.setTimeout(batchAutosizeAll, 0)
  }
}

function registerEditor(pid: ID, el: HTMLTextAreaElement, composing: boolean): void {
  const wasEmpty = editors.size === 0
  editors.set(pid, { el, composing })
  if (wasEmpty && !resizeListening && typeof window !== 'undefined') {
    lastViewportWidth = window.innerWidth
    window.addEventListener('resize', handleViewportResize)
    resizeListening = true
  }
}

function unregisterEditor(pid: ID): void {
  const entry = editors.get(pid)
  if (entry) pendingAutosize.delete(entry.el)
  editors.delete(pid)
  if (editors.size === 0 && resizeListening) {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', handleViewportResize)
    }
    resizeListening = false
    cancelScheduledResize()
  }
}

export type CaretPos = number | 'start' | 'end'

function applyCaret(el: HTMLTextAreaElement, caret: CaretPos) {
  const len = el.value.length
  const pos = caret === 'start' ? 0 : caret === 'end' ? len : Math.max(0, Math.min(caret, len))
  try {
    el.setSelectionRange(pos, pos)
  } catch {
    // 个别输入法/浏览器在特定时机调用 setSelectionRange 会抛错，忽略即可
  }
}

/** 立刻把焦点放到某段的 textarea（元素已挂载才有效）。 */
export function focusParagraph(pid: ID, caret: CaretPos = 'end'): boolean {
  const entry = editors.get(pid)
  if (!entry) return false
  entry.el.focus({ preventScroll: true })
  applyCaret(entry.el, caret)
  return true
}

/** 目标段落还没挂载（新建段落）时先记账，等它挂载后再聚焦。 */
let pendingFocus: { id: ID; caret: CaretPos } | null = null

function requestFocus(pid: ID, caret: CaretPos = 'end') {
  if (!focusParagraph(pid, caret)) pendingFocus = { id: pid, caret }
}

/** DOM 即将因段落重排发生节点移动时，先登记期望的焦点与光标位置，等 commit 后在 useLayoutEffect 恢复。 */
function scheduleFocus(pid: ID, caret: CaretPos) {
  pendingFocus = { id: pid, caret }
}

function clearPending(pid: ID) {
  if (pendingFocus && pendingFocus.id === pid) pendingFocus = null
}

/**
 * 兜底防重分裂：某些浏览器引擎/WebView 在 keydown('Enter') preventDefault 并同步把焦点切给新段落后，
 * 仍会把配对的 char('\r') 派发给刚聚焦的新段落。在短时间窗内识别并剥离该孤立前导换行。
 */
const ENTER_ECHO_WINDOW_MS = 100
let recentEnterSplit: { id: ID; at: number } | null = null

/** 只查看、不消费：StrictMode 下 effect 会跑两遍，消费早了第二遍就丢焦点 */
function peekPending(pid: ID): CaretPos | null {
  return pendingFocus && pendingFocus.id === pid ? pendingFocus.caret : null
}

/** 真正把焦点/光标应用出去时才消费掉记账 */
function takePending(pid: ID): CaretPos | null {
  if (pendingFocus && pendingFocus.id === pid) {
    const caret = pendingFocus.caret
    pendingFocus = null
    return caret
  }
  return null
}

function syncToStore(pid: ID, text: string) {
  const s = useApp.getState()
  const p = s.doc?.paragraphs.find((x) => x.id === pid)
  if (p && p.text !== text) s.setParagraphText(pid, text)
}

/**
 * 把「当前正在编辑、可能还没同步进 store」的文本提交掉。
 * 点 dock 触发 AI 之前调用，保证模型拿到的是屏幕上的最新正文。
 * 组合（拼音）进行中绝不提交，否则会把拼音字母写进正文。
 */
export function commitActiveParagraph(): void {
  const active = document.activeElement
  for (const [pid, entry] of editors) {
    if (entry.el === active) {
      if (entry.composing) return
      syncToStore(pid, entry.el.value)
      return
    }
  }
}

function autosize(el: HTMLTextAreaElement) {
  // auto → scrollHeight 是 textarea 自增高的标准做法；
  // +1px 抹平 iOS/Android 对 scrollHeight 的取整差异，避免内部出现滚动条。
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight + 1}px`
}

/** 仅当在有真实排版的环境且高度不超过 1.6 倍行高时，才视为视觉单行（jsdom 中 scrollHeight 为 0 时保守退回 false）。 */
function isVisualSingleLine(el: HTMLTextAreaElement): boolean {
  if (el.scrollHeight <= 0 || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false
  }
  const lineHeight = Number.parseFloat(window.getComputedStyle(el).lineHeight)
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return false
  return el.scrollHeight <= lineHeight * 1.6
}

interface ParagraphBlockProps {
  para: Paragraph
  index: number
  isLast?: boolean
  active: boolean
  inContext: boolean
  /** 大纲一致性标注：待同步 / 大纲外（派生自大纲，不落盘） */
  outlineMark?: ParagraphMark | null
  /** 刚被大纲条目定位到：短暂高亮，帮用户在长文里认出「就是这几段」 */
  located?: boolean
  /** 属于当前大纲条目覆盖的段落：常驻的段落带，随光标移动而变 */
  inSection?: boolean
  /** 查找高亮：当前段落的命中次数与是否停在当前命中上 */
  findMatchCount?: number
  findCurrent?: boolean
}

export const ParagraphBlock = memo(function ParagraphBlock({
  para,
  index,
  isLast,
  active,
  inContext,
  outlineMark,
  located,
  inSection,
  findMatchCount,
  findCurrent,
}: ParagraphBlockProps): JSX.Element {
  const taRef = useRef<HTMLTextAreaElement | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)
  const prevActiveRef = useRef(active)
  /** Shift+Enter 的软换行：放行一次，不要当成切段 */
  const allowNewlineRef = useRef(false)

  const setActiveParagraph = useApp((s) => s.setActiveParagraph)
  const readOnly = useApp((s) => s.readOnly)

  // ---- 注册 / 注销 textarea（共用单一全局宽度 resize 协调器） ----
  const attachRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      taRef.current = el
      if (el) registerEditor(para.id, el, composingRef.current)
      else unregisterEditor(para.id)
    },
    [para.id],
  )

  // ---- 进入只读时把 DOM 拉回 store 的真实内容 ----
  // 场景：正在打拼音时点了只读，组合结束才上屏的那几个字会被 store 守卫拦掉，
  // 于是 DOM 比 store 多出几个字，看起来像「改了没保存」。这里强制对齐。
  useEffect(() => {
    if (!readOnly) return
    const el = taRef.current
    if (el && el.value !== para.text) el.value = para.text
  }, [readOnly, para.text])

  // ---- 外部文本变化（接受 AI 结果 / 导入 / 合并）同步进 textarea ----
  // textarea 是「非受控」的：组合期间 React 若用 value 回写会把中文打断，
  // 所以 DOM 持有正在编辑的文本，store 只做落库，二者在这里对齐。
  useLayoutEffect(() => {
    const el = taRef.current
    if (!el) return
    if (!composingRef.current && el.value !== para.text) {
      const focused = document.activeElement === el
      const caret = el.selectionStart ?? 0
      el.value = para.text
      if (focused) applyCaret(el, Math.min(caret, para.text.length))
    }
    scheduleBatchAutosize(el)
  }, [para.text])

  // ---- store 驱动的激活：DOM 一提交就同步聚焦 ----
  // 这里刻意不用 rAF：后台标签页 / 省电模式会把 rAF 节流到几百毫秒甚至不触发，
  // 而「切段后键盘还留在屏幕上」就取决于这一下聚焦，必须确定性地发生。
  // useLayoutEffect 在 DOM 提交后、绘制前运行，ref 已经挂好，等价于「等重渲染完再 focus」。
  useLayoutEffect(() => {
    if (!active) {
      prevActiveRef.current = false
      return
    }
    const first = !prevActiveRef.current
    prevActiveRef.current = true
    // StrictMode 会 mount→cleanup→mount，所以这里用「看一眼」而不是直接消费 pending
    if (!first && peekPending(para.id) === null) return
    const el = taRef.current
    if (!el) return
    const caret = takePending(para.id)
    if (caret !== null) {
      el.focus({ preventScroll: true })
      applyCaret(el, caret)
    } else if (document.activeElement !== el) {
      el.focus({ preventScroll: true })
    }
    // 切段 / 合并 / 移动后把目标段滚到 dock 之上（.para 的 scroll-margin-bottom 负责留白）
    boxRef.current?.scrollIntoView({ block: 'nearest' })
  }, [active, para.id, index])

  // ---- 组件卸载时清理未触发的重排回调由 unregisterEditor 统一兜底 ----

  // ---------------- 输入 ----------------

  function syncFrom(el: HTMLTextAreaElement) {
    syncToStore(para.id, el.value)
  }

  /** 某些 Android 输入法的回车只插入 \n、不派发可拦截的 keydown：按 \n 兜底切段。 */
  function splitByNewline(el: HTMLTextAreaElement) {
    const parts = el.value.split('\n')
    if (parts.length < 2) return
    // 一次性原子切分：撤销时整段退回，不能拆成「改文字 + 插 N 段」好几个步骤
    const focusId = useApp.getState().splitParagraph(para.id, parts)
    if (!focusId) return
    // parts[0] 若恰好与拆分前 para.text 相等，React 不会因 para.text 变化而回写 DOM；
    // 必须显式把 textarea 恢复成 parts[0]，否则失焦 handleBlur 会把残留的 \n 写回 store。
    if (el.value !== parts[0]) {
      el.value = parts[0]
      autosize(el)
    }
    // 单个回车：光标应在新段开头；多行粘贴：光标落在最后一段末尾
    requestFocus(focusId, parts.length === 2 ? 'start' : 'end')
  }

  function handleChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget
    if (
      recentEnterSplit &&
      recentEnterSplit.id === para.id &&
      Date.now() - recentEnterSplit.at <= ENTER_ECHO_WINDOW_MS &&
      el.value === `\n${para.text}`
    ) {
      recentEnterSplit = null
      el.value = para.text
      applyCaret(el, 'start')
      autosize(el)
      return
    }
    if (recentEnterSplit && recentEnterSplit.id === para.id) {
      recentEnterSplit = null
    }
    autosize(el) // 组合过程中也要跟着长高（只改高度，不动 value，安全）
    if (readOnly) return // 只读：DOM 不该有变化，有也是浏览器回滚过程中的噪声，别写回 store
    if (composingRef.current) return // 组合中：DOM 是草稿，等 compositionend 一次性回写
    if (el.value.includes('\n') && !allowNewlineRef.current) {
      splitByNewline(el)
      return
    }
    allowNewlineRef.current = false
    syncFrom(el)
  }

  function handleCompositionStart() {
    composingRef.current = true
    const entry = editors.get(para.id)
    if (entry) entry.composing = true
  }

  function handleCompositionEnd(e: CompositionEvent<HTMLTextAreaElement>) {
    composingRef.current = false
    const entry = editors.get(para.id)
    if (entry) entry.composing = false
    const el = e.currentTarget
    autosize(el)
    // 组合结束：把这一串中文一次性写回 store（组合期间被跳过的所有字符）
    if (el.value.includes('\n') && !allowNewlineRef.current) splitByNewline(el)
    else syncFrom(el)
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 输入法组合期间所有按键都归输入法：此时拦截方向键/Enter/Backspace 会吞字、打断拼音。
    // nativeEvent.isComposing 是 React 合成事件上最可靠的判断，再叠加 composingRef 兜底。
    if (e.nativeEvent.isComposing || composingRef.current) return
    const el = e.currentTarget

    // 方向键跨段移动光标（只读模式也允许浏览跳转，仅在无修饰键且选区折叠时触发）
    const dirMap: Record<string, CaretMoveDir | undefined> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    }
    const dir = dirMap[e.key]
    if (dir && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? start
      if (isCaretAtBoundary(el.value, start, end, dir, isVisualSingleLine(el))) {
        const doc = useApp.getState().doc
        if (doc) {
          const idx = doc.paragraphs.findIndex((p) => p.id === para.id)
          const neighborOffset = dir === 'up' || dir === 'left' ? -1 : 1
          const neighbor = idx >= 0 ? doc.paragraphs[idx + neighborOffset] : undefined
          if (neighbor) {
            e.preventDefault()
            if (!readOnly) syncFrom(el)
            setActiveParagraph(neighbor.id)
            const targetCaret: CaretPos = neighborOffset === -1 ? 'end' : 'start'
            focusParagraph(neighbor.id, targetCaret)
          }
        }
      }
      return
    }

    if (readOnly) return // 只读：不移动段落、不切段、不合并

    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      syncFrom(el)
      const caret = el.selectionStart ?? el.value.length
      const delta = e.key === 'ArrowUp' ? -1 : 1
      scheduleFocus(para.id, caret)
      if (!useApp.getState().moveParagraphBy(para.id, delta)) {
        clearPending(para.id)
      }
      return
    }

    if (e.key === 'Enter') {
      if (e.shiftKey) {
        if (recentEnterSplit && recentEnterSplit.id === para.id) recentEnterSplit = null
        allowNewlineRef.current = true // Shift+Enter 保留段内软换行
        return
      }
      e.preventDefault()
      const start = el.selectionStart ?? el.value.length
      const end = el.selectionEnd ?? start
      const before = el.value.slice(0, start)
      const after = el.value.slice(end)
      const s = useApp.getState()
      // 前半留本段、后半进新段，两件事必须一步完成（撤销时才不会只剩半截）
      const newId = s.splitParagraph(para.id, [before, after])
      if (newId) {
        recentEnterSplit = { id: newId, at: Date.now() }
        requestFocus(newId, 'start') // 新段聚焦，光标在开头
      }
      return
    }

    if (e.key === 'Backspace') {
      const start = el.selectionStart ?? 0
      const end = el.selectionEnd ?? start
      if (start !== 0 || end !== 0) return
      const s = useApp.getState()
      const doc = s.doc
      if (!doc) return
      const idx = doc.paragraphs.findIndex((p) => p.id === para.id)
      if (idx <= 0) {
        // 首段：只允许删掉空段落（整篇至少保留一段）
        if (el.value === '' && doc.paragraphs.length > 1) {
          e.preventDefault()
          const nextId = doc.paragraphs[1].id
          s.removeParagraph(para.id)
          requestFocus(nextId, 'start')
        }
        return
      }
      e.preventDefault()
      const prev = doc.paragraphs[idx - 1]
      const seam = prev.text.length
      // 合并是原子操作（改上一段 + 删本段 = 一步撤销）；
      // 并完立刻把焦点放回上一段的接缝处：本段一旦卸载焦点会掉到 body，手机键盘会跟着收起
      // 把 DOM 里的实时文本一起递进去：非受控 textarea 可能比 store 新，直接用 store 文本会丢字
      if (s.mergeParagraphUp(para.id, el.value)) focusParagraph(prev.id, seam)
      return
    }
  }

  function handleFocus() {
    if (!active) setActiveParagraph(para.id)
  }

  function handleBlur(e: FocusEvent<HTMLTextAreaElement>) {
    if (composingRef.current) return
    syncFrom(e.currentTarget)
  }

  function handleBoxClick(e: ReactMouseEvent<HTMLDivElement>) {
    if (e.target instanceof Element && e.target.closest('button')) return
    // 点段落留白 / 序号也进入编辑（落点放段尾）
    const el = taRef.current
    if (!el || e.target === el) return
    el.focus()
    applyCaret(el, 'end')
  }

  function flushDraftIfReady(): void {
    const el = taRef.current
    if (el && !composingRef.current) syncFrom(el)
  }

  function handleMoveButton(e: ReactMouseEvent<HTMLButtonElement>, delta: -1 | 1): void {
    e.stopPropagation()
    if (readOnly) return
    flushDraftIfReady()
    const caret = taRef.current?.selectionStart ?? para.text.length
    scheduleFocus(para.id, caret)
    if (!useApp.getState().moveParagraphBy(para.id, delta)) {
      clearPending(para.id)
    }
  }

  function handleInsertBelow(e: ReactMouseEvent<HTMLButtonElement>): void {
    e.stopPropagation()
    if (readOnly) return
    flushDraftIfReady()
    const createdId = useApp.getState().insertParagraphBelow(para.id)
    if (createdId) requestFocus(createdId, 'start')
  }

  const hasMatches = (findMatchCount ?? 0) > 0
  const paraClasses = ['para']
  if (active) paraClasses.push('para--active')
  if (inContext) paraClasses.push('para--ctx')
  if (inSection) paraClasses.push('para--section')
  if (located) paraClasses.push('para--located')
  if (hasMatches) paraClasses.push('para--match')
  if (findCurrent) paraClasses.push('para--match-current')

  return (
    <div
      ref={boxRef}
      className={paraClasses.join(' ')}
      data-para-index={index + 1}
      onClick={handleBoxClick}
    >
      {/* 版心左栏：mono 段号。点留白也进编辑（handleBoxClick 委托到整块） */}
      <span className="para-gutter" aria-hidden="true">
        <span className="para-idx">{index + 1}</span>
        {outlineMark && <span className={`para-dot para-dot--${outlineMark}`} />}
      </span>
      <div className="para-main">
        {(active || inContext || Boolean(outlineMark) || hasMatches) && (
          <div className="para-head">
            {active && !readOnly && <span className="para-kicker">编辑中</span>}
            {active && <span className="para-count">{para.text.length} 字</span>}
            {inContext && <span className="para-badge">上下文</span>}
            {hasMatches && <span className="para-badge para-badge--match">命中 {findMatchCount} 处</span>}
            {outlineMark === 'stale' && <span className="para-badge para-badge--stale">大纲待同步</span>}
            {outlineMark === 'orphan' && <span className="para-badge para-badge--orphan">大纲外内容</span>}
            {active && !readOnly && (
              <div className="para-tools">
                <button
                  type="button"
                  className="para-tool"
                  aria-label="上移本段"
                  title="上移本段（Alt+↑）"
                  disabled={index === 0}
                  onClick={(e) => handleMoveButton(e, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="para-tool"
                  aria-label="下移本段"
                  title="下移本段（Alt+↓）"
                  disabled={Boolean(isLast)}
                  onClick={(e) => handleMoveButton(e, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="para-tool"
                  aria-label="在下方插入段落"
                  title="在下方插入段落"
                  onClick={handleInsertBelow}
                >
                  +
                </button>
              </div>
            )}
          </div>
        )}
        <textarea
          ref={attachRef}
          className={readOnly ? 'para-textarea para-textarea--readonly' : 'para-textarea'}
          aria-label={`第 ${index + 1} 段正文`}
          // 语义标记：Editor 的全局快捷键靠它判断「这是段落正文，撤销要走 store 历史」
          data-para-editor=""
          aria-readonly={readOnly || undefined}
          defaultValue={para.text}
          placeholder={readOnly ? '' : '写点什么…'}
          rows={1}
          readOnly={readOnly}
          autoComplete="off"
          enterKeyHint={readOnly ? 'done' : 'enter'}
          spellCheck={false}
          onChange={handleChange}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onKeyDown={handleKeyDown}
          onFocus={handleFocus}
          onBlur={handleBlur}
        />
      </div>
    </div>
  )
})
