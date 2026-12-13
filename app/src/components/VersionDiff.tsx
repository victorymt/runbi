import { memo, useMemo } from 'react'
import { diffText } from '../lib/diff'
import type { DocVersion } from '../lib/versions'
import type { Doc, Paragraph } from '../types'

const PREVIEW_LIMIT = 40

interface Change {
  label: string
  before: string
  after: string
}

function paragraphChanges(current: Paragraph[], saved: Paragraph[]): Change[] {
  const changes: Change[] = []
  const currentIndex = new Map(current.map((p, index) => [p.id, index]))
  const savedIds = new Set(saved.map((p) => p.id))
  // 只比较两边都存在的段落的相对顺序，否则开头多一段会把后面每一段都标成移动。
  const shared = current.filter((p) => savedIds.has(p.id))
  current.forEach((p, index) => {
    if (!savedIds.has(p.id)) {
      changes.push({ label: `删除第 ${index + 1} 段`, before: p.text || '（空段）', after: '' })
    }
  })
  let sharedIndex = 0
  saved.forEach((p, index) => {
    const from = currentIndex.get(p.id)
    if (from === undefined) {
      changes.push({ label: `新增第 ${index + 1} 段`, before: '', after: p.text || '（空段）' })
      return
    }
    const moved = shared[sharedIndex].id !== p.id && from !== index
    sharedIndex++
    const before = current[from].text
    if (!moved && before === p.text) return
    const label = from === index ? `第 ${index + 1} 段` : `第 ${from + 1} 段 → 第 ${index + 1} 段`
    changes.push({ label, before, after: p.text })
  })
  return changes
}

const ChangeView = memo(function ChangeView({ label, before, after }: Change) {
  // diffText 限制了比较矩阵的大小，但整篇粘进一段时，仅切词也会创建大量临时对象。
  const coarse = before.length + after.length > 32_000 && before !== after
  return (
    <div className="field">
      <span className="field-label">{label}{coarse && ' · 整段对比'}</span>
      <div className="result-text result-diff">
        {!before && !after && '（空段）'}
        {coarse ? (
          <>
            {before && <del className="diff-del">{before}</del>}
            {after && <ins className="diff-ins">{after}</ins>}
          </>
        ) : (
          diffText(before, after).map(({ op, text }, index) => {
            if (op === 'delete') return <del key={index} className="diff-del">{text}</del>
            if (op === 'insert') return <ins key={index} className="diff-ins">{text}</ins>
            return <span key={index}>{text}</span>
          })
        )}
      </div>
    </div>
  )
})

export function VersionDiff({ doc, version }: { doc: Doc; version: DocVersion }) {
  const changes = useMemo(
    () => paragraphChanges(doc.paragraphs, version.paragraphs),
    [doc.paragraphs, version.paragraphs],
  )
  const titleChanged = doc.title !== version.title
  if (!titleChanged && !changes.length) {
    return <div className="field-hint">标题和正文与当前稿一致。</div>
  }
  return (
    <div className="field">
      <div className="field-hint">当前稿 → 所选版本 · 删除线表示将删除，下划线表示将新增。</div>
      {changes.length > PREVIEW_LIMIT && (
        <div className="field-hint">共 {changes.length} 段有变化，仅显示前 {PREVIEW_LIMIT} 段。</div>
      )}
      {titleChanged && <ChangeView label="标题" before={doc.title} after={version.title} />}
      {changes.slice(0, PREVIEW_LIMIT).map((change, index) => (
        <ChangeView key={index} {...change} />
      ))}
    </div>
  )
}
