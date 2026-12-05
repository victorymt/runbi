// ============================================================
// 文档导出：把内存里的段落列表格式化为纯文本或 Markdown，并触发浏览器下载。
// 格式化与文件名清洗都是纯函数，方便在 lib 层直接做单元测试。
// ============================================================

import type { Doc } from '../types'

export type ExportFormat = 'txt' | 'md'

/** 文件名清洗：去掉非法路径/特殊字符及首尾点号，按码点截断长度，空标题回退默认名 */
export function exportFileName(title: string, format: ExportFormat): string {
  const sanitized = title
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim()
  // 按 Unicode 码点截断，避免把非 BMP 字符（emoji / 生僻字）劈成孤立代理项
  const cleaned = Array.from(sanitized).slice(0, 80).join('').replace(/\.+$/g, '').trim()
  const base = cleaned || '未命名文档'
  return `${base}.${format}`
}

/** 把文档格式化为导出字符串。纯文本只输出正文段落；Markdown 顶部加一级标题。 */
export function formatDocExport(doc: Pick<Doc, 'title' | 'paragraphs'>, format: ExportFormat): string {
  const body = doc.paragraphs.map((p) => p.text).join('\n\n')
  if (format === 'txt') return body
  const title = doc.title.trim()
  if (!title) return body
  return body ? `# ${title}\n\n${body}` : `# ${title}`
}

/** 触发浏览器本地文件下载（纯前端，不经过任何服务端） */
export function downloadDocFile(doc: Pick<Doc, 'title' | 'paragraphs'>, format: ExportFormat): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false
  }
  const content = formatDocExport(doc, format)
  const mime = format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8'
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  let a: HTMLAnchorElement | null = null
  try {
    a = document.createElement('a')
    a.href = url
    a.download = exportFileName(doc.title, format)
    a.hidden = true
    document.body.appendChild(a)
    a.click()
    return true
  } catch {
    return false
  } finally {
    if (a && a.parentNode) a.parentNode.removeChild(a)
    // 延迟释放：部分移动浏览器在 click 返回后才异步读取 Blob URL
    globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
