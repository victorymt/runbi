import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useApp } from '../store'
import { outlineRequestEstimate } from '../lib/outline-extract'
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
  outlineCoverage,
  outlineChanges,
  outlineNumbers,
  outlineChapterScope,
  nodeForParagraph,
  siblingAnchors,
  subtreeRange,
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
  const progress = useApp((s) => s.outlineProgress)
  const preview = useApp((s) => s.outlinePreview)
  const applyPreview = useApp((s) => s.applyOutlinePreview)
  const discardPreview = useApp((s) => s.discardOutlinePreview)
  const cancelExtraction = useApp((s) => s.cancelOutlineExtraction)
  const activeParagraphId = useApp((s) => s.activeParagraphId)
  const readOnly = useApp((s) => s.readOnly)
  const closeSheet = useApp((s) => s.closeSheet)
  const extract = useApp((s) => s.extractDocOutline)
  const aiSettings = useApp((s) => s.settings)
  const adopt = useApp((s) => s.adoptOutline)
  const addNode = useApp((s) => s.addOutlineNode)
  const removeNodeAction = useApp((s) => s.removeOutlineNode)
  const updateNodeAction = useApp((s) => s.updateOutlineNode)
  const restorePrevious = useApp((s) => s.restoreOutlinePrevious)
  const dragNode = useApp((s) => s.dragOutlineNode)
  const moveNode = useApp((s) => s.moveOutlineNode)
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
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [compact, setCompact] = useState(true)

  const editingRef = useRef<HTMLInputElement | null>(null)
  const noteRef = useRef<HTMLTextAreaElement | null>(null)

  const open = sheet === 'outline'
  const nodes = outline.nodes
  const numbers = useMemo(() => outlineNumbers(nodes), [nodes])
  const current = open ? nodeForParagraph(nodes, activeParagraphId) : null
  const chapter = useMemo(
    () => open && doc ? outlineChapterScope(nodes, doc.paragraphs, activeParagraphId) : null,
    [open, doc, nodes, activeParagraphId],
  )
  const documentRequests = useMemo(() => {
    if (!open || !doc || readOnly || preview) return null
    return outlineRequestEstimate(doc.paragraphs, aiSettings)
  }, [open, doc, readOnly, preview, aiSettings])
  const chapterRequests = useMemo(() => {
    if (!chapter || readOnly || preview) return null
    return outlineRequestEstimate(chapter.paragraphs, aiSettings, nodes.length - (chapter.end - chapter.start))
  }, [chapter, readOnly, preview, aiSettings, nodes.length])
  const documentCount = documentRequests?.count ?? 0
  const chapterCount = chapterRequests?.count ?? 0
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
    if (!open || !doc) return map
    const index = paragraphIndex(doc.paragraphs)
    for (const node of nodes) {
      const range = paragraphRangeOf(node, doc.paragraphs, index)
      if (range) map.set(node.id, rangeLabel(range))
    }
    return map
  }, [open, nodes, doc])
  const coverage = useMemo(
    () => open && doc ? outlineCoverage(preview?.next.nodes ?? nodes, doc.paragraphs) : null,
    [open, doc, nodes, preview],
  )
  const changes = useMemo(() => preview ? outlineChanges(nodes, preview.next.nodes) : null, [nodes, preview])
  const clippedCount = (preview?.next ?? outline).clippedParagraphIds?.length ?? 0
  const hiddenIds = useMemo(() => {
    const hidden = new Set<string>()
    let collapsedLevel: number | null = null
    for (const node of nodes) {
      if (collapsedLevel !== null) {
        if (node.level > collapsedLevel) {
          hidden.add(node.id)
          continue
        }
        collapsedLevel = null
      }
      if (collapsed.has(node.id)) collapsedLevel = node.level
    }
    return hidden
  }, [collapsed, nodes])
  // 同级内拖拽：只在面板打开、非只读、且整份大纲不止一个条目时启用
  const drag = useDragSort({
    enabled: open && !readOnly && nodes.length > 1,
    count: nodes.length,
    onDrop: (from, to) => {
      const node = nodes[from]
      if (!node) return
      // 手势层已扣掉被拖走的一行。还原到原数组后，折叠行下方的落点要跳过整棵隐藏子树。
      let slot = to > from ? to + 1 : to
      while (slot < nodes.length && hiddenIds.has(nodes[slot].id)) slot++
      dragNode(node.id, slot > from ? slot - 1 : slot)
    },
  })
  const parents = nodes.filter((node, i) => nodes[i + 1]?.level > node.level)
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
    setCollapsed(new Set())
  }, [open, doc?.id])

  // 新增节点后自动进入编辑并聚焦：少一次点击
  useEffect(() => {
    if (!justAdded) return
    const node = nodes.find((n) => n.id === justAdded)
    if (!node) {
      setJustAdded(null)
      return
    }
    setCollapsed(new Set())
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

  function moveByKey(index: number, direction: -1 | 1) {
    const node = nodes[index]
    const anchors = siblingAnchors(nodes, node.id)
    const position = anchors.indexOf(index)
    const target = direction < 0 ? anchors[position - 1] : anchors[position + 2]
    if (position < 0 || target === undefined) return
    const length = subtreeRange(nodes, index).end - index
    moveNode(node.id, target > index ? target - length : target)
  }

  const canExtract = Boolean(doc) && !loading && !readOnly && !checkLoading
  const emptyDoc = !doc || doc.paragraphs.every((p) => !(p.text ?? '').trim())
  // 拆成变量而不是在 JSX 里挂两层三元：下面 title 与按钮文案都要用同一份判断
  const extractLabel = (() => {
    if (loading) return progress ? `提取中 ${progress.batch}/${progress.total}` : '提取中'
    return nodes.length ? '按正文重新提取' : '从当前正文提取大纲'
  })()
  const extractTitle = (() => {
    if (emptyDoc) return '正文还是空的，先写几段再提取'
    if (readOnly) return '只读模式下不能提取'
    return '长文会分批提取，每批发送一次 AI 请求'
  })()
  // 清空后 previous 还在：空态要指向「恢复上一版」。只读下那个按钮是禁用的，文案不能再叫用户去点
  const previousHint = readOnly
    ? '内容还在；退出只读后可以用「恢复上一版」找回来。'
    : '内容还在，点下面的「恢复上一版」就能找回来；也可以重新从正文提取。'

  const coverageSummary = nodes.length > 0 && coverage && (
    <div className="outline-coverage">
      <p className="kicker">正文覆盖 {coverage.mapped}/{coverage.total} 段 · 仅统计非空段</p>
      {coverage.missing.length > 0 && <p>未映射 {coverage.missing.length} 段，包括第 {coverage.missing.slice(0, 12).join('、')} 段。</p>}
      {coverage.overlaps > 0 && <p>同层条目重复覆盖 {coverage.overlaps} 段。</p>}
      {coverage.missingParents > 0 && <p>有 {coverage.missingParents} 个子条目的段落超出上级范围。</p>}
      {coverage.empty.length > 0 && <p>有 {coverage.empty.length} 个条目没有可定位的正文。</p>}
      {coverage.outOfOrder > 0 && <p>有 {coverage.outOfOrder} 个条目的顺序与正文不符。</p>}
      {coverage.gaps > 0 && <p>有 {coverage.gaps} 个条目覆盖的正文不连续。</p>}
      {clippedCount > 0 && <p>有 {clippedCount} 段超长正文只发送了开头。</p>}
    </div>
  )

  if (preview && changes) {
    const next = preview.next.nodes
    const labels = outlineNumbers(next)
    const positions = paragraphIndex(preview.paragraphs)
    return (
      <Sheet key="preview" open={open} title="重新提取预览" onClose={discardPreview} foot={
        <>
          <button type="button" className="btn btn--primary outline-extract" onClick={applyPreview} disabled={readOnly}>应用提取结果</button>
          <button type="button" className="btn" onClick={discardPreview}>放弃预览</button>
        </>
      }>
        <div className="card-list">
          <p className="note-block-text">
            {preview.chapterTitle ? `仅替换「${preview.chapterTitle}」` : '替换整份大纲并保存为草稿'}，正文保持不变。
            新增 {changes.added.length} 条，删除 {changes.removed.length} 条，修改 {changes.changed.length} 条。
          </p>
          {coverageSummary}
          {changes.removed.length > 0 && <p className="note-block-text">将删除「{changes.removed.map((node) => node.title).join('」、「')}」</p>}
          <ol className="outline-preview-list">
            {next.map((node, i) => {
              const range = paragraphRangeOf(node, preview.paragraphs, positions)
              const diff = changes.changed.find((item) => item.node === node)
              return (
                <li key={node.id}>
                  <strong>{labels[i]} {node.title}</strong> · {range ? rangeLabel(range) : '无正文'}
                  {changes.added.includes(node) && <span className="outline-tag">新增</span>}
                  {diff && <p className="outline-note">{diff.changes.join('、')}</p>}
                  {node.note && <p className="outline-note">{node.note}</p>}
                </li>
              )
            })}
          </ol>
        </div>
      </Sheet>
    )
  }

  return (
    <Sheet
      open={open}
      title="大纲"
      onClose={closeSheet}
      foot={
        <>
          <button
            type="button"
            className="btn btn--primary outline-extract"
            onClick={() => void extract()}
            disabled={!canExtract || emptyDoc}
            title={extractTitle}
          >
            {loading && <span className="spinner" />}
            {extractLabel}
          </button>

          <button type="button" className="btn" onClick={loading ? cancelExtraction : closeSheet}>
            {loading ? '取消提取' : '完成'}
          </button>
        </>
      }
    >
      <div className="card-list" inert={loading}>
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
        {coverageSummary}

        {/* 语义偏离检查：显式触发，不自动。结果是一段可读说明，不自动标红 */}
        {nodes.length > 0 && outline.adopted && (
          <div className={check || checkLoading ? 'note-block' : 'row row--wrap'}>
            {checkLoading ? (
              <p className="note-block-text">
                <span className="spinner" /> 正在对照大纲读一遍正文…
              </p>
            ) : !check ? (
              <>
                <button type="button" className="btn btn--sm" onClick={() => void runCheck()} disabled={readOnly || loading}>
                  检查是否跑偏
                </button>
                <span className="field-hint">AI 检查 · 1 次请求</span>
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

        {nodes.length > 0 && (
          <div className="row row--wrap outline-browse-actions">
            {chapter && !readOnly && (
              <button type="button" className="btn btn--sm" disabled={!canExtract} onClick={() => void extract('chapter')}>
                仅重提当前章
              </button>
            )}
            {parents.length > 0 && (
              <button type="button" className="btn btn--sm" onClick={() => setCollapsed(
                hiddenIds.size ? new Set() : new Set(parents.map((node) => node.id)),
              )}>{hiddenIds.size ? '展开全部' : '收起全部'}</button>
            )}
            <button type="button" className="btn btn--sm" aria-pressed={compact} onClick={() => setCompact(!compact)}>紧凑显示</button>
            {current && (
              <button type="button" className="btn btn--sm" onClick={() => {
                setCollapsed(new Set())
                requestAnimationFrame(() => document.getElementById(`outline-row-${current.id}`)?.scrollIntoView?.({ block: 'nearest' }))
              }}>当前条目</button>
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
          <ul className={`outline-list${compact ? ' outline-list--compact' : ''}`}>
            {nodes.map((node, index) => {
              if (hiddenIds.has(node.id)) return null
              const state = rangeLabels.has(node.id) ? nodeSyncState(node, outline) : 'unwritten'
              return (
                <li
                  key={node.id}
                  id={`outline-row-${node.id}`}
                  aria-current={node.id === current?.id ? 'location' : undefined}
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
                    aria-keyshortcuts="ArrowUp ArrowDown"
                    title={dragHint(node)}
                    disabled={!limitsOf(node.id).drag}
                    onPointerDown={(e) => drag.onHandlePointerDown(index, e)}
                    onPointerMove={drag.onHandlePointerMove}
                    onPointerUp={drag.onHandlePointerUp}
                    onPointerCancel={drag.onHandlePointerCancel}
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                      event.preventDefault()
                      moveByKey(index, event.key === 'ArrowUp' ? -1 : 1)
                    }}
                  >
                    {numbers[index]}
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
                      node.note && (
                        <details className="outline-note-details" open={!compact}>
                          <summary>要点</summary>
                          <p className="outline-note">{node.note}</p>
                        </details>
                      )
                    )}

                    <div className="outline-meta">
                      {nodes[index + 1]?.level > node.level && (
                        <button
                          type="button"
                          className="outline-collapse"
                          aria-label={`${collapsed.has(node.id) ? '展开' : '收起'}「${node.title}」`}
                          aria-expanded={!collapsed.has(node.id)}
                          title={collapsed.has(node.id) ? '展开子条目' : '收起子条目'}
                          onClick={() =>
                            setCollapsed((prev) => {
                              const next = new Set(prev)
                              if (next.has(node.id)) next.delete(node.id)
                              else next.add(node.id)
                              return next
                            })
                          }
                        >
                          {collapsed.has(node.id) ? '展开' : '收起'}
                        </button>
                      )}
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

                  <details className="outline-actions" open={!compact}>
                    <summary aria-label={`「${node.title}」的操作`}>⋯</summary>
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
                  </details>
                </li>
              )
            })}
          </ul>
        )}

        <p className="field-hint">
          {documentRequests?.issue}
          {documentCount > 0 && `全文提取预计发送 ${documentCount} 次 AI 请求。`}
          {chapterRequests?.issue && chapterRequests.issue !== documentRequests?.issue && `仅重提当前章时，${chapterRequests.issue}`}
          {chapterCount > 0 && `仅重提当前章预计发送 ${chapterCount} 次。`}
          {(documentCount > 1 || chapterCount > 1) && '各批独立生成大纲，同一章可能拆成多个一级条目。'}
          长文按批次发送，可随时取消。
        </p>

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
                点标题改名，点 ⋯ 调整层级或编辑要点。拖动编号或聚焦后按 ↑ ↓ 调整同级顺序。
              </div>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  )
}
