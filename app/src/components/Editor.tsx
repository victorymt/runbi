import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { canReuseOutlineMarks, mappedParagraphIds, nodeForParagraph, paragraphOutlineMarks } from '../lib/outline'
import type { ParagraphMark } from '../lib/outline'
import type { JSX } from 'react'
import type { ID, Paragraph } from '../types'
import { useApp } from '../store'
import { copyText } from '../lib/clipboard'
import { downloadDocFile, formatDocExport } from '../lib/export'
import type { ExportFormat } from '../lib/export'
import {
  FIND_DEBOUNCE_MS,
  findMatches,
  nearestMatchIndex,
  nextMatchIndexAfterReplace,
  shouldDebounceFind,
  stepMatchIndex,
} from '../lib/find'
import { FindBar } from './FindBar'
import { ParagraphBlock, commitActiveParagraph } from './ParagraphBlock'
import { ResultCard } from './ResultCard'
import { Dock } from './Dock'
import { OutlineBar, useOutlineBar } from './OutlineBar'
import { TabBar } from './TabBar'

const EMPTY_OUTLINE_MARKS = new Map<ID, ParagraphMark>()
const EMPTY_PARAGRAPHS: Paragraph[] = []

export function Editor(): JSX.Element {
  const doc = useApp((s) => s.doc)
  const activeId = useApp((s) => s.activeParagraphId)
  // 只订阅结果卡应该挂在哪一段：流式 delta 不会让整个编辑器重渲染
  const resultTargetId = useApp((s) => (s.run ? s.run.targetParagraphId : null))
  const contextCards = useApp((s) => s.contextCards)
  const outline = useApp((s) => s.outline)
  const locatedRange = useApp((s) => s.locatedRange)
  const outlineBar = useOutlineBar()
  // 当前光标所在条目覆盖的段落：正文里给这几段铺一层很淡的底，
  // 让人不用打开面板也能看出「这一节从第几段到第几段」。
  // 跟随光标，所以是常驻的段落带，而不是点一下才闪的定位高亮。
  const sectionIds = useMemo(() => {
    const nodes = outline.nodes
    if (!nodes.length || !outline.adopted) return new Set<string>()
    const current = nodeForParagraph(nodes, activeId)
    return new Set(current?.paragraphIds ?? [])
  }, [outline.nodes, outline.adopted, activeId])
  const clearLocatedRange = useApp((s) => s.clearLocatedRange)
  const backToList = useApp((s) => s.backToList)
  const renameDoc = useApp((s) => s.renameDoc)
  const openSheet = useApp((s) => s.openSheet)
  const cancelRun = useApp((s) => s.cancelRun)
  const readOnly = useApp((s) => s.readOnly)
  const toggleReadOnly = useApp((s) => s.toggleReadOnly)
  const toast = useApp((s) => s.toast)
  const undo = useApp((s) => s.undo)
  const redo = useApp((s) => s.redo)
  const replaceMatch = useApp((s) => s.replaceMatch)
  const replaceAllMatches = useApp((s) => s.replaceAllMatches)
  // 只订阅「能不能撤销 / 重做」两个布尔值：历史里存着整篇文档快照，订阅 history 对象会让编辑每敲一下都重渲染
  const canUndo = useApp((s) => s.history.past.length > 0)
  const canRedo = useApp((s) => s.history.future.length > 0)

  // 标题用本地状态：store 的 renameDoc 会 trim，直接受控回写会把用户刚敲的空格/光标顶回去。
  // 但撤销/重做/切标签会改回标题，输入框没聚焦时要跟着回写，否则顶栏显示的还是旧标题。
  const [title, setTitle] = useState(doc?.title ?? '')
  const titleRef = useRef<HTMLInputElement | null>(null)
  const docId = doc?.id ?? null
  const docTitle = doc?.title ?? ''
  useEffect(() => {
    const el = titleRef.current
    if (el && document.activeElement === el) return
    setTitle(useApp.getState().doc?.title ?? '')
  }, [docId, docTitle])

  const [findOpen, setFindOpen] = useState(false)
  const [showReplace, setShowReplace] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [debouncedFind, setDebouncedFind] = useState<{
    query: string
    paragraphs: Paragraph[]
  }>({
    query: '',
    paragraphs: EMPTY_PARAGRAPHS,
  })
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [matchIndex, setMatchIndex] = useState(-1)
  const [findFocusSignal, setFindFocusSignal] = useState(0)

  // 桌面端撤销 / 重做与查找 / 替换快捷键。
  // 段落正文必须拦住走 store 历史：原生 textarea 有自己的 undo 栈，放给它会让 DOM 和 store
  // 各退一步、正文对不上。设置/动作编辑这些面板里的输入框仍交给浏览器原生撤销。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.isComposing) return
      const state = useApp.getState()
      if (!state.doc || state.sheet) return
      const key = e.key.toLowerCase()
      if (key === 'f') {
        e.preventDefault()
        commitActiveParagraph()
        setFindOpen(true)
        setFindFocusSignal((n) => n + 1)
        return
      }
      if (key === 'h') {
        if (state.readOnly) return
        e.preventDefault()
        commitActiveParagraph()
        setFindOpen(true)
        setShowReplace(true)
        setFindFocusSignal((n) => n + 1)
        return
      }
      if (key !== 'z' && key !== 'y') return
      if (state.readOnly) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT') return
      // 段落正文带 data-para-editor 语义标记（不靠 CSS 类名，样式改名不会让拦截静默失效）
      if (tag === 'TEXTAREA' && !target?.hasAttribute('data-para-editor')) return
      e.preventDefault()
      if (key === 'y' || e.shiftKey) state.redo()
      else state.undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // 只读 / 上下文 / 设置收进「⋯」：编辑界面只保留撤销/重做两个高频动作。
  // 用 popover 而不是 sheet：这三个都是轻量入口，sheet 会盖住正文。
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const menuItemRefs = useRef<(HTMLButtonElement | null)[]>([])

  /** 关菜单并把焦点还给触发器：点菜单项后按钮会被卸载，不还焦点的话键盘用户会掉到 body */
  function closeMenu(): void {
    setMenuOpen(false)
    menuTriggerRef.current?.focus()
  }

  useEffect(() => {
    if (!menuOpen) return
    // 打开后焦点进第一项；menu 语义下方向键要能在项间移动
    menuItemRefs.current.find((el): el is HTMLButtonElement => Boolean(el))?.focus()
    function onDocPointer(e: PointerEvent) {
      const el = menuRef.current
      if (el && e.target instanceof Node && el.contains(e.target)) return
      setMenuOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeMenu()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      // 焦点已经离开菜单（例如 Tab 到正文）时别再抢方向键，否则正文里的光标移动会被吞掉
      if (!menuRef.current?.contains(document.activeElement)) return
      const items = menuItemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el))
      if (items.length === 0) return
      e.preventDefault()
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      const step = e.key === 'ArrowDown' ? 1 : -1
      const next = index < 0 ? items[0] : items[(index + step + items.length) % items.length]
      next?.focus()
    }
    document.addEventListener('pointerdown', onDocPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDocPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  /** 复制全文：先提交正在编辑的段落，确保拿到屏幕上的最新正文 */
  async function handleCopyAll(): Promise<void> {
    commitActiveParagraph()
    const current = useApp.getState().doc
    if (!current) return
    const text = formatDocExport(current, 'txt')
    const ok = await copyText(text)
    toast(ok ? `已复制全文（${text.length} 字）` : '复制失败，请长按选中后复制', ok ? 'success' : 'error')
  }

  /** 导出为本地文件（.md / .txt） */
  function handleExport(format: ExportFormat): void {
    commitActiveParagraph()
    const current = useApp.getState().doc
    if (!current) return
    const ok = downloadDocFile(current, format)
    if (ok) toast(`已导出 ${format.toUpperCase()} 文件`, 'success')
    else toast('当前环境不支持直接下载，请使用「复制全文」', 'error')
  }

  // 撤销/重做两个按钮只有图标和回调不同，统一成配置渲染，加 aria-keyshortcuts / 新动作时不用改两处
  const historyActions = [
    { label: '撤销', icon: '↶', hint: '撤销（Ctrl+Z / ⌘Z）', enabled: canUndo, run: undo },
    { label: '重做', icon: '↷', hint: '重做（Ctrl+Shift+Z / Ctrl+Y）', enabled: canRedo, run: redo },
  ]

  // 从大纲条目「看这几段」：滚到第一段并高亮，1.6 秒后自动清掉高亮。
  // 不抢焦点（手机上激活段落会弹键盘，挡住要看的正文）。
  useEffect(() => {
    if (!locatedRange) return
    const el = document.querySelector(`[data-para-index="${locatedRange.from}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    const timer = window.setTimeout(() => clearLocatedRange(), 1600)
    return () => window.clearTimeout(timer)
  }, [locatedRange, clearLocatedRange])

  const chars = useMemo(
    () => doc?.paragraphs.reduce((n, p) => n + p.text.length, 0) ?? 0,
    [doc],
  )
  const activeParaInfo = useMemo(() => {
    if (!doc || !activeId) return null
    const idx = doc.paragraphs.findIndex((p) => p.id === activeId)
    if (idx < 0) return null
    return { index: idx + 1, chars: doc.paragraphs[idx].text.length }
  }, [doc, activeId])
  const mappedOutlineIds = useMemo(() => mappedParagraphIds(outline.nodes), [outline])

  const outlineMarksCacheRef = useRef<{
    outline: typeof outline
    paragraphs: Paragraph[]
    marks: Map<ID, ParagraphMark>
  } | null>(null)

  const outlineMarks = useMemo(() => {
    if (!doc) {
      outlineMarksCacheRef.current = null
      return EMPTY_OUTLINE_MARKS
    }
    const cached = outlineMarksCacheRef.current
    if (
      cached &&
      cached.outline === outline &&
      canReuseOutlineMarks(cached.paragraphs, doc.paragraphs, mappedOutlineIds)
    ) {
      // 顺带把快照推进到最新引用，避免长时间持有旧段落数组
      cached.paragraphs = doc.paragraphs
      return cached.marks
    }
    const marks = paragraphOutlineMarks(outline.nodes, outline, doc.paragraphs)
    outlineMarksCacheRef.current = { outline, paragraphs: doc.paragraphs, marks }
    return marks
  }, [outline, doc, mappedOutlineIds])
  const ctxIds = useMemo(() => {
    const set = new Set<string>()
    for (const c of contextCards) {
      if (c.enabled === false || c.kind !== 'paragraphs') continue
      for (const id of c.paragraphIds ?? []) set.add(id)
    }
    return set
  }, [contextCards])

  const hasDoc = doc !== null
  const currentParagraphs = doc?.paragraphs ?? EMPTY_PARAGRAPHS
  const shouldDebounce = shouldDebounceFind(currentParagraphs.length, chars)
  const shouldTrackDebouncedFind = findOpen && Boolean(findQuery) && shouldDebounce
  // 查找未激活时钉死在 EMPTY_PARAGRAPHS，防止每次键入正文都触发 debouncedFind 导致编辑器二次重渲染
  const watchedParagraphs = shouldTrackDebouncedFind ? currentParagraphs : EMPTY_PARAGRAPHS

  useEffect(() => {
    if (!shouldTrackDebouncedFind) {
      setDebouncedFind((prev) =>
        prev.query === '' && prev.paragraphs === EMPTY_PARAGRAPHS
          ? prev
          : { query: '', paragraphs: EMPTY_PARAGRAPHS },
      )
      return
    }
    const timer = window.setTimeout(() => {
      setDebouncedFind({ query: findQuery, paragraphs: watchedParagraphs })
    }, FIND_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [shouldTrackDebouncedFind, findQuery, watchedParagraphs])

  const activeFindQuery = shouldTrackDebouncedFind ? debouncedFind.query : findQuery
  const activeFindParagraphs = shouldTrackDebouncedFind ? debouncedFind.paragraphs : currentParagraphs

  const findResult = useMemo(() => {
    if (!findOpen || !hasDoc) return { matches: [], capped: false }
    return findMatches(activeFindParagraphs, activeFindQuery, { caseSensitive })
  }, [findOpen, hasDoc, activeFindParagraphs, activeFindQuery, caseSensitive])

  const activeMatchIndex = nearestMatchIndex(findResult.matches, activeId, matchIndex)
  const currentMatch = activeMatchIndex >= 0 ? findResult.matches[activeMatchIndex] : null

  const matchCountByPara = useMemo(() => {
    const counts = new Map<ID, number>()
    for (const m of findResult.matches) {
      counts.set(m.paragraphId, (counts.get(m.paragraphId) ?? 0) + 1)
    }
    return counts
  }, [findResult.matches])

  // 当前命中段落变化时滚到视野内（不抢输入框焦点，避免手机端弹键盘遮挡）
  const currentMatchParaId = currentMatch?.paragraphId ?? null
  const currentMatchParaIdx = currentMatch?.paragraphIndex ?? -1
  useEffect(() => {
    if (!findOpen || currentMatchParaIdx < 0) return
    const el = document.querySelector(`[data-para-index="${currentMatchParaIdx + 1}"]`)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [findOpen, currentMatchParaId, currentMatchParaIdx, activeMatchIndex])

  function handleFindStep(delta: -1 | 1): void {
    if ((activeFindQuery !== findQuery || activeFindParagraphs !== currentParagraphs) && doc) {
      setDebouncedFind({ query: findQuery, paragraphs: currentParagraphs })
      const immediate = findMatches(doc.paragraphs, findQuery, { caseSensitive })
      const baseIndex = nearestMatchIndex(immediate.matches, activeId, -1)
      setMatchIndex(stepMatchIndex(baseIndex, immediate.matches.length, delta))
      return
    }
    setMatchIndex(stepMatchIndex(activeMatchIndex, findResult.matches.length, delta))
  }

  function handleReplaceOne(replacement: string): void {
    commitActiveParagraph()
    if (!currentMatch) return
    const ok = replaceMatch(currentMatch, replacement)
    if (!ok) return
    const latest = useApp.getState().doc
    if (!latest) return
    setDebouncedFind({ query: findQuery, paragraphs: latest.paragraphs })
    const after = findMatches(latest.paragraphs, findQuery, { caseSensitive })
    const cleanLen = replacement.replace(/\r\n?/g, '\n').length
    setMatchIndex(nextMatchIndexAfterReplace(after.matches, currentMatch.paragraphIndex, currentMatch.start + cleanLen))
  }

  function handleReplaceAll(replacement: string): void {
    commitActiveParagraph()
    const count = replaceAllMatches(findQuery, replacement, { caseSensitive })
    setDebouncedFind({
      query: findQuery,
      paragraphs: useApp.getState().doc?.paragraphs ?? EMPTY_PARAGRAPHS,
    })
    if (count > 0) {
      setMatchIndex(-1)
      toast(`已替换 ${count} 处`, 'success')
    } else {
      toast('没有需要替换的内容', 'info')
    }
  }

  // 目标段落被合并 / 删掉之后结果卡就无处可挂，别让 dock 卡在「停止生成」状态
  useEffect(() => {
    if (!resultTargetId) return
    const exists = doc?.paragraphs.some((p) => p.id === resultTargetId) ?? false
    if (!exists) cancelRun()
  }, [doc, resultTargetId, cancelRun])

  if (!doc) return <div className="app" />

  // 大纲条是绝对定位在 dock 之上的：正文底部要按它的实际高度补留白，
  // 否则最后一段会被它盖住（.app--bar / --bar-collapsed 只负责把高度告诉 CSS）
  const appClass = outlineBar.visible
    ? `app app--bar${outlineBar.open ? '' : ' app--bar-collapsed'}`
    : 'app'

  return (
    <div className={appClass}>
      <header className="topbar">
        <button className="icon-btn" type="button" aria-label="返回文档列表" onClick={backToList}>
          ←
        </button>
        <div className="topbar-title">{doc.title}</div>
        <div className="topbar-actions">
          {historyActions.map((action) => (
            <button
              key={action.label}
              className="icon-btn"
              type="button"
              aria-label={action.label}
              title={action.hint}
              disabled={!action.enabled || readOnly}
              onClick={action.run}
            >
              {action.icon}
            </button>
          ))}
          <div className="topbar-menu-wrap" ref={menuRef}>
            <button
              ref={menuTriggerRef}
              className="icon-btn"
              type="button"
              aria-label="更多"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="更多操作"
              onClick={() => setMenuOpen((v) => !v)}
            >
              ⋯
            </button>
            {menuOpen && (
              <div className="topbar-menu" role="menu" aria-label="更多操作">
                <button
                  ref={(el) => {
                    menuItemRefs.current[0] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    openSheet('outline')
                  }}
                >
                  大纲
                </button>
                <button
                  ref={(el) => {
                    menuItemRefs.current[1] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    openSheet('context')
                  }}
                >
                  上下文
                </button>
                <button
                  ref={(el) => {
                    menuItemRefs.current[2] = el
                  }}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={readOnly}
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    toggleReadOnly()
                  }}
                >
                  只读模式
                  {readOnly && (
                    <span className="menu-item-state" aria-hidden="true">
                      已开启
                    </span>
                  )}
                </button>
                <div className="menu-sep" role="separator" />
                <button
                  ref={(el) => {
                    menuItemRefs.current[3] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    commitActiveParagraph()
                    setFindOpen(true)
                    setShowReplace(!readOnly)
                    setFindFocusSignal((n) => n + 1)
                  }}
                >
                  查找替换
                </button>
                <div className="menu-sep" role="separator" />
                <button
                  ref={(el) => {
                    menuItemRefs.current[4] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    commitActiveParagraph()
                    openSheet('versions')
                  }}
                >
                  历史版本
                </button>
                <button
                  ref={(el) => {
                    menuItemRefs.current[5] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    void handleCopyAll()
                  }}
                >
                  复制全文
                </button>
                <button
                  ref={(el) => {
                    menuItemRefs.current[6] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    handleExport('md')
                  }}
                >
                  导出 Markdown
                </button>
                <button
                  ref={(el) => {
                    menuItemRefs.current[7] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    handleExport('txt')
                  }}
                >
                  导出纯文本
                </button>
                <div className="menu-sep" role="separator" />
                <button
                  ref={(el) => {
                    menuItemRefs.current[8] = el
                  }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    closeMenu()
                    openSheet('settings')
                  }}
                >
                  设置
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <TabBar />

      {readOnly && (
        <div className="readonly-bar" role="status">
          <span>READ-ONLY · 正文已锁定</span>
          <button type="button" className="btn btn--sm" onClick={toggleReadOnly}>
            退出只读
          </button>
        </div>
      )}

      <FindBar
        open={findOpen}
        showReplace={showReplace}
        query={findQuery}
        caseSensitive={caseSensitive}
        matches={findResult.matches}
        capped={findResult.capped}
        currentIndex={activeMatchIndex}
        readOnly={readOnly}
        focusSignal={findFocusSignal}
        onQueryChange={(q) => {
          setFindQuery(q)
          setMatchIndex(-1)
        }}
        onToggleCase={() => {
          setDebouncedFind({ query: findQuery, paragraphs: currentParagraphs })
          setCaseSensitive((v) => !v)
          setMatchIndex(-1)
        }}
        onToggleReplace={() => setShowReplace((v) => !v)}
        onStep={handleFindStep}
        onReplaceOne={handleReplaceOne}
        onReplaceAll={handleReplaceAll}
        onClose={() => setFindOpen(false)}
      />

      <div className="editor-scroll">
        <div className="editor-inner">
          <input
            ref={titleRef}
            className="doc-title-input"
            value={title}
            placeholder="未命名文档"
            aria-label="文档标题"
            readOnly={readOnly}
            onChange={(e) => {
              const v = e.target.value
              setTitle(v)
              renameDoc(v)
            }}
            onBlur={() => setTitle(useApp.getState().doc?.title ?? '')}
          />
          <div className="doc-meta">
            {chars} 字 · {doc.paragraphs.length} 段
            {activeParaInfo && (
              <span>
                {' '}
                · 当前第 {activeParaInfo.index} 段 {activeParaInfo.chars} 字
              </span>
            )}
            {readOnly && <span className="badge doc-meta-badge">只读</span>}
          </div>
          <div className="paras">
            {doc.paragraphs.map((p, i) => (
              <Fragment key={p.id}>
                <ParagraphBlock
                  para={p}
                  index={i}
                  isLast={i === doc.paragraphs.length - 1}
                  active={p.id === activeId}
                  inContext={ctxIds.has(p.id)}
                  outlineMark={outlineMarks.get(p.id)}
                  located={
                    locatedRange !== null && (locatedRange.ids?.has(p.id) ?? (i + 1 >= locatedRange.from && i + 1 <= locatedRange.to))
                  }
                  inSection={sectionIds.has(p.id)}
                  findMatchCount={findOpen ? matchCountByPara.get(p.id) : undefined}
                  findCurrent={findOpen && currentMatchParaId === p.id}
                />
                {/* 结果卡就挂在被改的那一段后面，一眼能看到改的是哪段 */}
                {resultTargetId === p.id && <ResultCard />}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      {/* 大纲条放在正文与动作条之间：手机上这是唯一能「边看正文边看结构」的位置 */}
      <OutlineBar />
      <Dock />
    </div>
  )
}
