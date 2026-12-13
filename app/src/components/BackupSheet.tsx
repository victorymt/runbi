import { useEffect, useState, type ChangeEvent } from 'react'
import {
  downloadBackupFile,
  parseLibraryBackup,
  summarizeLibraryBackup,
  type BackupImportMode,
  type BackupSummary,
  type LibraryBackup,
} from '../lib/backup'
import { useApp } from '../store'
import { Sheet } from './Sheet'

interface PendingBackup {
  fileName: string
  backup: LibraryBackup
  summary: BackupSummary
  skippedDocs: number
}

function formatExportTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(ts)
  }
}

function formatImportToast(
  res: { importedDocs: number; renamedDocs: number; restoredSettings: boolean },
  mode: BackupImportMode,
): string {
  const prefix = mode === 'replace' ? `已清空并恢复 ${res.importedDocs} 篇文档` : `已合并导入 ${res.importedDocs} 篇文档`
  const renameNote = res.renamedDocs > 0 ? `（${res.renamedDocs} 篇同 ID 另存为副本）` : ''
  const settingsNote = res.restoredSettings ? '，并恢复设置与动作' : ''
  return `${prefix}${renameNote}${settingsNote}`
}

/** 整库备份与恢复面板：把全部文档、上下文、大纲、设置与动作打包为 JSON 导出或恢复。 */
export function BackupSheet() {
  const sheet = useApp((s) => s.sheet)
  const docMetas = useApp((s) => s.docMetas)
  const settings = useApp((s) => s.settings)
  const closeSheet = useApp((s) => s.closeSheet)
  const exportLibraryBackup = useApp((s) => s.exportLibraryBackup)
  const importLibraryBackup = useApp((s) => s.importLibraryBackup)
  const toast = useApp((s) => s.toast)

  const [includeApiKey, setIncludeApiKey] = useState(false)
  const [pending, setPending] = useState<PendingBackup | null>(null)
  const [parseError, setParseError] = useState('')
  const [mode, setMode] = useState<BackupImportMode>('merge')
  const [restoreSettings, setRestoreSettings] = useState(false)
  const [busy, setBusy] = useState(false)

  // 面板关闭时清掉敏感勾选态和上次读取的备份预览，避免下次打开误按旧状态执行
  useEffect(() => {
    if (sheet !== 'backup') {
      setIncludeApiKey(false)
      setPending(null)
      setParseError('')
      setMode('merge')
      setRestoreSettings(false)
      setBusy(false)
    }
  }, [sheet])

  async function handleExport(): Promise<void> {
    if (busy) return
    setBusy(true)
    try {
      const backup = await exportLibraryBackup({ includeApiKey })
      if (!backup) return
      const ok = downloadBackupFile(backup)
      if (ok) {
        toast(`已导出整库备份（${backup.docs.length} 篇文档）`, 'success')
      } else {
        toast('导出失败：当前环境不支持文件下载', 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0]
    e.target.value = '' // 允许再次选同一个文件
    if (!file || busy) return
    let raw: string
    try {
      raw = await file.text()
    } catch {
      const msg = '文件读取失败，换一个 .json 备份试试'
      setPending(null)
      setParseError(msg)
      toast(msg, 'error')
      return
    }
    const parsed = parseLibraryBackup(raw)
    if (!parsed.ok) {
      setPending(null)
      setParseError(parsed.error)
      toast(parsed.error, 'error')
      return
    }
    setParseError('')
    setPending({
      fileName: file.name,
      backup: parsed.backup,
      summary: summarizeLibraryBackup(parsed.backup),
      skippedDocs: parsed.skippedDocs,
    })
    setMode('merge')
    setRestoreSettings(false)
  }

  async function handleConfirmImport(): Promise<void> {
    if (!pending || busy) return
    setBusy(true)
    try {
      const res = await importLibraryBackup(pending.backup, { mode, restoreSettings })
      if (!res.ok) return
      toast(formatImportToast(res, mode), 'success')
      closeSheet()
    } finally {
      setBusy(false)
    }
  }

  const keyHint = includeApiKey
    ? '⚠️ 将以明文写入 API Key，请妥善保管导出的备份文件，勿直接分享给他人。'
    : '默认不包含 API Key。备份含历史稿件，请妥善保管。'

  let modeHint = '保留本机现有文档；如遇到同 ID 文档，自动另存为「（导入）」副本。'
  if (mode === 'replace') {
    modeHint = '⚠️ 将清空本机现有的全部文档、历史版本、大纲与上下文，并关闭当前已打开标签，恢复为备份里的内容。'
  }

  let settingsDesc = '不含设置快照'
  if (pending?.summary.hasSettings) {
    const keyTag = pending.summary.includesApiKey ? '含 API Key' : '不含 API Key'
    settingsDesc = `含设置与 ${pending.summary.actionCount} 个动作（${keyTag}）`
  }

  let confirmClass = 'btn btn--primary btn--block'
  let confirmLabel = ''
  if (pending) {
    if (mode === 'replace') {
      confirmClass = 'btn btn--danger btn--block'
      confirmLabel = `清空并恢复（${pending.summary.docCount} 篇）`
    } else {
      confirmLabel = `合并导入（${pending.summary.docCount} 篇）`
    }
  }

  return (
    <Sheet
      open={sheet === 'backup'}
      title="整库备份与恢复"
      onClose={closeSheet}
      foot={
        <button type="button" className="btn btn--primary btn--block" onClick={closeSheet} disabled={busy}>
          完成
        </button>
      }
    >
      <div className="card-list">
        <div className="field">
          <div className="field-label">导出整库备份</div>
          <div className="card card--muted">
            <div className="card-list">
              <div className="small">
                打包当前全部 {docMetas.length} 篇文档（含历史版本、大纲与手动上下文）、{settings.actions.length}{' '}
                个动作及接口设置。
              </div>
              <div className="field-hint">{keyHint}</div>
            </div>
          </div>
          <div className="row row--wrap">
            <button
              type="button"
              className={includeApiKey ? 'chip chip--on' : 'chip'}
              aria-pressed={includeApiKey}
              disabled={busy}
              onClick={() => setIncludeApiKey((v) => !v)}
            >
              导出时包含 API Key（明文）
            </button>
          </div>
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={busy}
            onClick={() => void handleExport()}
          >
            导出整库备份（.json）
          </button>
        </div>

        <div className="divider" />

        <div className="field">
          <div className="field-label">从备份文件恢复</div>
          <label className="btn btn--block">
            📦 选择备份文件（.json）
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(e) => void handleFile(e)}
              hidden
            />
          </label>
          <div className="field-hint">选择之前导出的 `runbi-backup-*.json` 后，可预览内容再决定合并或覆盖。</div>

          {parseError && (
            <div className="result-text--error" role="alert">
              {parseError}
            </div>
          )}

          {pending && (
            <div className="card">
              <div className="card-list">
                <div className="row row--between">
                  <strong className="small">{pending.fileName}</strong>
                  <span className="badge">{formatExportTime(pending.summary.exportedAt)}</span>
                </div>
                <ul className="backup-stats">
                  <li>
                    文档：{pending.summary.docCount} 篇 · {pending.summary.totalChars.toLocaleString()} 字
                  </li>
                  <li>
                    附带：大纲 {pending.summary.withOutlineCount} 篇 · 手动上下文 {pending.summary.withContextCount} 篇
                    {' '}· 历史版本 {pending.summary.versionCount} 个
                  </li>
                  <li>配置：{settingsDesc}</li>
                  {pending.skippedDocs > 0 && <li>已自动跳过 {pending.skippedDocs} 条损坏的文档记录</li>}
                </ul>

                <div className="field-label">导入方式</div>
                <div className="row row--wrap">
                  <button
                    type="button"
                    className={mode === 'merge' ? 'chip chip--on' : 'chip'}
                    aria-pressed={mode === 'merge'}
                    disabled={busy}
                    onClick={() => {
                      setMode('merge')
                      setRestoreSettings(false)
                    }}
                  >
                    合并导入（保留现有）
                  </button>
                  <button
                    type="button"
                    className={mode === 'replace' ? 'chip chip--on' : 'chip'}
                    aria-pressed={mode === 'replace'}
                    disabled={busy}
                    onClick={() => {
                      setMode('replace')
                      setRestoreSettings(pending.summary.hasSettings)
                    }}
                  >
                    覆盖整库（清空旧数据）
                  </button>
                </div>
                <div className="field-hint">{modeHint}</div>

                {pending.summary.hasSettings && (
                  <>
                    <div className="row row--wrap">
                      <button
                        type="button"
                        className={restoreSettings ? 'chip chip--on' : 'chip'}
                        aria-pressed={restoreSettings}
                        disabled={busy}
                        onClick={() => setRestoreSettings((v) => !v)}
                      >
                        同时恢复设置与自定义动作
                      </button>
                    </div>
                    {restoreSettings && !pending.summary.includesApiKey && (
                      <div className="field-hint">
                        备份里不含 API Key，恢复设置时本机当前的 API Key 将被保留。
                      </div>
                    )}
                  </>
                )}

                <div className="row">
                  <button
                    type="button"
                    className={confirmClass}
                    disabled={busy}
                    onClick={() => void handleConfirmImport()}
                  >
                    {confirmLabel}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => setPending(null)}>
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </Sheet>
  )
}
