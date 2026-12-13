import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { matchesVersion, VERSION_NAME_MAX, type DocVersion } from '../lib/versions'
import { useApp } from '../store'
import { Sheet } from './Sheet'
import { VersionDiff } from './VersionDiff'

const timestamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
// styles.css 的 .sheet transform 过渡为 280ms，额外留一帧再释放正文。
const SHEET_EXIT_MS = 300

function VersionInfo({ version }: { version: DocVersion }) {
  const chars = version.paragraphs.reduce((sum, p) => sum + p.text.length, 0)
  return (
    <span className="version-info">
      <strong>{version.name}</strong>
      <span className="field-hint">
        {version.automatic && '自动 · '}{timestamp.format(version.savedAt)} · {chars} 字 · {version.paragraphs.length} 段
      </span>
    </span>
  )
}

export function VersionsSheet() {
  const active = useApp((s) => s.sheet === 'versions' ? s.doc : null)
  const open = Boolean(active)
  const docId = active?.id
  const [lastDoc, setLastDoc] = useState(active)
  const doc = active ?? lastDoc
  const readOnly = useApp((s) => s.readOnly)
  const hasRun = useApp((s) => Boolean(s.run))
  const close = useApp((s) => s.closeSheet)
  const [versions, setVersions] = useState<DocVersion[] | null>(null)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<DocVersion | null>(null)
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const heading = useRef<HTMLDivElement>(null)
  const session = useRef(0)

  useLayoutEffect(() => {
    session.current++
    function resetPanel() {
      setVersions(null)
      setSelected(null)
      setName('')
      setBusy(false)
      setFailed(false)
    }
    if (docId) {
      // 快速重开或直接切篇时，不让旧稿在新文档下闪现。
      resetPanel()
      return
    }
    const timer = setTimeout(() => {
      resetPanel()
      setLastDoc(null)
    }, SHEET_EXIT_MS)
    return () => clearTimeout(timer)
  }, [docId])

  useLayoutEffect(() => {
    if (active) setLastDoc(active)
  }, [active])

  useEffect(() => {
    if (!docId) return
    let current = true
    setFailed(false)
    void useApp.getState().listVersions(docId).then(
      (list) => { if (current) setVersions(list) },
      () => { if (current) setFailed(true) },
    )
    return () => { current = false }
  }, [docId, reload])

  useEffect(() => {
    if (!docId) return
    // 从列表底部进入一部长稿时，让读者从版本名和第一处改动开始看。
    heading.current?.focus()
    heading.current?.scrollIntoView({ block: 'start' })
  }, [docId, selected])

  async function save() {
    if (!docId || busy || !name.trim() || readOnly) return
    const started = session.current
    setBusy(true)
    const next = await useApp.getState().saveVersion(docId, name)
    if (started !== session.current) return
    setBusy(false)
    if (!next) return
    setVersions(next)
    setName('')
    useApp.getState().toast('已保存当前版本', 'success')
  }

  async function remove(version: DocVersion) {
    if (!docId) return
    if (!window.confirm(`删除版本「${version.name}」？\n当前稿会保留，删除的版本无法恢复。`)) return
    const started = session.current
    setBusy(true)
    const next = await useApp.getState().deleteVersion(docId, version.id)
    if (started !== session.current) return
    setBusy(false)
    if (!next) return
    setSelected(null)
    setVersions(next)
    useApp.getState().toast('已删除版本', 'success')
  }

  async function restore(version: DocVersion) {
    if (!docId) return
    if (!window.confirm(`恢复「${version.name}」的标题和正文？\n将先保存当前稿。大纲和笔记保留，失效的上下文段落引用会移除。`)) return
    const started = session.current
    setBusy(true)
    const ok = await useApp.getState().restoreVersion(docId, version.id)
    if (started !== session.current) return
    setBusy(false)
    if (!ok) {
      setSelected(null)
      setVersions(null)
      setReload((n) => n + 1)
      return
    }
    close()
    useApp.getState().toast('已恢复版本，原稿保存在历史版本中', 'success')
  }

  if (!doc) return <Sheet open={false} title="历史版本" onClose={close}>{null}</Sheet>

  const footer = selected && (
    <div className="version-actions">
      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setSelected(null)}>
        返回列表
      </button>
      {!readOnly && (
        <>
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove(selected)}>
            删除版本
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || hasRun || matchesVersion(doc, selected)}
            onClick={() => void restore(selected)}
          >
            恢复此版本
          </button>
        </>
      )}
    </div>
  )

  return (
    <Sheet open={open} title="历史版本" onClose={() => { if (!busy) close() }} foot={footer}>
      <div className="version-panel" aria-busy={busy}>
        <div className="version-heading" ref={heading} tabIndex={-1}>
          {selected ? <VersionInfo version={selected} /> : <strong>{doc.title}</strong>}
        </div>
        {readOnly && <div className="field-hint">只读模式下可预览和对比版本。</div>}
        {failed && (
          <div className="row row--between" role="alert">
            无法读取历史版本
            <button type="button" className="btn" onClick={() => setReload((n) => n + 1)}>重试</button>
          </div>
        )}
        {!failed && !versions && <div role="status">正在读取版本…</div>}
        {versions && !selected && (
          <>
            {!readOnly && (
              <form className="row version-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
                <input
                  className="input"
                  aria-label="版本名称"
                  placeholder="版本名称，如「初稿」"
                  value={name}
                  maxLength={VERSION_NAME_MAX}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                />
                <button className="btn btn--primary" type="submit" disabled={busy || !name.trim()}>保存版本</button>
              </form>
            )}
            <div className="field-hint">版本保存在本机，整库备份会包含历史版本。删除文档时会一并删除。</div>
            {versions.length === 0 && <div className="version-empty">还没有保存过版本</div>}
            {versions.length > 0 && (
              <div className="version-list">
                {versions.map((version) => (
                  <button
                    type="button"
                    key={version.id}
                    disabled={busy}
                    className="version-row"
                    onClick={() => { setPreview(false); setSelected(version) }}
                  >
                    <VersionInfo version={version} />
                    <span aria-hidden="true">›</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {selected && (
          <>
            <div className="row version-views">
              <button type="button" className="btn" aria-pressed={!preview} onClick={() => setPreview(false)}>对比当前稿</button>
              <button type="button" className="btn" aria-pressed={preview} onClick={() => setPreview(true)}>版本全文</button>
            </div>
            {!readOnly && hasRun && <div className="field-hint">请先处理当前 AI 结果，再恢复版本。</div>}
            {preview ? (
              <article className="version-preview">
                <strong>{selected.title}</strong>
                <div>{selected.paragraphs.map((p) => p.text).join('\n\n')}</div>
              </article>
            ) : <VersionDiff doc={doc} version={selected} />}
          </>
        )}
      </div>
    </Sheet>
  )
}
