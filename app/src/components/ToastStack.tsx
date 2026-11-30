import { useApp } from '../store'

/** 全局 toast 栈，z-index 高于 sheet，所以 sheet 打开时也能看到。 */
export function ToastStack() {
  const toasts = useApp((s) => s.toasts)

  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={t.kind === 'error' ? 'toast toast--error' : t.kind === 'success' ? 'toast toast--success' : 'toast'}
        >
          {t.text}
        </div>
      ))}
    </div>
  )
}
