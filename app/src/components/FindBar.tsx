import { useEffect, useRef, useState } from 'react'
import type { JSX, KeyboardEvent } from 'react'
import type { FindMatch } from '../lib/find'

export interface FindBarProps {
  open: boolean
  showReplace: boolean
  query: string
  caseSensitive: boolean
  matches: FindMatch[]
  capped: boolean
  currentIndex: number
  readOnly: boolean
  focusSignal: number
  onQueryChange: (q: string) => void
  onToggleCase: () => void
  onToggleReplace: () => void
  onStep: (delta: -1 | 1) => void
  onReplaceOne: (replacement: string) => void
  onReplaceAll: (replacement: string) => void
  onClose: () => void
}

/** 编辑器顶栏下方的轻量查找/替换条：跨段落跳转定位、不抢正文焦点。 */
export function FindBar({
  open,
  showReplace,
  query,
  caseSensitive,
  matches,
  capped,
  currentIndex,
  readOnly,
  focusSignal,
  onQueryChange,
  onToggleCase,
  onToggleReplace,
  onStep,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: FindBarProps): JSX.Element | null {
  const [replacement, setReplacement] = useState('')
  const findInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) {
      setReplacement('')
      return
    }
    findInputRef.current?.focus()
    findInputRef.current?.select()
  }, [open, focusSignal])

  if (!open) return null

  const hasMatches = matches.length > 0

  let countText = ''
  if (query.length > 0) {
    if (matches.length === 0) {
      countText = '0 / 0'
    } else {
      const capSuffix = capped ? '+' : ''
      countText = `${currentIndex + 1} / ${matches.length}${capSuffix}`
    }
  }

  function handleContainerKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  function handleFindKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      onStep(e.shiftKey ? -1 : 1)
    }
  }

  function handleReplaceKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !readOnly) {
      e.preventDefault()
      onReplaceOne(replacement)
    }
  }

  return (
    <div className="find-bar" role="region" aria-label="查找与替换" onKeyDown={handleContainerKeyDown}>
      <div className="find-row">
        {!readOnly && (
          <button
            type="button"
            className="find-btn"
            aria-label={showReplace ? '收起替换' : '展开替换'}
            aria-expanded={showReplace}
            onClick={onToggleReplace}
          >
            {showReplace ? '▾' : '▸'}
          </button>
        )}
        <input
          ref={findInputRef}
          type="search"
          className="find-input"
          aria-label="查找正文"
          placeholder="查找正文…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleFindKeyDown}
        />
        <span className="find-count" aria-live="polite">
          {countText}
        </span>
        <button
          type="button"
          className={caseSensitive ? 'find-btn find-btn--on' : 'find-btn'}
          aria-label="区分大小写"
          aria-pressed={caseSensitive}
          onClick={onToggleCase}
        >
          Aa
        </button>
        <button
          type="button"
          className="find-btn"
          aria-label="上一处"
          disabled={!hasMatches}
          onClick={() => onStep(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="find-btn"
          aria-label="下一处"
          disabled={!hasMatches}
          onClick={() => onStep(1)}
        >
          ↓
        </button>
        <button type="button" className="find-btn" aria-label="关闭查找" onClick={onClose}>
          ✕
        </button>
      </div>

      {showReplace && !readOnly && (
        <div className="find-row">
          <input
            type="text"
            className="find-input"
            aria-label="替换为"
            placeholder="替换为…"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={handleReplaceKeyDown}
          />
          <button
            type="button"
            className="btn btn--sm"
            aria-label="替换当前"
            disabled={!hasMatches}
            onClick={() => onReplaceOne(replacement)}
          >
            替换
          </button>
          <button
            type="button"
            className="btn btn--sm"
            aria-label="全部替换"
            disabled={!hasMatches}
            onClick={() => onReplaceAll(replacement)}
          >
            全部替换
          </button>
        </div>
      )}
    </div>
  )
}
