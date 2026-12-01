import { useApp } from '../store'
import type { DocMeta } from '../types'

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
  const openDoc = useApp((s) => s.openDoc)
  const createDoc = useApp((s) => s.createDoc)
  const deleteDoc = useApp((s) => s.deleteDoc)
  const openSheet = useApp((s) => s.openSheet)

  const configured = Boolean(settings.baseUrl.trim() && settings.apiKey.trim() && settings.model.trim())

  async function handleDelete(meta: DocMeta) {
    const ok = window.confirm(`删除《${meta.title}》？\n删除后无法恢复。`)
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
          <button type="button" className="text-btn" onClick={() => openSheet('settings')} aria-label="设置">
            设置
          </button>
        </div>
      </header>

      <div className="editor-scroll">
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
                填上接口地址、API Key 和模型名，才能用润色、续写、改写。用你自己的 Key，不经过我们。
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
                <p className="kicker">{docMetas.length} 篇</p>
              </div>
              <div className="doc-rows">
                {docMetas.map((meta) => (
                  <div
                    key={meta.id}
                    className="doc-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => handleOpen(meta)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        handleOpen(meta)
                      }
                    }}
                  >
                    <div className="doc-row-main">
                      <h3 className="doc-row-title">{meta.title}</h3>
                      <p className="doc-row-meta">
                        {meta.chars.toLocaleString()} 字 · {relTime(meta.updatedAt)}
                      </p>
                    </div>
                    {openIds.includes(meta.id) && <span className="doc-row-tag">已打开</span>}
                    <button
                      type="button"
                      className="doc-row-delete"
                      aria-label={`删除《${meta.title}》`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDelete(meta)
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <p className="doclist-foot">文档只保存在这台设备的浏览器里。换设备或清缓存后需要重新导入。</p>
        </div>
      </div>
    </div>
  )
}
