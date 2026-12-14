import { useApp } from '../store'

export function useProxyHint(): string {
  const checking = useApp((s) => s.checkingProxy && s.settings.useProxy === undefined)
  return checking ? '正在检测本站中转，检测完成后再发送 AI 请求。' : ''
}
