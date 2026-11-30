import { useState } from 'react'
import type { ChangeEvent } from 'react'
import { useApp } from '../store'
import { Sheet } from './Sheet'

/** 导入面板：粘贴文本或选文件，按空行分段成文档。 */
export function ImportSheet() {
  const sheet = useApp((s) => s.sheet)
  const closeSheet = useApp((s) => s.closeSheet)
  const importText = useApp((s) => s.importText)
  const toast = useApp((s) => s.toast)

  const [text, setText] = useState('')
  const [title, setTitle] = useState('')
  const [fileName, setFileName] = useState('')

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // 允许再次选同一个文件
    if (!file) return
    try {
      const raw = await file.text()
      setText(raw)
      setFileName(file.name)
      setTitle((prev) => prev.trim() || file.name.replace(/\.[^.]+$/, ''))
      toast(`已读取 ${file.name}`, 'success')
    } catch {
      toast('文件读取失败，换一个 .txt 或 .md 试试', 'error')
    }
  }

  function handleImport() {
    const raw = text.trim()
    if (!raw) return
    void importText(raw, title.trim() || undefined)
    setText('')
    setTitle('')
    setFileName('')
  }

  return (
    <Sheet
      open={sheet === 'import'}
      title="导入文本"
      onClose={closeSheet}
      foot={
        <button type="button" className="btn btn--primary btn--block" disabled={!text.trim()} onClick={handleImport}>
          导入
        </button>
      }
    >
      <div className="card-list">
        <div className="card card--muted">
          <div className="card-list">
            <div className="small">按空行分段：空行之间的文字会变成文档里的一个段落。</div>
            <div className="field-hint">导入会新建一个文档，不会覆盖你正在写的这篇。</div>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="import-title">
            标题（可选）
          </label>
          <input
            id="import-title"
            className="input"
            value={title}
            placeholder="不填就用正文第一句"
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="import-text">
            正文
          </label>
          <textarea
            id="import-text"
            className="textarea"
            rows={10}
            value={text}
            placeholder="把已经写好的文字粘在这里…"
            onChange={(e) => setText(e.target.value)}
          />
          <div className="field-hint">支持从微信、备忘录、Word 里直接粘过来，多余的空行会自动清理。</div>
        </div>

        <label className="btn btn--block">
          📄 {fileName || '选择文件（.txt / .md）'}
          <input
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            onChange={(e) => void handleFile(e)}
            hidden
          />
        </label>
        {fileName && <div className="field-hint">已读取「{fileName}」，内容填在上面的正文里，还可以改。</div>}
      </div>
    </Sheet>
  )
}
