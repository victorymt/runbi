import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

interface SheetProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  foot?: ReactNode
}

/**
 * 手机端底部 sheet。
 *
 * 关键取舍：
 * - open === false 时**不卸载** DOM，只靠 CSS transform 滑出（.sheet 默认 translateY(102%)），
 *   这样打开/关闭都有过渡，内容里的输入草稿也不会丢。
 * - 不锁 body 滚动：.app 本身 overflow:hidden，锁滚动反而会让固定定位在 iOS/Android 上抖。
 * - 关闭时主动 blur 输入框，先收软键盘再播动画，避免键盘和 sheet 抢位置。
 * - sheet 内部有输入框时，focus 后补一次 scrollIntoView：index.html 已设
 *   interactive-widget=resizes-content，Android Chrome 会把视口压扁，但 sheet 内部的
 *   滚动区不会自动跟随，输入框容易停在键盘下面。
 */
export function Sheet({ open, title, onClose, children, foot }: SheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null)

  function close() {
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
    onClose()
  }

  // 键盘弹出（约 260ms 动画）后，把聚焦的输入框滚到可视区中间
  useEffect(() => {
    const el = sheetRef.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | null = null
    function onFocusIn(e: FocusEvent) {
      const t = e.target as HTMLElement | null
      if (!t) return
      if (t.tagName !== 'INPUT' && t.tagName !== 'TEXTAREA') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        if (!document.body.contains(t)) return
        t.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, 280)
    }
    el.addEventListener('focusin', onFocusIn)
    return () => {
      if (timer) clearTimeout(timer)
      el.removeEventListener('focusin', onFocusIn)
    }
  }, [])

  // 由 store 直接关闭 sheet 时（例如 startRun 成功、跳去设置），焦点可能还留在输入框里
  useEffect(() => {
    if (open) return
    const el = sheetRef.current
    const active = document.activeElement
    if (el && active instanceof HTMLElement && el.contains(active)) active.blur()
  }, [open])

  // 桌面端 Esc 关闭，顺手
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <>
      <div
        className={open ? 'sheet-backdrop sheet-backdrop--open' : 'sheet-backdrop'}
        onClick={open ? close : undefined}
        aria-hidden={!open}
      />
      <div
        ref={sheetRef}
        className={open ? 'sheet sheet--open' : 'sheet'}
        role="dialog"
        aria-modal={open}
        aria-label={title}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="sheet-grip" />
        <div className="sheet-head">
          <div className="sheet-title">{title}</div>
          <button type="button" className="sheet-close" onClick={close} aria-label="关闭">
            ✕
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {foot ? <div className="sheet-foot">{foot}</div> : null}
      </div>
    </>
  )
}
