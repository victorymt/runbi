import { useEffect, useRef } from 'react'
import type { JSX } from 'react'
import { useApp } from '../store'
import { actionMeta } from '../lib/actions'

/** 结果卡露出来时，dock 会盖住滚动区底部，预留出它的高度 */
const DOCK_SPACE = 96

function revealCard(el: HTMLElement | null) {
  if (!el) return
  const scroller = el.closest('.editor-scroll') as HTMLElement | null
  if (!scroller) return
  const box = scroller.getBoundingClientRect()
  const card = el.getBoundingClientRect()
  if (card.top < box.top + 8) {
    // 卡片在可视区上方：对齐到顶部
    scroller.scrollTop += card.top - box.top - 8
    return
  }
  const limit = box.bottom - DOCK_SPACE
  if (card.top > limit - 24) {
    // 卡片被 dock / 键盘挤到下面：把卡片顶部推到 dock 之上
    scroller.scrollTop += card.top - limit + 24
  }
}

export function ResultCard(): JSX.Element | null {
  const run = useApp((s) => s.run)
  const setRunMode = useApp((s) => s.setRunMode)
  const acceptRun = useApp((s) => s.acceptRun)
  const discardRun = useApp((s) => s.discardRun)
  const cancelRun = useApp((s) => s.cancelRun)
  const openSheet = useApp((s) => s.openSheet)
  const readOnly = useApp((s) => s.readOnly)
  // 动作是用户可配置的，结果卡标题要跟着用户的改名走
  const actions = useApp((s) => s.settings.actions)

  const cardRef = useRef<HTMLDivElement | null>(null)
  const runId = run?.id ?? null

  // 结果卡出现 / 重试时滚进可视区。键盘收起会让布局再变一次，所以补一个延时兜底。
  useEffect(() => {
    if (!runId) return
    const reveal = () => revealCard(cardRef.current)
    const raf = requestAnimationFrame(reveal)
    const timer = window.setTimeout(reveal, 260)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [runId])

  if (!run) return null

  const meta = actionMeta(run.actionId, actions)
  // 动作可能已经被删掉：优先用发起时记下的名字，避免标题显示成内部 id
  const actionLabel = run.actionLabel || meta.label
  const streaming = run.status === 'streaming'
  const done = run.status === 'done'
  const failed = run.status === 'error'
  // 超出模型上下文预算时 store 会记下被裁掉的内容，这里如实提示用户
  const trimmed = run.trimmed ?? []

  const retry = () => {
    const s = useApp.getState()
    // 重试仍然改原来那一段（用户可能已经点了别的段落）
    s.setActiveParagraph(run.targetParagraphId)
    void s.startRun(run.actionId, { instruction: run.instruction, mode: run.mode })
  }

  return (
    <div className="result-card" ref={cardRef} aria-busy={streaming}>
      <div className="result-head">
        {streaming && <span className="spinner" />}
        {done && <span>✨</span>}
        {failed && <span>⚠️</span>}
        <span>{streaming ? `${actionLabel}中…` : done ? `${actionLabel}完成` : '生成失败'}</span>
        {run.fim === true && (
          <span className="badge" title="本次走 FIM 补全接口：只发送前后文，不发送动作提示词">
            FIM
          </span>
        )}
        {run.promptTokens > 0 && <span className="muted small">本次约 {run.promptTokens} tok</span>}
      </div>

      {run.instruction && <div className="small muted">{run.instruction}</div>}

      {trimmed.length > 0 && (
        <div className="small muted">
          {trimmed.map((t, i) => (
            <div key={i}>{t}</div>
          ))}
        </div>
      )}

      {failed ? (
        <>
          <div className="result-text result-text--error">
            {run.error?.message ?? '生成失败，检查一下 AI 设置再试'}
          </div>
          {run.error?.detail && (
            <details className="small muted">
              <summary>详情</summary>
              <div className="mono">{run.error.detail}</div>
            </details>
          )}
        </>
      ) : (
        <div className="result-text">
          {run.text || (streaming ? <span className="muted">正在生成…</span> : null)}
          {streaming && <span className="stream-caret" />}
        </div>
      )}

      {readOnly && (
        <div className="small muted" style={{ marginTop: 8 }}>
          🔒 只读模式：可以看结果，但不能应用到正文。退出只读后再接受。
        </div>
      )}

      {done && (
        <div className="result-actions">
          {run.fim === true ? (
            // FIM 生成的是夹在前后文之间的补全文字：覆盖本段会丢原文，所以只给「插入新段」
            <span className="small muted">FIM 补全只能插入新段（不会覆盖原文）</span>
          ) : (
            <>
              <button
                type="button"
                className={`btn btn--sm ${run.mode === 'replace' ? 'btn--primary' : 'btn--ghost'}`}
                onClick={() => setRunMode('replace')}
              >
                替换本段
              </button>
              <button
                type="button"
                className={`btn btn--sm ${run.mode === 'append' ? 'btn--primary' : 'btn--ghost'}`}
                onClick={() => setRunMode('append')}
              >
                插入新段
              </button>
            </>
          )}
        </div>
      )}

      {readOnly && (
        <div className="small muted" style={{ marginTop: 8 }}>
          🔒 只读模式：可以看结果，但不能应用到正文。退出只读后再接受。
        </div>
      )}

      {done && (
        <div className="result-actions">
          <button
            type="button"
            className="btn btn--primary"
            onClick={acceptRun}
            disabled={readOnly}
            title={readOnly ? '只读模式下不能应用结果' : undefined}
          >
            接受
          </button>
          <button type="button" className="btn btn--ghost" onClick={retry}>
            重试
          </button>
          <button type="button" className="btn btn--ghost" onClick={discardRun}>
            丢弃
          </button>
        </div>
      )}

      {streaming && (
        <div className="result-actions">
          <button type="button" className="btn btn--ghost" onClick={cancelRun}>
            停止
          </button>
        </div>
      )}

      {failed && (
        <div className="result-actions">
          <button type="button" className="btn btn--primary" onClick={retry}>
            重试
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => openSheet('settings')}>
            去设置
          </button>
          <button type="button" className="btn btn--ghost" onClick={discardRun}>
            丢弃
          </button>
        </div>
      )}

      {run.promptPreview && (
        <details className="prompt-details">
          <summary className="small muted">
            {run.fim === true ? '查看本次发送的前文与后文（FIM）' : '查看本次提示词（System + User）'}
          </summary>
          <pre className="prompt-preview">{run.promptPreview}</pre>
        </details>
      )}
    </div>
  )
}
