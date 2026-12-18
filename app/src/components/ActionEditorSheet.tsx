import { useEffect, useState } from 'react'
import { useApp } from '../store'
import { FOLLOW_MAX_CHARS, FOLLOW_MAX_PARAS } from '../lib/context'
import { HINT_MAX, INSTRUCTION_MAX, LABEL_MAX, NOVEL_PRESETS, SYSTEM_EXTRA_MAX, isDefaultActionOrder } from '../lib/actions'
import type { ActionMeta } from '../types'
import { Sheet } from './Sheet'
import { useDragSort } from './useDragSort'

function preview(text: string, max = 70): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (!t) return ''
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/**
 * 动作与提示词管理。
 *
 * 两种视图：列表（增删入口）和编辑表单。都放在同一个 sheet 里，避免手机上再叠一层。
 * 所有改动走 store.saveAction → updateSettings → IndexedDB，即时生效。
 */
export function ActionEditorSheet() {
  const sheet = useApp((s) => s.sheet)
  const actions = useApp((s) => s.settings.actions)
  const saveAction = useApp((s) => s.saveAction)
  const deleteAction = useApp((s) => s.deleteAction)
  const resetActions = useApp((s) => s.resetActions)
  const moveAction = useApp((s) => s.moveAction)
  const moveActionBy = useApp((s) => s.moveActionBy)
  const resetActionOrder = useApp((s) => s.resetActionOrder)
  const newAction = useApp((s) => s.newAction)
  const openSheet = useApp((s) => s.openSheet)
  const closeSheet = useApp((s) => s.closeSheet)
  const toast = useApp((s) => s.toast)

  const [draft, setDraft] = useState<ActionMeta | null>(null)
  // 排序模式：默认关闭。开启后列表项变成可拖动、编辑/删除入口暂时收起，
  // 避免「想拖却点进了编辑」「拖动中误删」这两类误操作。
  const [sorting, setSorting] = useState(false)
  const isEditing = draft !== null
  const isNew = draft ? !actions.some((a) => a.id === draft.id) : false

  const drag = useDragSort({
    enabled: sorting && !isEditing,
    count: actions.length,
    onDrop: (from, to) => {
      const moved = actions[from]
      if (!moved) return
      moveAction(moved.id, to)
    },
  })

  // 面板收起时丢掉草稿，下次打开是干净的列表
  useEffect(() => {
    if (sheet !== 'actions') {
      setDraft(null)
      setSorting(false)
    }
  }, [sheet])

  function save() {
    if (!draft) return
    const label = draft.label.trim()
    const instruction = draft.instruction.trim()
    if (!label) {
      toast('给按钮起个名字', 'error')
      return
    }
    if (!instruction) {
      toast('提示词不能为空', 'error')
      return
    }
    // useFim 与 defaultMode 的一致性由 saveAction → normalizeActions 统一保证
    saveAction({ ...draft, label, instruction })
    setDraft(null)
    toast(isNew ? '已新增动作' : '已保存动作', 'success')
  }

  function remove(action: ActionMeta) {
    if (!window.confirm(`删除动作《${action.label}》？`)) return
    deleteAction(action.id)
    // 删的就是当前草稿：必须退出编辑态，否则标题会变成「新增动作」，
    // 再点保存会把刚删掉的动作按同一个 id 写回去
    if (draft?.id === action.id) setDraft(null)
  }

  function restore() {
    if (!window.confirm('恢复成内置的五个动作？你改过的提示词会被覆盖，自己新增的动作会被删掉。')) return
    resetActions()
  }

  let sheetTitle = '动作与提示词'
  if (draft) sheetTitle = isNew ? '新增动作' : '编辑动作'

  // 「恢复默认排序」的禁用态与 tooltip：只算一次，别在 JSX 里嵌套三元
  const orderIsDefault = isDefaultActionOrder(actions)
  let resetOrderTitle: string | undefined
  if (sorting) resetOrderTitle = '先完成排序'
  else if (orderIsDefault) resetOrderTitle = '已经是默认排序'

  return (
    <Sheet
      open={sheet === 'actions'}
      title={sheetTitle}
      onClose={closeSheet}
      foot={
        isEditing ? (
          <>
            <button type="button" className="btn btn--primary btn--block" onClick={save}>
              保存
            </button>
            <button type="button" className="btn btn--block" onClick={() => setDraft(null)}>
              取消
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--primary btn--block" onClick={() => setDraft(newAction())}>
              ＋ 新增动作
            </button>
            <button type="button" className="btn btn--block" onClick={() => openSheet('settings')}>
              返回设置
            </button>
          </>
        )
      }
    >
      {isEditing && draft ? (
        <div className="card-list">
          <div className="field">
            <label className="field-label" htmlFor="act-label">
              按钮文字
            </label>
            <input
              id="act-label"
              className="input"
              maxLength={LABEL_MAX}
              value={draft.label}
              placeholder="例如：改口径"
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            />
            <div className="field-hint">显示在 dock 和动作面板上，建议 2–4 个字。</div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="act-hint">
              按钮说明（可选）
            </label>
            <input
              id="act-hint"
              className="input"
              maxLength={HINT_MAX}
              value={draft.hint}
              placeholder="例如：把这一段改成对外发布的正式口径"
              onChange={(e) => setDraft({ ...draft, hint: e.target.value })}
            />
            <div className="field-hint">显示在按钮下面一行，方便自己记住这个动作是干什么的。</div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="act-instr">
              发给 AI 的提示词
            </label>
            <textarea
              id="act-instr"
              className="textarea"
              rows={7}
              maxLength={INSTRUCTION_MAX}
              spellCheck={false}
              value={draft.instruction}
              placeholder="例如：改写【目标段落】：改成对外发布的正式口径，保持事实不变，去掉口语和夸张表达。"
              onChange={(e) => setDraft({ ...draft, instruction: e.target.value })}
            />
            <div className="field-hint">
              这段文字会作为【任务】发给模型，可以自己写任何规则。用「【目标段落】」指代当前这一段（它后面会
              自动接上正文）。必填。
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="act-sysextra">
              附加系统规则（可选）
            </label>
            <textarea
              id="act-sysextra"
              className="textarea"
              rows={3}
              maxLength={SYSTEM_EXTRA_MAX}
              spellCheck={false}
              value={draft.systemExtra ?? ''}
              placeholder="例如：续写规则：直接接在已有文字后面往下写，不要重复已有内容。"
              onChange={(e) => setDraft({ ...draft, systemExtra: e.target.value })}
            />
            <div className="field-hint">会追加到系统提示词末尾，用来约束这一类动作的写法。</div>
          </div>

          <div className="field">
            <div className="field-label">结果默认放到哪</div>
            <div className="row row--wrap">
              <button
                type="button"
                className={draft.defaultMode === 'replace' ? 'chip chip--on' : 'chip'}
                aria-pressed={draft.defaultMode === 'replace'}
                onClick={() => setDraft({ ...draft, defaultMode: 'replace' })}
              >
                替换本段
              </button>
              <button
                type="button"
                className={draft.defaultMode === 'append' ? 'chip chip--on' : 'chip'}
                aria-pressed={draft.defaultMode === 'append'}
                onClick={() => setDraft({ ...draft, defaultMode: 'append' })}
              >
                插入新段
              </button>
            </div>
          </div>

          <div className="field">
            <div className="field-label">额外选项</div>
            <div className="row row--wrap">
              <button
                type="button"
                className={draft.allowEmptyTarget ? 'chip chip--on' : 'chip'}
                aria-pressed={draft.allowEmptyTarget === true}
                onClick={() => setDraft({ ...draft, allowEmptyTarget: !draft.allowEmptyTarget })}
              >
                允许空段落
              </button>
              <button
                type="button"
                className={draft.useFollowing ? 'chip chip--on' : 'chip'}
                aria-pressed={draft.useFollowing === true}
                onClick={() => setDraft({ ...draft, useFollowing: !draft.useFollowing })}
              >
                衔接紧邻后文
              </button>
              <button
                type="button"
                className={draft.useFim && draft.defaultMode === 'append' ? 'chip chip--on' : 'chip'}
                aria-pressed={draft.useFim === true && draft.defaultMode === 'append'}
                // 「替换本段」的动作没有中间可填，FIM 永远走不了；禁用比让开关空亮着诚实
                disabled={draft.defaultMode !== 'append'}
                onClick={() => setDraft({ ...draft, useFim: !draft.useFim })}
              >
                支持 FIM 补全
              </button>
            </div>
            <div className="field-hint">
              普通对话会把已选的连续后文放在目标段之后。开启「衔接紧邻后文」会提醒模型注意衔接，
              固定段数模式下，后文最多取 {FOLLOW_MAX_PARAS} 段、{FOLLOW_MAX_CHARS} 个字符。智能模式按所选连续后文衔接。
              FIM 仅适用于「插入新段」，只发送连续前文和目标段，开启衔接时才发送紧邻后文。
              FIM 不发送动作提示词、备注和大纲。
            </div>
          </div>

          {!isNew && (
            <button type="button" className="btn btn--block" onClick={() => remove(draft)}>
              删除这个动作
            </button>
          )}
        </div>
      ) : (
        <div className="card-list">
          <div className="card card--muted">
            <div className="card-list">
              <div className="small">这些就是正文下方那排按钮。点开可以改名字和提示词。</div>
              <div className="field-hint">
                提示词决定这个按钮具体做什么 —— 改得好不好，全看这段文字。改完立即生效，存在本机浏览器里。
              </div>
            </div>
          </div>

          <div className="row row--between sort-bar">
            <span className="field-hint">
              {sorting ? '拖动 ⠿ 手柄调整顺序，松手后立即保存' : '顺序就是 dock 和动作面板里的顺序'}
            </span>
            <button
              type="button"
              className={sorting ? 'btn btn--sm btn--primary' : 'btn btn--sm'}
              aria-pressed={sorting}
              onClick={() => setSorting((v) => !v)}
              // 只有一个动作时没有可排的东西；但已经进了排序模式就必须能退出来，
              // 否则动作数量因外部变化降到 1 时用户会卡在排序模式里
              disabled={!sorting && actions.length < 2}
              title={!sorting && actions.length < 2 ? '只有一个动作，不需要排序' : undefined}
            >
              {sorting ? '完成排序' : '排序'}
            </button>
          </div>

          {!sorting && (
            <details className="prompt-details">
              <summary className="field-label">小说改写预设</summary>
              <div className="preset-grid">
                {NOVEL_PRESETS.map((preset) => {
                  const added = actions.some((a) => a.id === preset.id || a.label.trim() === preset.label)
                  return (
                    <div key={preset.id}>
                      <button type="button" className="btn btn--sm btn--block" disabled={added}
                        aria-describedby={`hint-${preset.id}`} onClick={() => setDraft({ ...preset })}>
                        {preset.label}{added && ' · 已添加'}
                      </button>
                      <div className="field-hint" id={`hint-${preset.id}`}>{preset.hint}</div>
                    </div>
                  )
                })}
              </div>
            </details>
          )}
          <ul className="action-sort-list">
            {actions.map((action, index) => {
              const placeholder = drag.placeholderAt(index)
              const dragging = drag.isDragging(index)
              return (
                <li
                  key={action.id}
                  data-drag-row={index}
                  className={[
                    'action-row',
                    dragging ? 'action-row--dragging' : '',
                    placeholder ? `action-row--placeholder-${placeholder}` : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {sorting && (
                    <span
                      className="action-drag-handle"
                      role="button"
                      tabIndex={0}
                      aria-label={`拖动《${action.label}》调整顺序（键盘可用上下键，Home/End 到两端）`}
                      aria-keyshortcuts="ArrowUp ArrowDown Home End"
                      title="拖动排序，或用上下键移动"
                      onPointerDown={(e) => drag.onHandlePointerDown(index, e)}
                      onPointerMove={drag.onHandlePointerMove}
                      onPointerUp={drag.onHandlePointerUp}
                      onPointerCancel={drag.onHandlePointerCancel}
                      onKeyDown={(e) => {
                        // 键盘等价路径：↑/↓ 移动一格，Home/End 移到两端
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          moveActionBy(action.id, -1)
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          moveActionBy(action.id, 1)
                        } else if (e.key === 'Home') {
                          e.preventDefault()
                          moveAction(action.id, 0)
                        } else if (e.key === 'End') {
                          e.preventDefault()
                          moveAction(action.id, actions.length - 1)
                        }
                      }}
                    >
                      ⠿
                    </span>
                  )}
                  <div className="list-item-main">
                    <div className="list-item-title">{action.label}</div>
                    <div className="small muted">{action.hint || '（没有说明）'}</div>
                    {!sorting && <div className="small muted">{preview(action.instruction) || '（提示词为空）'}</div>}
                  </div>
                  {!sorting && (
                    <>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`编辑动作《${action.label}》`}
                        onClick={() => setDraft({ ...action })}
                      >
                        ✏️
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`删除动作《${action.label}》`}
                        onClick={() => remove(action)}
                      >
                        🗑️
                      </button>
                    </>
                  )}
                </li>
              )
            })}
          </ul>

          <div className="row row--between">
            <span className="field-hint">
              {sorting ? '排序模式下暂不提供删除，先点「完成排序」' : '至少保留一个动作'}
            </span>
            <button
              type="button"
              className="btn btn--sm"
              onClick={restore}
              disabled={sorting}
              title={sorting ? '先完成排序' : undefined}
            >
              恢复默认
            </button>
          </div>

          <div className="row row--between">
            <span className="field-hint">只调整顺序：内置动作回到内置顺序，自定义动作接在后面</span>
            <button
              type="button"
              className="btn btn--sm"
              onClick={resetActionOrder}
              disabled={sorting || orderIsDefault}
              title={resetOrderTitle}
            >
              恢复默认排序
            </button>
          </div>

          <div className="card card--muted">
            <div className="card-list">
              <div className="field-hint">
                dock 上最多显示前 3 个动作，其余的在「⋯」里 —— 排序会直接改变 dock 上的按钮。
              </div>
            </div>
          </div>
        </div>
      )}
    </Sheet>
  )
}
