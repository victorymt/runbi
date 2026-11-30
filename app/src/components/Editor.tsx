import { Fragment, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { useApp } from '../store'
import { ParagraphBlock } from './ParagraphBlock'
import { ResultCard } from './ResultCard'
import { Dock } from './Dock'
import { TabBar } from './TabBar'

export function Editor(): JSX.Element {
  const doc = useApp((s) => s.doc)
  const activeId = useApp((s) => s.activeParagraphId)
  // 只订阅结果卡应该挂在哪一段：流式 delta 不会让整个编辑器重渲染
  const resultTargetId = useApp((s) => (s.run ? s.run.targetParagraphId : null))
  const contextCards = useApp((s) => s.contextCards)
  const backToList = useApp((s) => s.backToList)
  const renameDoc = useApp((s) => s.renameDoc)
  const openSheet = useApp((s) => s.openSheet)
  const cancelRun = useApp((s) => s.cancelRun)
  const readOnly = useApp((s) => s.readOnly)
  const toggleReadOnly = useApp((s) => s.toggleReadOnly)

  // 标题用本地状态：store 的 renameDoc 会 trim，直接受控回写会把用户刚敲的空格/光标顶回去
  const [title, setTitle] = useState(doc?.title ?? '')
  const docId = doc?.id ?? null
  useEffect(() => {
    setTitle(useApp.getState().doc?.title ?? '')
  }, [docId])

  const chars = useMemo(
    () => doc?.paragraphs.reduce((n, p) => n + p.text.length, 0) ?? 0,
    [doc],
  )
  const ctxIds = useMemo(() => {
    const set = new Set<string>()
    for (const c of contextCards) {
      if (!c.enabled || c.kind !== 'paragraphs') continue
      for (const id of c.paragraphIds ?? []) set.add(id)
    }
    return set
  }, [contextCards])

  // 目标段落被合并 / 删掉之后结果卡就无处可挂，别让 dock 卡在「停止生成」状态
  useEffect(() => {
    if (!resultTargetId) return
    const exists = doc?.paragraphs.some((p) => p.id === resultTargetId) ?? false
    if (!exists) cancelRun()
  }, [doc, resultTargetId, cancelRun])

  if (!doc) return <div className="app" />

  return (
    <div className="app">
      <header className="topbar">
        <button className="icon-btn" type="button" aria-label="返回文档列表" onClick={backToList}>
          ←
        </button>
        <div className="topbar-title">{doc.title}</div>
        <div className="topbar-actions">
          <button
            className={readOnly ? 'icon-btn icon-btn--active' : 'icon-btn'}
            type="button"
            aria-label={readOnly ? '退出只读模式' : '进入只读模式'}
            aria-pressed={readOnly}
            title={readOnly ? '退出只读模式' : '只读模式（锁定正文，专心阅读）'}
            onClick={toggleReadOnly}
          >
            {readOnly ? '🔓' : '🔒'}
          </button>
          <button
            className="icon-btn"
            type="button"
            aria-label="上下文"
            onClick={() => openSheet('context')}
          >
            🗂️
          </button>
          <button
            className="icon-btn"
            type="button"
            aria-label="设置"
            onClick={() => openSheet('settings')}
          >
            ⚙️
          </button>
        </div>
      </header>

      <TabBar />

      {readOnly && (
        <div className="readonly-bar" role="status">
          <span>🔒 只读模式 · 正文已锁定</span>
          <button type="button" className="btn btn--sm" onClick={toggleReadOnly}>
            退出
          </button>
        </div>
      )}

      <div className="editor-scroll">
        <div className="editor-inner">
          <input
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
            {readOnly && <span className="badge" style={{ marginLeft: 8 }}>只读</span>}
          </div>
          <div className="paras">
            {doc.paragraphs.map((p, i) => (
              <Fragment key={p.id}>
                <ParagraphBlock
                  para={p}
                  index={i}
                  active={p.id === activeId}
                  inContext={ctxIds.has(p.id)}
                />
                {/* 结果卡就挂在被改的那一段后面，一眼能看到改的是哪段 */}
                {resultTargetId === p.id && <ResultCard />}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      <Dock />
    </div>
  )
}
