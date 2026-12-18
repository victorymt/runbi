import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../store'
import { buildPromptPlan, estimateBudget } from '../lib/context'
import { copyText } from '../lib/clipboard'
import { shouldUseFim } from '../lib/fim'
import type { BuildPromptInput, Delivery } from '../lib/context'
import { excludeOnRemove, NOTE_CATEGORIES, noteCategory } from '../lib/context-cards'
import { normalizeSmartWindow } from '../lib/smart-window'
import { estimateTokens } from '../lib/token'
import type { ContextCard, NoteCategory, OutlineNode, Paragraph } from '../types'
import { outlineToContextText } from '../lib/outline'
import { Sheet } from './Sheet'

const PREVIEW_MAX = 60

function deliveryLabel(status: Delivery) {
  if (status.kind === 'tail') return `保留末尾 ${status.chars} 字`
  if (status.kind === 'head') return `保留开头 ${status.chars} 字`
  return { disabled: '已停用', omitted: '已省略', full: '完整发送', merged: '已合并', reduced: '已精简',
    target: '已作为目标段', duplicate: '已去重' }[status.kind]
}

function CategorySelect({ label, value, onChange }: {
  label: string; value: NoteCategory; onChange: (category: NoteCategory) => void
}) {
  return (
    <select className="input" aria-label={label} value={value} onChange={(e) => onChange(noteCategory(e.target.value))}>
      {Object.entries(NOTE_CATEGORIES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select>
  )
}

function oneLine(text: string, max = PREVIEW_MAX): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function cardText(card: ContextCard, paragraphs: Paragraph[], outlineNodes: OutlineNode[], targetId?: string): string {
  if (card.kind === 'note') return card.text ?? ''
  // 大纲卡只做引用：这里渲染的就是真正会注入的内容，改完大纲预览立刻跟着变
  if (card.kind === 'outline') return outlineToContextText(outlineNodes).text
  const ids = card.paragraphIds ?? []
  return paragraphs.filter((p) => p.id !== targetId && ids.includes(p.id)).map((p) => p.text).join('\n')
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
  const smart = normalizeSmartWindow(settings.smartWindow)
  const chapterHint = smart.stopAtChapter ? ' · 限本章' : ''
  const closeSheet = useApp((s) => s.closeSheet)
  const addParagraphsToContext = useApp((s) => s.addParagraphsToContext)
  const addNoteToContext = useApp((s) => s.addNoteToContext)
  const outlineNodes = useApp((s) => s.outline.nodes)
  const addOutlineToContext = useApp((s) => s.addOutlineToContext)
  const openSheet = useApp((s) => s.openSheet)
  const readOnly = useApp((s) => s.readOnly)
  const removeContextCard = useApp((s) => s.removeContextCard)
  const toggleContextCard = useApp((s) => s.toggleContextCard)
  const updateContextCard = useApp((s) => s.updateContextCard)
  const moveContextCard = useApp((s) => s.moveContextCard)
  const resetAutoExcluded = useApp((s) => s.resetAutoExcluded)
  const autoExcluded = useApp((s) => s.autoExcluded)
  const toast = useApp((s) => s.toast)

  const hasOutlineCard = cards.some((c) => c.kind === 'outline')

  const [pickerOpen, setPickerOpen] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [noteLabel, setNoteLabel] = useState('')
  const [category, setCategory] = useState<NoteCategory>('reference')
  const [editCategory, setEditCategory] = useState<NoteCategory>('reference')
  const [previewOpen, setPreviewOpen] = useState(false)
  // 面板关闭时收起预览，避免以后再打开时或关闭期间在后台持续组装
  useEffect(() => {
    if (sheet !== 'context') setPreviewOpen(false)
  }, [sheet])
  // 正在编辑的手动卡片（目前只支持备注：段落卡内容跟着文档走，改标题意义不大）
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [editLabel, setEditLabel] = useState('')

  const paragraphs = doc?.paragraphs ?? []
  const targetIndex = useMemo(() => {
    if (!doc || !activeParagraphId) return -1
    return doc.paragraphs.findIndex((p) => p.id === activeParagraphId)
  }, [doc, activeParagraphId])
  const target = targetIndex >= 0 ? paragraphs[targetIndex] : null

  // 动作决定是否带后文、是否走 FIM，以及预留多少输出。切换预览不修改用户的动作设置。
  const [previewId, setPreviewId] = useState<string>()
  const action = settings.actions.find((a) => a.id === previewId) ?? settings.actions[0]
  // 面板关闭时不参与后台重算（ContextSheet 常驻挂载）
  const promptInput = useMemo<BuildPromptInput | null>(() => {
    if (sheet !== 'context' || !doc || !target || !action) return null
    return {
      actionId: action.id,
      target,
      targetIndex,
      paragraphs: doc.paragraphs,
      contextCards: cards,
      // 必须带大纲：预算条按真正会注入的内容估算，否则加了卡片后显示的 token 仍然偏低
      outlineNodes,
      settings,
    }
  }, [sheet, doc, target, targetIndex, cards, outlineNodes, settings, action])

  const budget = useMemo(() => {
    if (!promptInput) return null
    try {
      return estimateBudget(promptInput)
    } catch {
      return null
    }
  }, [promptInput])

  const builtPreview = useMemo(() => {
    if (!promptInput) return null
    try {
      return buildPromptPlan(promptInput)
    } catch {
      return null
    }
  }, [promptInput])

  async function copyPromptPreview() {
    if (!builtPreview) return
    const ok = await copyText(builtPreview.promptPreview)
    toast(ok ? '已复制本次提示词' : '复制失败，请长按选中后复制', ok ? 'success' : 'error')
  }

  const inContextIds = useMemo(() => {
    const set = new Set<string>()
    for (const card of cards) for (const id of card.paragraphIds ?? []) set.add(id)
    return set
  }, [cards])

  const enabledCount = cards.filter((c) => c.enabled !== false).length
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
    addNoteToContext(text, noteLabel.trim() || undefined, category)
    setCategory('reference')
    setNote('')
    setNoteLabel('')
    toast('笔记已加入上下文', 'success')
  }

  function removeCard(card: ContextCard) {
    let message = `从本文档的上下文中移除「${card.label}」？`
    if (excludeOnRemove(card, smart.enabled)) {
      message = `移除「${card.label}」？本文档将从自动上下文中排除相关段落，切换模式后仍然生效。点「恢复自动上下文」可清除全部排除记录。`
    } else if (card.paragraphIds?.length) {
      message = `移除手动卡片「${card.label}」？相邻段落仍可能自动加入上下文。`
    }
    if (!window.confirm(message)) return
    removeContextCard(card.id)
  }

  function startEdit(card: ContextCard) {
    setEditingId(card.id)
    setEditText(card.text ?? '')
    setEditLabel(card.label)
    setEditCategory(noteCategory(card.category))
  }

  function saveEdit(card: ContextCard) {
    if (!editText.trim()) {
      toast('备注内容不能为空', 'error')
      return
    }
    updateContextCard(card.id, { label: editLabel, text: editText, category: editCategory })
    setEditingId(null)
  }

  const userCards = cards.filter((c) => c.source === 'user')
  function userIndexOf(card: ContextCard): number {
    return userCards.findIndex((c) => c.id === card.id)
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
                <label className="field-label" htmlFor="context-action">预览动作</label>
                <select
                  id="context-action"
                  className="input context-action"
                  value={action.id}
                  onChange={(e) => setPreviewId(e.target.value)}
                >
                  {settings.actions.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </div>
              <div className="row row--between">
                <span className="small">{budget.kind === 'fim' ? 'FIM 补全' : '普通对话'} · 裁剪前估算</span>
                <span className="badge">{over ? '超出预算' : `用掉 ${Math.round(budget.ratio * 100)}%`}</span>
              </div>
              <div className="token-total">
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
                <span>{budget.kind === 'fim' ? '目标段' : '目标段及指令'} {budget.segments.target.toLocaleString()}</span>
              </div>
              {builtPreview?.targetDelivery.kind === 'tail' && (
                <div className="field-hint">目标段仅{deliveryLabel(builtPreview.targetDelivery)}</div>
              )}
              {budget.kind === 'fim' && (
                <div className="field-hint">仅发送连续的相邻正文和目标段，跳过备注、大纲和动作提示词。</div>
              )}
              {budget.kind === 'chat' && shouldUseFim(action, settings) && (
                <div className="field-hint">缺少可用前文，本次将使用普通对话。</div>
              )}
              {over && (
                <div className="result-text--error">
                  {`超出预算 ${(budget.used - budget.total).toLocaleString()} tokens，展开预览可查看裁剪结果。`}
                </div>
              )}
              <details
                className="prompt-details"
                open={previewOpen}
                onToggle={(e) => setPreviewOpen(e.currentTarget.open)}
              >
                <summary className="small muted">预览本次将发送的提示词（{action.label}）</summary>
                {previewOpen && builtPreview && (
                  <div className="prompt-preview-wrap">
                    <div className="row row--between">
                      <span className="field-hint">
                        实际约 {builtPreview.promptTokens.toLocaleString()} tokens
                      </span>
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() => void copyPromptPreview()}
                      >
                        复制提示词
                      </button>
                    </div>
                    {builtPreview.trimmed.length > 0 && (
                      <div className="result-trimmed">
                        {builtPreview.trimmed.map((t, i) => (
                          <p key={i}>{t}</p>
                        ))}
                      </div>
                    )}
                    <pre className="prompt-preview">{builtPreview.promptPreview}</pre>
                  </div>
                )}
              </details>
            </div>
          </div>
        ) : (
          <div className="card card--muted small">先点一个段落，才能估算这次要发多少内容。</div>
        )}

        {/* 自动上下文的规则说明（不是空态才说，一直可见） */}
        <div className="card card--muted">
          <div className="card-list">
            <div className="small">
              {smart.enabled
                ? `智能窗口 · 前 ${smart.before} 字、后 ${smart.after} 字${chapterHint}。`
                : `相邻段落会自动加入：前 ${settings.autoPrev} 段、后 ${settings.autoNext} 段（设置里可改）。`}
              切换段落时按新位置重新生成。重复引用的段落只发送一次。
            </div>
            <div className="field-hint">
              普通对话按原文顺序合并连续的前后文，隔开的段落单列为参考资料。↑↓ 可调整备注或参考资料各自的顺序。
              点手动卡片可临时停用，点 ✕ 移除。移除自动卡片会排除相关段落。
              {smart.enabled && '在智能窗口中，移除手动段落卡也会排除相关段落。'}
              两种模式共用本文档的排除记录，点「恢复自动上下文」可全部清除。
            </div>
            {autoExcluded.length > 0 && (
              <button type="button" className="btn btn--sm" onClick={resetAutoExcluded}>
                恢复自动上下文（已排除 {autoExcluded.length} 段）
              </button>
            )}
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
              const text = cardText(card, paragraphs, outlineNodes, target?.id)
              const enabled = card.enabled !== false
              const preview = oneLine(text)
              const includesTarget = target && card.paragraphIds?.includes(target.id)
              const status = builtPreview?.delivery.get(card.id)
              const isUser = card.source === 'user'
              const editing = editingId === card.id
              const indexInUser = userIndexOf(card)
              // 自动卡片的具体内容由文档和当前段落决定，点卡片不做任何操作：
              // 之前点一下就删掉并加入排除列表，用户很容易误触，又找不到恢复入口。
              const interactive = isUser && !editing
              return (
                <div
                  key={card.id}
                  className="card"
                  role={interactive ? 'button' : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  aria-pressed={interactive ? enabled : undefined}
                  aria-label={
                    interactive
                      ? `${card.label}，${enabled ? '已启用' : '已停用'}，点击切换`
                      : `${card.label}（${card.source === 'auto' ? '自动上下文' : '手动上下文'}）`
                  }
                  onClick={interactive ? () => toggleContextCard(card.id) : undefined}
                  onKeyDown={
                    interactive
                      ? (e) => {
                          // 内层还有 ✎ / ↑ / ↓ / ✕ 按钮：它们冒上来的按键不能被卡片当成「切换」，
                          // 否则键盘用户按 Enter 会先触发停用、又 preventDefault 掉按钮自己的 click
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggleContextCard(card.id)
                          }
                        }
                      : undefined
                  }
                >
                  {editing ? (
                    <div className="card-list">
                      <div className="row row--wrap">
                        <span className="chip chip--auto">编辑备注</span>
                      </div>
                      <CategorySelect label="编辑笔记分类" value={editCategory} onChange={setEditCategory} />
                      <textarea
                        className="textarea"
                        rows={3}
                        aria-label="备注内容"
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                      />
                      <input
                        className="input"
                        aria-label="备注标题"
                        value={editLabel}
                        placeholder="标题（可选）"
                        onChange={(e) => setEditLabel(e.target.value)}
                      />
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          onClick={() => saveEdit(card)}
                        >
                          保存
                        </button>
                        <button type="button" className="btn btn--sm" onClick={() => setEditingId(null)}>
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="card-list">
                      <div className="row row--wrap">
                        <span className={card.source === 'auto' ? 'chip chip--auto' : 'chip'}>{card.label}</span>
                        <span className="badge">{card.source === 'auto' ? '自动' : '手动'}</span>
                        <span className="badge">≈ {estimateTokens(text).toLocaleString()} tok</span>
                        <span className="badge">{Array.from(text.trim()).length} 字</span>
                        {card.kind === 'note' && <span className="badge">{NOTE_CATEGORIES[noteCategory(card.category)]}</span>}
                        {status && <span className="badge delivery" data-kind={status.kind}>{deliveryLabel(status)}</span>}
                        {!status && !enabled && <span className="badge">已停用</span>}
                        {enabled && includesTarget && preview && <span className="badge">已扣除目标段</span>}
                      </div>
                      <div className="row row--between">
                        <span className={enabled ? 'small muted' : 'small muted chip--off'}>
                          {preview || (includesTarget ? '目标段单独发送' : '（空内容）')}
                        </span>
                        <div className="card-tools">
                          {isUser && card.kind === 'note' && (
                            <button
                              type="button"
                              className="card-tool"
                              aria-label={`编辑「${card.label}」`}
                              title="编辑备注"
                              onClick={(e) => {
                                e.stopPropagation()
                                startEdit(card)
                              }}
                            >
                              ✎
                            </button>
                          )}
                          {isUser && (
                            <>
                              <button
                                type="button"
                                className="card-tool"
                                aria-label={`「${card.label}」上移`}
                                title="上移卡片"
                                disabled={indexInUser <= 0}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  moveContextCard(card.id, -1)
                                }}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="card-tool"
                                aria-label={`「${card.label}」下移`}
                                title="下移卡片"
                                disabled={indexInUser >= userCards.length - 1}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  moveContextCard(card.id, 1)
                                }}
                              >
                                ↓
                              </button>
                            </>
                          )}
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
                  )}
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
          <CategorySelect label="笔记分类" value={category} onChange={setCategory} />
          <textarea
            className="textarea"
            rows={3}
            value={note}
            placeholder="背景设定、人物关系、语气要求……普通对话可使用这些笔记"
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

        {/* ⑤ 添加：大纲（只存引用，改完大纲下一次请求立刻生效） */}
        <div className="field">
          <div className="field-label">用大纲约束这次生成</div>
          {hasOutlineCard ? (
            <p className="field-hint">
              已在上下文中。卡片只引用当前大纲：你在大纲面板里改完，下一次请求立刻生效。
            </p>
          ) : (
            <>
              <p className="field-hint">
                把大纲的标题层级作为「全文结构」注入，让 AI 把握整体走向、不越界写下一节。
              </p>
              <button
                type="button"
                className="btn btn--block"
                disabled={readOnly || outlineNodes.length === 0}
                title={outlineNodes.length === 0 ? '还没有大纲，先在 ⋯ 菜单里提取一份' : undefined}
                onClick={() => {
                  if (addOutlineToContext()) toast('已加入大纲，改完大纲下一次请求立刻生效', 'success')
                  else toast('还没有大纲，先在 ⋯ 菜单里提取一份', 'info')
                }}
              >
                {outlineNodes.length === 0 ? '还没有大纲' : '＋ 加入大纲'}
              </button>
              {outlineNodes.length === 0 && (
                <button type="button" className="btn btn--sm btn--block" onClick={() => openSheet('outline')}>
                  去提取大纲
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Sheet>
  )
}
