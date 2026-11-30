import type { ActionMeta, AiActionId, ApplyMode } from '../types'

export const ACTIONS: ActionMeta[] = [
  { id: 'polish', label: '润色', hint: '保持原意，改得更通顺准确', defaultMode: 'replace' },
  { id: 'rewrite', label: '改写', hint: '换一种说法重写这一段', defaultMode: 'replace' },
  { id: 'continue', label: '续写', hint: '接着这一段往下写', defaultMode: 'append', allowEmptyTarget: true },
  { id: 'expand', label: '扩写', hint: '把这一段写得更充分', defaultMode: 'replace' },
  { id: 'shorten', label: '缩写', hint: '保留要点，写得更短', defaultMode: 'replace' },
  { id: 'custom', label: '自定义', hint: '用一句话告诉 AI 怎么改', defaultMode: 'replace' },
]

const byId = new Map<AiActionId, ActionMeta>(ACTIONS.map((a) => [a.id, a]))

export function actionMeta(id: AiActionId): ActionMeta {
  return byId.get(id) ?? { id, label: id, hint: '', defaultMode: 'replace' as ApplyMode, allowEmptyTarget: false }
}
