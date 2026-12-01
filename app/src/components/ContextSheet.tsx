import { useMemo, useState } from 'react'
import { useApp } from '../store'
import { estimateBudget } from '../lib/context'
import { isFimActive } from '../lib/fim'
import type { BuildPromptInput } from '../lib/context'
import { estimateTokens } from '../lib/token'
import type { ContextCard, Paragraph } from '../types'
import { Sheet } from './Sheet'

const PREVIEW_MAX = 60

function oneLine(text: string, max = PREVIEW_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function cardText(card: ContextCard, paragraphs: Paragraph[]): string {
  if (card.kind === 'note') return card.text ?? ''
  const ids = card.paragraphIds ?? []
  return paragraphs.filter((p) => ids.includes(p.id)).map((p) => p.text).join('\n')
}

/**
 * 上下文面板：这个产品的差异化所在。
 * 目标是一眼看清「这次到底会送什么给 AI」——预算条 + 每张卡片的来源/字数/token + 开关/删除，
 * 再把「从文档挑段落」「加一条笔记」放在同一屏里，用户不用跳出去。
 */
export function ContextSheet() {
  const sheet = useApp((s) => s.sheet)
  const doc = useApp((s) => s.doc)
  const activeParagraphId = useApp((s) => s.activeParagraphId)
  const cards = useApp((s) => s.contextCards)
  const settings = useApp((s) => s.settings)
  const closeSheet = useApp((s) => s.closeSheet)
  const addParagraphsToContext = useApp((s) => s.addParagraphsToContext)
  const addNoteToContext = useApp((s) => s.addNoteToContext)
  const removeContextCard = useApp((s) => s.removeContextCard)
  const toggleContextCard = useApp((s) => s.toggleContextCard)
  const toast = useApp((s) => s.toast)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [noteLabel, setNoteLabel] = useState('')

  const paragraphs = doc?.paragraphs ?? []
  const targetIndex = useMemo(() => {
    if (!doc || !activeParagraphId) return -1
    return doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
  }, [doc, activeParagraphId])
  const target = targetIndex >= 0 ? paragraphs[targetIndex] : null

  // 预算按「润色」估算：上下文 + 目标段落两块和动作无关，够用且不会因为动作不同跳来跳去
  const budget = useMemo(() => {
    if (!doc || !target) return null
    const input: BuildPromptInput = {
      actionId: 'polish',
      target,
      targetIndex,
      paragraphs: doc.paragraphs,
      contextCards: cards.filter((c) => c.enabled),
      settings,
    }
    try {
      return estimateBudget(input)
    } catch {
      return null
    }
  }, [doc, target, targetIndex, cards, settings])

  const inContextIds = useMemo(() => {
    const set = new Set<string>()
    for (const card of cards) for (const id of card.paragraphIds ?? []) set.add(id)
    return set
  }, [cards])

  const enabledCount = cards.filter((c) => c.enabled).length
  const over = budget ? budget.used > budget.total : false
  const ctxPercent = budget && budget.total > 0 ? Math.min(100, (budget.segments.context / budget.total) * 100) : 0
  const targetPercent =
    budget && budget.total > 0 ? Math.min(100 - ctxPercent, (budget.segments.target / budget.total) * 100) : 0

  function togglePick(id: string, on: boolean) {
    setPicked((prev) => (on ? [...prev, id] : prev.filter((x) => x !== id)))
  }

  function confirmPick() {
    if (picked.length === 0) return
    addParagraphsToContext(picked)
    setPicked([])
    setPickerOpen(false)
  }

  function addNote() {
    const text = note.trim()
    if (!text) return
    addNoteToContext(text, noteLabel.trim() || undefined)
    setNote('')
    setNoteLabel('')
    toast('笔记已加入上下文', 'success')
  }

  function removeCard(card: ContextCard) {
    if (!window.confirm(`从这次请求里移除「${card.label}」？`)) return
    removeContextCard(card.id)
  }

  return (
    <Sheet
      open={sheet === 'context'}
      title="这次送给 AI 的内容"
      onClose={closeSheet}
      foot={
        <button type="button" className="btn btn--block" onClick={closeSheet}>
          完成
        </button>
      }
    >
      <div className="card-list">
        {/* ① token 预算 */}
        {budget ? (
          <div className="card">
            <div className="card-list">
              <div className="row row--between">
                <span className="small">本次预计发送</span>
                <span className="badge">{over ? '超出预算' : `用掉 ${Math.round(budget.ratio * 100)}%`}</span>
              </div>
              <div className="list-item-title">
                ≈ {budget.used.toLocaleString()} / {budget.total.toLocaleString()} tokens（可用）
              </div>
              <div className="token-bar">
                {over ? (
                  <div className="token-bar-seg token-bar-seg--over" style={{ width: '100%' }} />
                ) : (
                  <>
                    <div className="token-bar-seg token-bar-seg--ctx" style={{ width: `${ctxPercent}%` }} />
                    <div className="token-bar-seg token-bar-seg--target" style={{ width: `${targetPercent}%` }} />
                  </>
                )}
              </div>
              <div className="row row--between small muted">
                <span>上下文 {budget.segments.context.toLocaleString()}</span>
                <span>目标段+系统 {budget.segments.target.toLocaleString()}</span>
              </div>
              {over && (
                <div className="result-text--error">
                  {`超出可用预算 ${Math.max(0, budget.used - budget.total).toLocaleString()} tokens，生成时会自动裁掉靠后的上下文。`}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="card card--muted small">先点一个段落，才能估算这次要发多少内容。</div>
        )}

        {isFimActive(settings) && (
          <div className="card card--muted">
            <div className="card-list">
              <div className="small">
                已启用 FIM 接口：勾了「支持 FIM 补全」且结果落点为「插入新段」的动作，会只发送紧邻的连续前文 + 后文，
                不发送【任务】和备注（首段没有前文时仍回退普通对话接口）。
              </div>
              <div className="field-hint">预算条仍按普通对话口径估算；FIM 实际发送的内容更少。</div>
            </div>
          </div>
        )}

        {/* 自动上下文的规则说明（不是空态才说，一直可见） */}
        <div className="card card--muted">
          <div className="card-list">
            <div className="small">相邻段落会自动加入：前 3 段、后 1 段。切换段落时按新位置重新生成。</div>
            <div className="field-hint">
              点卡片可以临时停用（不发送），✕ 删掉；只有「已启用」的卡片会真的发给 AI。
            </div>
          </div>
        </div>

        {/* ② 已选上下文 */}
        <div className="row row--between">
          <span className="field-label">
            上下文（{enabledCount}/{cards.length} 已启用）
          </span>
        </div>

        {cards.length === 0 ? (
          <div className="empty">
            <div className="empty-title">还没有上下文</div>
            <div className="empty-hint">
              当前段落的相邻段落会自动加入，可随时删除。
              <br />
              也可以在下面从本文档挑几段，或加一条笔记。
            </div>
          </div>
        ) : (
          <div className="card-list">
            {cards.map((card) => {
              const text = cardText(card, paragraphs)
              return (
                <div
                  key={card.id}
                  className="card"
                  role="button"
                  tabIndex={0}
                  aria-pressed={card.enabled}
                  aria-label={`${card.label}，${card.enabled ? '已启用' : '已停用'}，点击切换`}
                  onClick={() => toggleContextCard(card.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      toggleContextCard(card.id)
                    }
                  }}
                >
                  <div className="card-list">
                    <div className="row row--wrap">
                      <span className={card.source === 'auto' ? 'chip chip--auto' : 'chip'}>{card.label}</span>
                      <span className="badge">{card.source === 'auto' ? '自动' : '手动'}</span>
                      <span className="badge">≈ {estimateTokens(text).toLocaleString()} tok</span>
                      <span className="badge">{text.trim().length} 字</span>
                      {!card.enabled && <span className="badge">已停用</span>}
                    </div>
                    <div className="row row--between">
                      <span className={card.enabled ? 'small muted' : 'small muted chip--off'}>
                        {oneLine(text) || '（空内容）'}
                      </span>
                      <button
                        type="button"
                        className="chip-x"
                        aria-label={`删除「${card.label}」`}
                        onClick={(e) => {
                          e.stopPropagation()
                          removeCard(card)
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <div className="divider" />

        {/* ③ 添加：从本文档勾选段落 */}
        <div className="field">
          <div className="field-label">从本文档勾选段落</div>
          <button type="button" className="btn btn--block" onClick={() => setPickerOpen((v) => !v)}>
            {pickerOpen ? '收起段落列表' : `📄 选择段落（共 ${paragraphs.length} 段）`}
          </button>
          {pickerOpen && (
            <div className="card-list">
              {paragraphs.length === 0 ? (
                <div className="small muted">本文档还没有段落。</div>
              ) : (
                paragraphs.map((para, i) => {
                  const already = inContextIds.has(para.id)
                  const isTarget = i === targetIndex
                  const locked = already || isTarget
                  return (
                    <label key={para.id} className="list-item">
                      <input
                        type="checkbox"
                        checked={already || picked.includes(para.id)}
                        disabled={locked}
                        onChange={(e) => togglePick(para.id, e.target.checked)}
                      />
                      <div className="list-item-main">
                        <div className="list-item-title">
                          第 {i + 1} 段
                          {already ? ' · 已在上下文' : isTarget ? ' · 正在编辑' : ''}
                        </div>
                        <div className="list-item-sub">{oneLine(para.text) || '（空段落）'}</div>
                      </div>
                    </label>
                  )
                })
              )}
              <button
                type="button"
                className="btn btn--primary btn--block"
                disabled={picked.length === 0}
                onClick={confirmPick}
              >
                加入上下文{picked.length > 0 ? `（${picked.length}）` : ''}
              </button>
            </div>
          )}
        </div>

        {/* ④ 添加：笔记 */}
        <div className="field">
          <div className="field-label">加一条笔记</div>
          <textarea
            className="textarea"
            rows={3}
            value={note}
            placeholder="背景设定、人物关系、语气要求……这些会随请求一起发给 AI"
            onChange={(e) => setNote(e.target.value)}
          />
          <input
            className="input"
            value={noteLabel}
            placeholder="标题（可选），例如：人物设定"
            onChange={(e) => setNoteLabel(e.target.value)}
          />
          <button type="button" className="btn btn--block" disabled={!note.trim()} onClick={addNote}>
            加为上下文
          </button>
        </div>
      </div>
    </Sheet>
  )
}
