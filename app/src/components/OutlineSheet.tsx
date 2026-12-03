import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useApp } from '../store'
import {
  canChangeLevel,
  paragraphIndex,
  paragraphRangeOf,
  rangeLabel,
  canReorder,
  countWithDescendants,
  isOutlineStale,
  nodeSyncState,
  OUTLINE_INDENT_PX,
  OUTLINE_MAX_LEVEL,
} from '../lib/outline'
import type { OutlineNode } from '../types'
import { deviatingNodeIds } from '../lib/outline-check'
import type { OutlineCheckIssue, OutlineCheckResult } from '../types'
import { Sheet } from './Sheet'
import { useDragSort } from './useDragSort'

/**
 * 大纲面板（阶段二：展示 + 行内编辑 + 增删节点）。
 *
 * 设计取舍（详见 01-大纲功能需求.md）：
 * - 复用 Sheet，与上下文面板同构，手机端不再叠一层。
 * - 编辑一律**行内**进行，不弹二次对话框：改标题、改要点都是就地输入。
 * - 层级用左缩进 + mono 编号表达，视觉跟随 Editorial 规范（衬线标题 + 发丝线）。
 * - 草稿态（AI 刚提取、用户还没碰）不标正文，面板里明确提示「编辑任一节点即视为采纳」。
 * - 阶段三才做层级升降与拖拽排序，这里只把「增 / 删 / 改 + 采纳 + 恢复上一版」做扎实。
 */
/** 严重度 → 文案与样式：只在这里定义一次，扩展取值不会静默降级 */
function severityMeta(severity: OutlineCheckIssue['severity']): { label: string; tone: string } {
  // 修饰类要和节点徽标（outline-tag--deviate）区分开：两者视觉一样，但选择器不能撞
  return severity === 'major' ? { label: '明显跑偏', tone: 'outline-tag--major' } : { label: '略有出入', tone: '' }
}

/**
 * 结果块的总体文案。三种「没问题」要分开说：
 * 真的没发现问题 / 本轮问题都被忽略了 —— 后者说成「没有发现明显偏离」会自相矛盾。
 */
function checkSummaryText(check: OutlineCheckResult, visible: OutlineCheckIssue[]): string {
  if (check.summary) return check.summary
  if (visible.length > 0) return '发现下面这些地方可能偏离了大纲。'
  if (check.issues.length > 0) return '本轮发现的问题都已忽略。'
  return '没有发现明显偏离。'
}

export function OutlineSheet() {
  const sheet = useApp((s) => s.sheet)
  const doc = useApp((s) => s.doc)
  const outline = useApp((s) => s.outline)
  const loading = useApp((s) => s.outlineLoading)
  const readOnly = useApp((s) => s.readOnly)
  const closeSheet = useApp((s) => s.closeSheet)
  const extract = useApp((s) => s.extractDocOutline)
  const adopt = useApp((s) => s.adoptOutline)
  const addNode = useApp((s) => s.addOutlineNode)
  const removeNodeAction = useApp((s) => s.removeOutlineNode)
  const updateNodeAction = useApp((s) => s.updateOutlineNode)
  const restorePrevious = useApp((s) => s.restoreOutlinePrevious)
  const dragNode = useApp((s) => s.dragOutlineNode)
  const changeLevel = useApp((s) => s.changeOutlineLevel)
  const markSynced = useApp((s) => s.markOutlineNodeSynced)
  const clearOutline = useApp((s) => s.clearOutline)
  const check = useApp((s) => s.outlineCheck)
  const checkLoading = useApp((s) => s.outlineCheckLoading)
  const dismissed = useApp((s) => s.outlineCheckDismissed)
  const runCheck = useApp((s) => s.checkOutlineDeviation)
  const dismissIssue = useApp((s) => s.dismissOutlineIssue)
  const dismissAll = useApp((s) => s.dismissAllOutlineIssues)
  const applyIssueToNote = useApp((s) => s.applyOutlineIssueToNote)
  const isCheckStale = useApp((s) => s.isOutlineCheckStale)
  const locateNode = useApp((s) => s.locateOutlineNode)
  /** 已写进要点的结论 id：避免连点重复追加 */
  const [appliedIssues, setAppliedIssues] = useState<string[]>([])
  /** 这批「已写入」属于哪一轮结论 */
  const [appliedFor, setAppliedFor] = useState(check)
  // 结论换了（重新检查 / 切文档 / 清空）就在**渲染期**复位：
  // issue.id 每轮都从 i-0 重新编号，不复位会让新一轮的问题一渲染就显示「已写入」并禁用。
  // 用 useEffect 复位不行 —— 它在绘制之后才跑，会先闪一帧「已写入」再变回来。
  if (appliedFor !== check) {
    setAppliedFor(check)
    setAppliedIssues([])
  }

  /** 正在编辑的节点 id（行内输入） */
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  /** 展开要点编辑的节点 id */
  const [noteId, setNoteId] = useState<string | null>(null)
  const [draftNote, setDraftNote] = useState('')
  /** 刚新增的节点：渲染后自动聚焦 */
  const [justAdded, setJustAdded] = useState<string | null>(null)

  const editingRef = useRef<HTMLInputElement | null>(null)
  const noteRef = useRef<HTMLTextAreaElement | null>(null)

  const open = sheet === 'outline'
  const nodes = outline.nodes
  /** 本轮还没被忽略的问题 */
  const visibleIssues = useMemo(
    () => (check?.issues ?? []).filter((i) => !dismissed.includes(i.id)),
    [check, dismissed],
  )
  const deviateIds = useMemo(() => deviatingNodeIds(check?.issues ?? [], dismissed), [check, dismissed])
  // 面板关闭时 Sheet 不卸载子节点，而本组件订阅了整个 doc：正文每敲一个字都会重渲染。
  // 不过期判断会做一次全篇指纹扫描，所以用 open 短路 + 记忆化（与 outdated 同一处理）。
  const checkStale = useMemo(
    () => (open && check ? isCheckStale() : false),
    [open, check, doc, outline, isCheckStale],
  )
  // 同级内拖拽：只在面板打开、非只读、且整份大纲不止一个条目时启用
  const drag = useDragSort({
    enabled: open && !readOnly && nodes.length > 1,
    count: nodes.length,
    onDrop: (_from, to) => {
      const node = nodes[_from]
      if (node) dragNode(node.id, to)
    },
  })
  // 每行要问 2~3 次「能不能拖 / 能不能升降」，一次性算好再查表：
  // 否则每行都要 findIndex + 两段扫描，整份大纲是 O(n²)
  const rowLimits = useMemo(() => {
    const map = new Map<string, { drag: boolean; up: boolean; down: boolean }>()
    for (const node of nodes) {
      map.set(node.id, {
        drag: !readOnly && canReorder(nodes, node.id),
        // 交给 lib 判定：与 changeLevel 共用同一份规则，避免按钮可点却没反应
        up: !readOnly && canChangeLevel(nodes, node.id, -1),
        down: !readOnly && canChangeLevel(nodes, node.id, 1),
      })
    }
    return map
  }, [nodes, readOnly])
  const limitsOf = (id: string) => rowLimits.get(id) ?? { drag: false, up: false, down: false }
  // 节点 → 正文段落范围（「第 3–5 段」）。节点被删/段落被删都会变，跟着 doc 重算。
  // 与 rowLimits 同一处理：本组件订阅整个 doc，正文每敲一个字都会重渲染。
  // 段落索引只建一次再按节点查表，整块是 O(段数 + 节点数)；若每个节点各自重建索引，
  // 就会退化成 O(节点数 × 段数)。
  const rangeLabels = useMemo(() => {
    const map = new Map<string, string>()
    if (!doc) return map
    const index = paragraphIndex(doc.paragraphs)
    for (const node of nodes) {
      const range = paragraphRangeOf(node, doc.paragraphs, index)
      if (range) map.set(node.id, rangeLabel(range))
    }
    return map
  }, [nodes, doc])
  /** 拖拽手柄的提示：只读和「没有兄弟」是两回事，别都写成「无需排序」 */
  const dragHint = (node: OutlineNode): string => {
    if (readOnly) return '只读状态下不能调整顺序'
    if (!limitsOf(node.id).drag) return '同级没有其他条目，无需排序'
    return '按住拖动，调整同级顺序'
  }
  // 直接算而不是调 store 的 isOutlineOutdated()：后者是普通函数，组件不会因正文变化重渲染，
  // 过期提示会一直停在打开面板那一刻的状态
  const outdated = useMemo(
    // 面板关闭时 Sheet 不卸载子节点，但没必要在每次敲字时对全篇重算指纹
    () => (open && doc ? isOutlineStale(outline, doc.paragraphs) : false),
    [open, doc, outline],
  )

  // 关闭时清掉临时编辑态，下次打开是干净的面板
  useEffect(() => {
    if (open) return
    setEditingId(null)
    setNoteId(null)
    setJustAdded(null)
  }, [open])


  // 新增节点后自动进入编辑并聚焦：少一次点击
  useEffect(() => {
    if (!justAdded) return
    const node = nodes.find((n) => n.id === justAdded)
    if (!node) {
      setJustAdded(null)
      return
    }
    setEditingId(justAdded)
    setDraftTitle(node.title)
    setJustAdded(null)
  }, [justAdded, nodes])

  useEffect(() => {
    if (editingId && editingRef.current) {
      editingRef.current.focus()
      editingRef.current.select()
    }
  }, [editingId])

  useEffect(() => {
    if (noteId && noteRef.current) noteRef.current.focus()
  }, [noteId])

  function startEdit(node: OutlineNode) {
    if (readOnly) return
    setEditingId(node.id)
    setDraftTitle(node.title)
  }

  function commitTitle(node: OutlineNode) {
    const next = draftTitle.trim()
    setEditingId(null)
    // 空标题不接受（标题是大纲唯一的必需内容），store 里同样会拒绝
    if (!next || next === node.title) return
    updateNodeAction(node.id, { title: next })
  }

  function startNote(node: OutlineNode) {
    if (readOnly) return
    setNoteId(node.id)
    setDraftNote(node.note ?? '')
  }

  function commitNote(node: OutlineNode) {
    setNoteId(null)
    const next = draftNote.trim()
    if (next === (node.note ?? '')) return
    updateNodeAction(node.id, { note: next })
  }

  function handleRemove(node: OutlineNode) {
    const count = countWithDescendants(nodes, node.id)
    const tip = count > 1 ? `删除「${node.title}」连同 ${count - 1} 个子条目？\n正文不会被改动。` : `删除「${node.title}」？\n正文不会被改动。`
    if (!window.confirm(tip)) return
    removeNodeAction(node.id)
  }

  function handleClear() {
    if (!window.confirm('清空整份大纲？\n正文不会被改动，清空后可以用「恢复上一版」找回来。')) return
    clearOutline()
  }

  const canExtract = Boolean(doc) && !loading && !readOnly
  const emptyDoc = !doc || doc.paragraphs.every((p) => !p.text.trim())
  // 拆成变量而不是在 JSX 里挂两层三元：下面 title 与按钮文案都要用同一份判断
  const extractLabel = (() => {
    if (loading) return '提取中'
    return nodes.length ? '按正文重新提取' : '从当前正文提取大纲'
  })()
  const extractTitle = emptyDoc ? '正文还是空的，先写几段再提取' : readOnly ? '只读模式下不能提取' : undefined
  // 清空后 previous 还在：空态要指向「恢复上一版」。只读下那个按钮是禁用的，文案不能再叫用户去点
  const previousHint = readOnly
    ? '内容还在；退出只读后可以用「恢复上一版」找回来。'
    : '内容还在，点下面的「恢复上一版」就能找回来；也可以重新从正文提取。'

  return (
    <Sheet
      open={open}
      title="大纲"
      onClose={closeSheet}
      foot={
        <>
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => void extract()}
            disabled={!canExtract || emptyDoc}
            title={extractTitle}
          >
            {loading && <span className="spinner" />}
            {extractLabel}
          </button>
          <button type="button" className="btn btn--block" onClick={closeSheet}>
            完成
          </button>
        </>
      }
    >
      <div className="card-list">
        {/* 状态提示：草稿 / 过期 / 已采纳，三者互斥且只在有内容时显示 */}
        {nodes.length > 0 && !outline.adopted && (
          <div className="note-block">
            <p className="kicker">草稿</p>
            <p className="note-block-text">
              这是根据当前正文提取的大纲。编辑任一节点即视为采纳，采纳后才会用来自检正文。
            </p>
            <button type="button" className="btn btn--sm" onClick={adopt} disabled={readOnly}>
              采纳这份大纲
            </button>
          </div>
        )}

        {nodes.length > 0 && outline.adopted && outdated && (
          <div className="note-block">
            <p className="kicker">正文已修改</p>
            <p className="note-block-text">
              提取之后正文变过，这份大纲可能已经过期。可以重新提取，也可以继续按它自检。
            </p>
          </div>
        )}

        {/* 语义偏离检查：显式触发，不自动。结果是一段可读说明，不自动标红 */}
        {nodes.length > 0 && outline.adopted && (
          <div className="note-block">
            <p className="kicker">合理性检查</p>
            {checkLoading ? (
              <p className="note-block-text">
                <span className="spinner" /> 正在对照大纲读一遍正文…
              </p>
            ) : !check ? (
              <>
                <p className="note-block-text">
                  对照大纲通读一遍正文，指出哪些地方写得偏离了对应条目。
                  这是结构标注之外的另一条线：会发起一次请求，结果只在本机内存里。
                </p>
                <button type="button" className="btn btn--sm" onClick={() => void runCheck()} disabled={readOnly}>
                  检查是否跑偏
                </button>
              </>
            ) : (
              <>
                <p className="note-block-text">{checkSummaryText(check, visibleIssues)}</p>
                {check.covered && check.covered.used < check.covered.total && (
                  <p className="field-hint">
                    正文较长，只检查了前 {check.covered.used}/{check.covered.total} 段
                  </p>
                )}
                {visibleIssues.length > 0 && (
                  <ul className="check-list">
                    {visibleIssues.map((issue) => {
                      const meta = severityMeta(issue.severity)
                      return (
                      <li key={issue.id} className="check-issue">
                        <div className="check-issue-head">
                          <span className="check-issue-node">{issue.nodeTitle || '整体'}</span>
                          <span className={`outline-tag ${meta.tone}`.trim()}>{meta.label}</span>
                        </div>
                        <p className="check-issue-text">{issue.detail}</p>
                        <div className="row">
                          {issue.nodeId && (
                            <button
                              type="button"
                              className="btn btn--sm"
                              onClick={() => {
                                // 只有真的写进去了才置「已写入」：失败分支（只读 / 节点已删 /
                                // 整体问题）store 会 toast 并返回 false，按钮要留给用户重试
                                if (!applyIssueToNote(issue.id)) return
                                setAppliedIssues((prev) => (prev.includes(issue.id) ? prev : [...prev, issue.id]))
                              }}
                              disabled={readOnly || appliedIssues.includes(issue.id)}
                              title="把这条建议追加到该条目的要点里"
                            >
                              {appliedIssues.includes(issue.id) ? '已写入' : '写进要点'}
                            </button>
                          )}
                          <button type="button" className="btn btn--sm" onClick={() => dismissIssue(issue.id)}>
                            忽略
                          </button>
                        </div>
                      </li>
                      )
                    })}
                  </ul>
                )}
                {checkStale && (
                  <p className="field-hint">大纲或正文在检查后改过，这条结论可能已经过期。</p>
                )}
                <div className="row">
                  <button type="button" className="btn btn--sm" onClick={() => void runCheck()} disabled={readOnly}>
                    {visibleIssues.length > 0 || checkStale ? '重新检查' : '再检查一次'}
                  </button>
                  {visibleIssues.length > 1 && (
                    <button type="button" className="btn btn--sm" onClick={dismissAll}>
                      全部忽略
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {nodes.length === 0 ? (
          <div className="empty">
            {/* 清空后 previous 还在：这时空态必须指向「恢复上一版」，否则用户以为内容没了 */}
            <div className="empty-title">{outline.previous ? '大纲已清空' : '还没有大纲'}</div>
            <div className="empty-hint">
              {outline.previous ? (
                previousHint
              ) : (
                <>
                  点下面的按钮，从当前正文提取一份结构化大纲。
                  <br />
                  提取结果先是草稿，你可以改名、补要点、删改条目，采纳后再用来自检正文。
                </>
              )}
            </div>
          </div>
        ) : (
          <ul className="outline-list">
            {nodes.map((node, index) => {
              const state = nodeSyncState(node, outline)
              return (
                <li
                  key={node.id}
                  className={`outline-row${drag.isDragging(index) ? ' outline-row--dragging' : ''}${
                    drag.placeholderAt(index) ? ` outline-row--drop-${drag.placeholderAt(index)}` : ''
                  }`}
                  style={{ '--outline-indent': `${(node.level - 1) * OUTLINE_INDENT_PX}px` } as CSSProperties}
                  data-level={node.level}
                  data-drag-row={index}
                >
                  {/* 编号同时充当拖拽手柄：数字本身就是每行的锚点，再单开一列太挤 */}
                  <button
                    type="button"
                    className={`outline-no${limitsOf(node.id).drag ? ' outline-no--drag' : ''}`}
                    aria-label={`拖动「${node.title}」调整同级顺序`}
                    title={dragHint(node)}
                    disabled={!limitsOf(node.id).drag}
                    onPointerDown={(e) => drag.onHandlePointerDown(index, e)}
                    onPointerMove={drag.onHandlePointerMove}
                    onPointerUp={drag.onHandlePointerUp}
                    onPointerCancel={drag.onHandlePointerCancel}
                  >
                    {index + 1}
                  </button>
                  <div className="outline-main">
                    {editingId === node.id ? (
                      <input
                        ref={editingRef}
                        className="input outline-title-input"
                        aria-label={`编辑「${node.title}」的标题`}
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        onBlur={() => commitTitle(node)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            commitTitle(node)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            // Sheet 在 window 上监听 Escape 关面板；不阻断传播的话
                            // 用户想「取消这次改名」会连整个面板一起关掉
                            e.stopPropagation()
                            setEditingId(null)
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="outline-title"
                        aria-label={`编辑「${node.title}」`}
                        onClick={() => startEdit(node)}
                        disabled={readOnly}
                      >
                        {node.title}
                      </button>
                    )}

                    {noteId === node.id ? (
                      <div className="outline-note-edit">
                        <textarea
                          ref={noteRef}
                          className="textarea"
                          rows={2}
                          aria-label={`编辑「${node.title}」的要点`}
                          value={draftNote}
                          placeholder="这一节要写什么 / 有什么要求（可选）"
                          onChange={(e) => setDraftNote(e.target.value)}
                          onBlur={() => commitNote(node)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              e.stopPropagation()
                              setNoteId(null)
                            }
                          }}
                        />
                      </div>
                    ) : (
                      node.note && <p className="outline-note">{node.note}</p>
                    )}

                    <div className="outline-meta">
                      {state === 'unwritten' && <span className="outline-tag">尚无正文</span>}
                      {state === 'stale' && (
                        <>
                          <span className="outline-tag outline-tag--stale">待同步</span>
                          {/* 收敛路径：改完正文后确认，或有意保留现状——两者对数据的影响一样 */}
                          <button
                            type="button"
                            className="btn btn--sm outline-sync"
                            onClick={() => markSynced(node.id)}
                            disabled={readOnly}
                            title="正文已经跟上这条大纲（或有意保持现状），不再提示"
                          >
                            已同步
                          </button>
                        </>
                      )}
                      {deviateIds.has(node.id) && <span className="outline-tag outline-tag--deviate">跑偏</span>}
                      {/* 段落范围做成一枚按钮：这是用户唯一能看见「这条大纲对应正文哪里」的地方 */}
                      {rangeLabels.has(node.id) ? (
                        <button
                          type="button"
                          className="outline-range"
                          aria-label={`跳到「${node.title}」覆盖的${rangeLabels.get(node.id)}`}
                          title="跳到这几段并高亮"
                          onClick={() => locateNode(node.id)}
                        >
                          {rangeLabels.get(node.id)}
                        </button>
                      ) : (
                        <span className="outline-count">0 段</span>
                      )}
                    </div>
                  </div>

                  <div className="outline-tools">
                    <button
                      type="button"
                      className="card-tool outline-level"
                      aria-label={`把「${node.title}」升一级`}
                      title="升一级"
                      onClick={() => changeLevel(node.id, -1)}
                      disabled={!limitsOf(node.id).up}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="card-tool outline-level"
                      aria-label={`把「${node.title}」降一级`}
                      title="降一级"
                      onClick={() => changeLevel(node.id, 1)}
                      disabled={!limitsOf(node.id).down}
                    >
                      →
                    </button>
                    <button
                      type="button"
                      className="card-tool"
                      aria-label={`给「${node.title}」加要点`}
                      title="要点"
                      onClick={() => startNote(node)}
                      disabled={readOnly || noteId === node.id}
                    >
                      ✎
                    </button>
                    <button
                      type="button"
                      className="card-tool"
                      aria-label={`在「${node.title}」后加一条`}
                      title="在它后面加一条"
                      onClick={() => {
                        const id = addNode(index)
                        if (id) setJustAdded(id)
                      }}
                      disabled={readOnly}
                    >
                      ＋
                    </button>
                    <button
                      type="button"
                      className="chip-x"
                      aria-label={`删除「${node.title}」`}
                      onClick={() => handleRemove(node)}
                      disabled={readOnly}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {/* 清空后 nodes 为空，但 previous 还在：这一行必须继续渲染，
            否则「清空后可用『恢复上一版』找回」的承诺就落空了 */}
        {(nodes.length > 0 || outline.previous || !readOnly) && (
          <div className="row row--between">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                const id = addNode()
                if (id) setJustAdded(id)
              }}
              disabled={readOnly}
            >
              ＋ 添加条目
            </button>
            <button
              type="button"
              className="btn btn--sm"
              onClick={restorePrevious}
              disabled={readOnly || !outline.previous}
              title={outline.previous ? '恢复重新提取 / 清空之前的那一版' : '没有可恢复的上一版'}
            >
              恢复上一版
            </button>
            <button
              type="button"
              className="btn btn--sm"
              onClick={handleClear}
              disabled={readOnly || nodes.length === 0}
            >
              清空
            </button>
          </div>
        )}

        {nodes.length > 0 && (
          <div className="card card--muted">
            <div className="card-list">
              <div className="field-hint">
                层级上限 {OUTLINE_MAX_LEVEL} 级（章 / 节 / 条）；删除条目不会改动正文。
                点标题可以就地改名，点 ✎ 补一句要点。
              </div>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  )
}
