import { useEffect, useRef } from 'react'
import type { JSX, MouseEvent as ReactMouseEvent } from 'react'
import { useApp } from '../store'
import { DEFAULT_ACTIONS } from '../lib/actions'
import type { AiActionId } from '../types'
import { commitActiveParagraph } from './ParagraphBlock'
import { copyText } from '../lib/clipboard'
import { formatDocExport } from '../lib/export'

/** dock 上最多直出几个动作，其余走 action sheet（顺序跟用户在设置里的排布一致） */
const DOCK_ACTION_COUNT = 3

/** 长按多久算长按（ms） */
const LONG_PRESS_MS = 420

export function Dock(): JSX.Element {
  const dockRef = useRef<HTMLDivElement | null>(null)
  const longTimer = useRef<number | null>(null)
  const longPressed = useRef(false)
  const suppressClick = useRef(false)

  const activeId = useApp((s) => s.activeParagraphId)
  // 只订阅「是否生成中」这个布尔值：流式 delta 每帧都在变，订阅 run 对象会让 dock 跟着狂重渲染
  const streaming = useApp((s) => s.run?.status === 'streaming')
  const startRun = useApp((s) => s.startRun)
  const cancelRun = useApp((s) => s.cancelRun)
  const openSheet = useApp((s) => s.openSheet)
  const readOnly = useApp((s) => s.readOnly)
  // 动作是用户可配置的：删掉了就少一个按钮，新增的排在后面
  const actions = useApp((s) => s.settings.actions)
  // 兜底：万一持久化的动作列表为空，也别让 dock 一个动作按钮都没有
  const dockActions = (actions.length > 0 ? actions : DEFAULT_ACTIONS).slice(0, DOCK_ACTION_COUNT)
  const toggleReadOnly = useApp((s) => s.toggleReadOnly)
  const toast = useApp((s) => s.toast)

  // ---- 键盘遮挡兜底 ----
  // Android Chrome 已开 interactive-widget=resizes-content，布局视口会自己缩，dock 天然在键盘上方；
  // iOS 等不缩布局视口的浏览器用 visualViewport 算键盘高度，把 dock 抬起来。
  useEffect(() => {
    const dock = dockRef.current
    const vv = window.visualViewport
    if (!dock) return
    let raf = 0
    const apply = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const viewport = window.visualViewport
        if (!viewport) return
        const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
        dock.style.bottom = inset > 1 ? `${Math.round(inset)}px` : ''
      })
    }
    apply()
    vv?.addEventListener('resize', apply)
    vv?.addEventListener('scroll', apply)
    window.addEventListener('resize', apply)
    return () => {
      cancelAnimationFrame(raf)
      vv?.removeEventListener('resize', apply)
      vv?.removeEventListener('scroll', apply)
      window.removeEventListener('resize', apply)
    }
  }, [])

  function clearLongTimer() {
    if (longTimer.current !== null) {
      window.clearTimeout(longTimer.current)
      longTimer.current = null
    }
  }

  /** 点 dock 动作：先把未同步的正文落库、收起键盘，再发请求 */
  function runAction(actionId: AiActionId) {
    if (!activeId) return
    commitActiveParagraph() // 组合中会自动跳过，不会把拼音写进正文
    const el = document.activeElement
    if (el instanceof HTMLTextAreaElement) el.blur() // 收键盘，把结果卡露出来
    // 等一拍：blur 触发的 compositionend / 文本同步先落地，AI 拿到的才是最新正文
    window.setTimeout(() => {
      void startRun(actionId)
    }, 0)
  }

  /** 长按 = 打开全部动作；注意别让刚弹出的遮罩把这次 click 吃掉 */
  function pressProps(actionId: AiActionId) {
    return {
      onPointerDown: () => {
        longPressed.current = false
        clearLongTimer()
        longTimer.current = window.setTimeout(() => {
          longPressed.current = true
        }, LONG_PRESS_MS)
      },
      onPointerUp: () => {
        clearLongTimer()
        if (!longPressed.current) return
        longPressed.current = false
        suppressClick.current = true
        window.setTimeout(() => {
          suppressClick.current = false
          openSheet('action')
        }, 0)
      },
      onPointerCancel: () => {
        clearLongTimer()
        longPressed.current = false
      },
      onPointerLeave: () => {
        clearLongTimer()
        longPressed.current = false
      },
      onContextMenu: (e: ReactMouseEvent<HTMLButtonElement>) => e.preventDefault(),
      onClick: () => {
        clearLongTimer()
        if (suppressClick.current || longPressed.current) {
          suppressClick.current = false
          longPressed.current = false
          return
        }
        runAction(actionId)
      },
    }
  }

  /** 复制全文：局域网 http 下 clipboard API 不可用，copyText 内部有兜底 */
  async function copyAll() {
    const doc = useApp.getState().doc
    if (!doc) return
    const text = formatDocExport(doc, 'txt')
    const ok = await copyText(text)
    toast(ok ? `已复制全文（${text.length} 字）` : '复制失败，请长按选中后复制', ok ? 'success' : 'error')
  }

  if (readOnly) {
    return (
      <div className="dock" ref={dockRef}>
        <div className="dock-inner dock-inner--editorial">
          <div className="dock-main">
            <button className="dock-btn dock-btn--primary" type="button" onClick={toggleReadOnly}>
              退出只读
            </button>
          </div>
          <div className="dock-sub">
            <button className="dock-link" type="button" onClick={() => void copyAll()}>
              复制全文
            </button>
            <button
              type="button"
              className="dock-link"
              aria-label="上下文"
              disabled={!activeId}
              onClick={() => openSheet('context')}
            >
              上下文
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="dock" ref={dockRef}>
      <div className="dock-inner dock-inner--editorial">
        {streaming ? (
          <div className="dock-main">
            <button className="dock-btn dock-btn--primary" type="button" onClick={cancelRun}>
              停止生成
            </button>
          </div>
        ) : (
          <>
            <div className="dock-main">
              {dockActions.map((action, i) => (
                <button
                  key={action.id}
                  type="button"
                  className={`dock-btn${i === 0 ? ' dock-btn--primary' : ''}`}
                  disabled={!activeId}
                  {...pressProps(action.id)}
                  title={action.label}
                >
                  <span className="dock-btn-label">{action.label}</span>
                </button>
              ))}
            </div>
            <div className="dock-sub">
              <button
                type="button"
                className="dock-link"
                aria-label="上下文"
                disabled={!activeId}
                onClick={() => openSheet('context')}
              >
                上下文
              </button>
              <button
                type="button"
                className="dock-link"
                aria-label="更多动作"
                onClick={() => openSheet('action')}
              >
                更多动作
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
