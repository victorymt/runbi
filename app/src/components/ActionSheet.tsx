import { useRef, useState } from 'react'
import { useApp } from '../store'
import { ACTIONS } from '../lib/actions'
import type { AiActionId } from '../types'
import { Sheet } from './Sheet'

const PREVIEW_MAX = 44

function preview(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > PREVIEW_MAX ? `${t.slice(0, PREVIEW_MAX)}…` : t
}

/**
 * 动作面板：六个预设动作 + 自定义指令。
 * 点「自定义」不直接发请求，而是把焦点送到下面的输入框（没写指令发出去没有意义）。
 */
export function ActionSheet() {
  const sheet = useApp((s) => s.sheet)
  const doc = useApp((s) => s.doc)
  const activeParagraphId = useApp((s) => s.activeParagraphId)
  const startRun = useApp((s) => s.startRun)
  const closeSheet = useApp((s) => s.closeSheet)

  const [instruction, setInstruction] = useState('')
  const customRef = useRef<HTMLTextAreaElement>(null)

  const index = doc && activeParagraphId ? doc.paragraphs.findIndex((p) => p.id === activeParagraphId) : -1
  const target = index >= 0 && doc ? doc.paragraphs[index] : null

  function pick(id: AiActionId) {
    if (id === 'custom') {
      customRef.current?.focus()
      return
    }
    void startRun(id)
  }

  function submitCustom() {
    const text = instruction.trim()
    if (!text) return
    setInstruction('')
    void startRun('custom', { instruction: text })
  }

  return (
    <Sheet
      open={sheet === 'action'}
      title="这一段想怎么改"
      onClose={closeSheet}
      foot={
        <button
          type="button"
          className="btn btn--primary btn--block"
          disabled={!instruction.trim()}
          onClick={submitCustom}
        >
          用这句指令生成
        </button>
      }
    >
      <div className="card-list">
        {target ? (
          <div className="card card--muted">
            <div className="card-list">
              <div className="row row--between">
                <span className="small">
                  第 {index + 1} 段 · {target.text.trim().length} 字
                </span>
                <span className="badge">目标段落</span>
              </div>
              <div className="small muted">{preview(target.text) || '（这一段还是空的，可以先用续写）'}</div>
            </div>
          </div>
        ) : (
          <div className="card card--muted small">先在正文里点一个段落，再来选动作。</div>
        )}

        <div className="action-grid">
          {ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              className="action-item"
              onClick={() => pick(action.id)}
              aria-label={`${action.label}：${action.hint}`}
            >
              <div className="action-label">{action.label}</div>
              <div className="action-hint">{action.hint}</div>
            </button>
          ))}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="action-custom">
            自定义指令
          </label>
          <textarea
            id="action-custom"
            ref={customRef}
            className="textarea"
            rows={3}
            value={instruction}
            placeholder="例如：改得更口语一点 / 删掉重复的形容 / 写成给客户看的正式语气"
            onChange={(e) => setInstruction(e.target.value)}
          />
          <div className="field-hint">
            写一句话告诉 AI 怎么改，比预设更精确。上面的「自定义」点一下会跳到这里。
          </div>
        </div>
      </div>
    </Sheet>
  )
}
