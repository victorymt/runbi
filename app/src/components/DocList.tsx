import { useMemo, useState } from 'react'
import { useApp } from '../store'
import type { DocMeta } from '../types'

/** 文档数达到该阈值才显示搜索框：只有一两篇时不需要多占一行 */
export const DOC_SEARCH_THRESHOLD = 4

/** 相对时间：刚刚 / 12 分钟前 / 3 小时前 / 昨天 / 5 天前 / 11 月 20 日 */
function relTime(ts: number): string {
  const diff = Date.now() - ts
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const day = Math.floor(hour / 24)
  if (day === 1) return '昨天'
  if (day < 7) return `${day} 天前`
  const d = new Date(ts)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 文档首页：未配置提示 + 文档列表 + 新建/导入。 */
export function DocList() {
  const docMetas = useApp((s) => s.docMetas)
  const openIds = useApp((s) => s.tabIds)
  const settings = useApp((s) => s.settings)
  const checkingProxy = useApp((s) => s.checkingProxy && s.settings.useProxy === undefined)
  let connectionHint = settings.useProxy ? '本站会中转 AI 请求，可在设置中关闭。' : '浏览器会直连你填写的接口。'
  if (checkingProxy) connectionHint = '正在检测本站中转，检测完成后再发送 AI 请求。'
  const openDoc = useApp((s) => s.openDoc)
  const createDoc = useApp((s) => s.createDoc)
  const deleteDoc = useApp((s) => s.deleteDoc)
  const openSheet = useApp((s) => s.openSheet)

  const [query, setQuery] = useState('')
  const showSearch = docMetas.length >= DOC_SEARCH_THRESHOLD
  const normalizedQuery = query.trim().toLowerCase()
  const filteredMetas = useMemo(() => {
    if (!showSearch || !normalizedQuery) return docMetas
    return docMetas.filter((m) => m.title.toLowerCase().includes(normalizedQuery))
  }, [docMetas, showSearch, normalizedQuery])

  const configured = Boolean(settings.baseUrl.trim() && settings.apiKey.trim() && settings.model.trim())

  async function handleDelete(meta: DocMeta) {
    const ok = window.confirm(`删除《${meta.title}》和它的全部历史版本？\n删除后无法恢复。`)
    if (!ok) return
    await deleteDoc(meta.id)
  }

  function handleOpen(meta: DocMeta) {
    void openDoc(meta.id)
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-title">
          润笔
          <span className="topbar-sub">AI 段落编辑器</span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="text-btn"
            onClick={() => openSheet('backup')}
            aria-label="整库备份与恢复"
          >
            备份
          </button>
          <button type="button" className="text-btn" onClick={() => openSheet('settings')} aria-label="设置">
            设置
          </button>
        </div>
      </header>

      <div className="editor-scroll doclist-scroll">
        <div className="editor-inner doclist-inner">
          <div className="doclist-intro">
            <p className="kicker">Local library · 我的文档</p>
            <div className="doclist-actions">
              <button
                type="button"
                className="doclist-action doclist-action--accent"
                onClick={() => void createDoc()}
              >
                新建文档
              </button>
              <button type="button" className="doclist-action" onClick={() => openSheet('import')}>
                导入文本
              </button>
            </div>
          </div>

          {!configured && (
            <div className="note-block">
              <p className="kicker">接口未配置</p>
              <p className="note-block-text">
                填上接口地址、API Key 和模型名，才能用润色、续写、改写。{connectionHint}
              </p>
              <button type="button" className="btn btn--sm btn--primary" onClick={() => openSheet('settings')}>
                去配置
              </button>
            </div>
          )}

          {docMetas.length === 0 ? (
            <div className="empty">
              <div className="empty-title">还没有文档</div>
              <div className="empty-hint">
                点上面的「新建文档」开始写，
                <br />
                或者把已经写好的文字导入进来。
              </div>
            </div>
          ) : (
            <section aria-label="文档列表">
              <div className="row row--between doclist-label">
                <p className="kicker">全部文档</p>
                <p className="kicker">
                  {showSearch && normalizedQuery
                    ? `${filteredMetas.length} / ${docMetas.length} 篇`
                    : `${docMetas.length} 篇`}
                </p>
              </div>
              {showSearch && (
                <div className="doclist-search">
                  <input
                    type="search"
                    className="doclist-search-input"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="按标题筛选文档…"
                    aria-label="筛选文档"
                  />
                  {query && (
                    <button
                      type="button"
                      className="doclist-search-clear"
                      aria-label="清空筛选"
                      onClick={() => setQuery('')}
                    >
                      ✕
                    </button>
                  )}
                </div>
              )}
              {filteredMetas.length === 0 ? (
                <div className="empty">
                  <div className="empty-title">没有匹配的文档</div>
                  <div className="empty-hint">试试换个关键词，或清空筛选查看全部文档。</div>
                </div>
              ) : (
                <ul className="doc-rows">
                  {filteredMetas.map((meta) => {
                    const metaId = `doc-meta-${meta.id}`
                    return (
                      <li key={meta.id} className="doc-row">
                        <button
                          type="button"
                          className="doc-row-open"
                          aria-describedby={metaId}
                          onClick={() => handleOpen(meta)}
                        >
                          <span className="doc-row-title">{meta.title}</span>
                          {/* 描述节点对名称计算隐藏：aria-describedby 仍会读它，但不会重复进标题 */}
                          <span className="doc-row-meta" id={metaId} aria-hidden="true">
                            {meta.chars.toLocaleString()} 字 · {relTime(meta.updatedAt)}
                          </span>
                        </button>
                        {openIds.includes(meta.id) && <span className="doc-row-tag">已打开</span>}
                        <button
                          type="button"
                          className="doc-row-delete"
                          aria-label={`删除《${meta.title}》`}
                          onClick={() => void handleDelete(meta)}
                        >
                          删除
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}

          <p className="doclist-foot">文档只保存在这台设备的浏览器里，可随时通过右上角「备份」导出或恢复整库。</p>
        </div>
      </div>
    </div>
  )
}
