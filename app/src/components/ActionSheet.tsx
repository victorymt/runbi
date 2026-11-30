import { useRef, useState } from 'react'
import { useApp } from '../store'
import { CUSTOM_ACTION } from '../lib/actions'
import { commitActiveParagraph } from './ParagraphBlock'
import { Sheet } from './Sheet'

const PREVIEW_MAX = 44

function preview(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > PREVIEW_MAX ? `${t.slice(0, PREVIEW_MAX)}…` : t
}

/**
 * 动作面板：用户配置的动作列表（默认润色/改写/续写/扩写/缩写）+ 临时自定义指令。
 * 动作的按钮文字和提示词都能在「设置 → 动作与提示词」里改，也可以增删。
 */
export function ActionSheet() {
  const sheet = useApp((s) => s.sheet)
  const doc = useApp((s) => s.doc)
  const activeParagraphId = useApp((s) => s.activeParagraphId)
  const actions = useApp((s) => s.settings.actions)
  const startRun = useApp((s) => s.startRun)
  const closeSheet = useApp((s) => s.closeSheet)
  const openSheet = useApp((s) => s.openSheet)

  const [instruction, setInstruction] = useState('')
  const customRef = useRef<HTMLTextAreaElement>(null)

  const index = doc && activeParagraphId ? doc.paragraphs.findIndex((p) => p.id === activeParagraphId) : -1
  const target = index >= 0 && doc ? doc.paragraphs[index] : null

  /** 点动作：先把未同步的正文落库，再发请求（否则 AI 拿到的可能是上一次的文本） */
  function pick(actionId: string) {
    commitActiveParagraph()
    void startRun(actionId)
  }

  function submitCustom() {
    const text = instruction.trim()
    if (!text) return
    commitActiveParagraph()
    setInstruction('')
    void startRun(CUSTOM_ACTION.id, { instruction: text })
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

        {actions.length > 0 ? (
          <div className="action-grid">
            {actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className="action-item"
                onClick={() => pick(action.id)}
                aria-label={`${action.label}：${action.hint || '自定义动作'}`}
              >
                <div className="action-label">{action.label}</div>
                <div className="action-hint">{action.hint || '自定义动作'}</div>
              </button>
            ))}
          </div>
        ) : (
          <div className="card card--muted small">还没有动作，去「设置 → 动作与提示词」加一个。</div>
        )}

        <div className="row row--between">
          <span className="field-hint">每个按钮的提示词都能自己改</span>
          <button type="button" className="btn btn--sm" onClick={() => openSheet('actions')}>
            编辑动作
          </button>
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
            临时写一句话告诉 AI 怎么改，不用事先存成动作。写完后点下面的「用这句指令生成」。
          </div>
        </div>
      </div>
    </Sheet>
  )
}
