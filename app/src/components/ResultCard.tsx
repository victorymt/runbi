import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { useApp } from '../store'
import { useProxyHint } from './useProxyHint'
import { actionMeta } from '../lib/actions'
import { copyText } from '../lib/clipboard'
import { diffStats, diffText } from '../lib/diff'

/** 结果卡露出来时，dock 会盖住滚动区底部，预留出它的高度 */
const DOCK_SPACE = 112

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
  const proxyHint = useProxyHint()
  const setRunMode = useApp((s) => s.setRunMode)
  const acceptRun = useApp((s) => s.acceptRun)
  const discardRun = useApp((s) => s.discardRun)
  const cancelRun = useApp((s) => s.cancelRun)
  const openSheet = useApp((s) => s.openSheet)
  const readOnly = useApp((s) => s.readOnly)
  const toast = useApp((s) => s.toast)
  // 动作是用户可配置的，结果卡标题要跟着用户的改名走
  const actions = useApp((s) => s.settings.actions)
  // 只订阅目标段落的原文文本，供「对比修订」和字数变化使用
  const originalText = useApp((s) => {
    const tid = s.run?.targetParagraphId
    if (!tid || !s.doc) return ''
    return s.doc.paragraphs.find((p) => p.id === tid)?.text ?? ''
  })

  const [diffOpen, setDiffOpen] = useState(false)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const runId = run?.id ?? null

  // 新一次生成时回到成稿视图，避免上一次的开关残留到下一次
  useEffect(() => {
    setDiffOpen(false)
  }, [runId])

  // 只有「完成 + 替换本段 + 非 FIM」才存在原文与改写稿的逐字对比意义
  const canDiff = Boolean(run && run.status === 'done' && run.mode === 'replace' && run.fim !== true)
  const showDiff = canDiff && diffOpen
  const runText = run?.text ?? ''
  const stats = useMemo(
    () => (canDiff ? diffStats(originalText, runText) : null),
    [canDiff, originalText, runText],
  )
  const diffParts = useMemo(
    () => (showDiff ? diffText(originalText, runText) : null),
    [showDiff, originalText, runText],
  )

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

  const copyResult = async () => {
    const ok = await copyText(run.text)
    toast(ok ? '已复制生成结果' : '复制失败，请长按选中后复制', ok ? 'success' : 'error')
  }

  let headTitle = '生成失败'
  if (streaming) headTitle = `${actionLabel}中…`
  else if (done) headTitle = `${actionLabel}完成`

  let deltaLabel = ''
  if (stats) {
    if (stats.deltaChars > 0) deltaLabel = `+${stats.deltaChars}`
    else if (stats.deltaChars < 0) deltaLabel = `${stats.deltaChars}`
    else deltaLabel = '±0'
  }

  const retry = () => {
    const s = useApp.getState()
    // 重试仍然改原来那一段（用户可能已经点了别的段落）
    s.setActiveParagraph(run.targetParagraphId)
    void s.startRun(run.actionId, { instruction: run.instruction, mode: run.mode })
  }

  let bodyContent: JSX.Element
  if (failed) {
    bodyContent = (
      <div className="result-text result-text--error">
        {run.error?.message ?? '生成失败，检查一下 AI 设置再试'}
        {run.error?.detail && (
          <details className="prompt-details">
            <summary>查看详情</summary>
            <pre className="prompt-preview">{run.error.detail}</pre>
          </details>
        )}
      </div>
    )
  } else if (showDiff && diffParts) {
    let diffBody: JSX.Element | JSX.Element[]
    if (stats && !stats.hasChanges) {
      diffBody = <span className="muted">与原文完全一致，没有改动。</span>
    } else {
      diffBody = diffParts.map((part, i) => {
        if (part.op === 'delete') {
          return (
            <del key={i} className="diff-del">
              {part.text}
            </del>
          )
        }
        if (part.op === 'insert') {
          return (
            <ins key={i} className="diff-ins">
              {part.text}
            </ins>
          )
        }
        return <span key={i}>{part.text}</span>
      })
    }
    bodyContent = (
      <div className="result-text result-diff" aria-label="修订对比视图">
        {diffBody}
      </div>
    )
  } else {
    let textContent: string | JSX.Element | null = run.text
    if (!textContent && streaming) textContent = <span className="muted">{proxyHint || '正在生成…'}</span>
    bodyContent = (
      <div className="result-text">
        {textContent}
        {streaming && <span className="stream-caret" />}
      </div>
    )
  }

  return (
    <div className="result-card" ref={cardRef} aria-busy={streaming}>
      <div className="result-head">
        {streaming && <span className="spinner" />}
        <span>{headTitle}</span>
        {run.fim === true && (
          <span className="badge" title="本次走 FIM 补全接口：只发送前后文，不发送动作提示词">
            FIM
          </span>
        )}
        {run.promptTokens > 0 && <span className="result-meta">约 {run.promptTokens} tok</span>}
      </div>

      {run.instruction && <p className="result-instruction">{run.instruction}</p>}

      {trimmed.length > 0 && (
        <div className="result-trimmed">
          {trimmed.map((t, i) => (
            <p key={i}>{t}</p>
          ))}
        </div>
      )}

      {bodyContent}

      {readOnly && <p className="result-note">只读模式：可以看结果，但不能应用到正文。退出只读后再接受。</p>}

      {done && <div className="result-rule" />}

      {done && run.fim !== true && (
        <div className="result-bar">
          <div className="result-modes" role="group" aria-label="结果落点">
            <button
              type="button"
              className={run.mode === 'replace' ? 'result-mode result-mode--on' : 'result-mode'}
              aria-pressed={run.mode === 'replace'}
              onClick={() => setRunMode('replace')}
            >
              替换本段
            </button>
            <button
              type="button"
              className={run.mode === 'append' ? 'result-mode result-mode--on' : 'result-mode'}
              aria-pressed={run.mode === 'append'}
              onClick={() => setRunMode('append')}
            >
              插入新段
            </button>
          </div>
          {canDiff && (
            <div className="result-diff-tools">
              {stats && (
                <span className="result-delta" title="原文字数 → 改写后字数">
                  {stats.beforeChars}→{stats.afterChars} 字（{deltaLabel}）
                </span>
              )}
              <button
                type="button"
                className={showDiff ? 'result-mode result-mode--on' : 'result-mode'}
                aria-pressed={showDiff}
                onClick={() => setDiffOpen((v) => !v)}
              >
                对比修订
              </button>
            </div>
          )}
        </div>
      )}

      {done && run.fim === true && (
        <p className="result-note">FIM 补全只能插入新段（不会覆盖原文）</p>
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
          <button type="button" className="btn btn--ghost" onClick={() => void copyResult()}>
            复制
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
