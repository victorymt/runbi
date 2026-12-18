import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { loadDocContext, loadSettings } from '../lib/storage'
import { expect, it, vi } from 'vitest'
import { Editor } from '../components/Editor'
import { ActionEditorSheet } from '../components/ActionEditorSheet'
import { SettingsSheet } from '../components/SettingsSheet'
import { ContextSheet } from '../components/ContextSheet'
import { buildLibraryBackup, parseLibraryBackup, serializeLibraryBackup } from '../lib/backup'
import { NOVEL_PRESETS } from '../lib/actions'
import { buildPromptPlan } from '../lib/context'
import { normalizeSmartWindow } from '../lib/smart-window'
import { useApp } from '../store'
import { makeDoc, seedState } from './helpers'

const state = useApp.getState
function seedWriting() {
  const doc = makeDoc()
  doc.paragraphs = ['旧章', '第二章 雨', '回头看', '目标', '一', '二', '三', '第三章'].map((text, i) => ({ text, id: String(i) }))
  seedState({ doc, activeParagraphId: '3', sheet: 'settings' })
  return doc
}

it('正文给缺少启用标志的旧卡显示上下文标记，停用卡不显示', () => {
  seedWriting()
  const legacy = { id: 'old', kind: 'paragraphs' as const, source: 'user' as const, paragraphIds: ['2'], label: '上文', enabled: true }
  Reflect.deleteProperty(legacy, 'enabled')
  useApp.setState({ sheet: null, contextCards: [legacy, { ...legacy, id: 'off', paragraphIds: ['4'], enabled: false }] })
  const { container } = render(<Editor />)
  const marked = container.querySelectorAll('.para--ctx')
  expect(marked).toHaveLength(1)
  expect(marked[0].querySelector('.para-badge')?.textContent).toContain('上下文')
  expect(marked[0].textContent).toContain('回头看')
})

it('缺少启用标志的旧卡片在预览和实际请求中发送相同摘录', async () => {
  const doc = seedWriting()
  doc.paragraphs[2].text = '不能发送的开头甲🌙'
  const card = { id: 'old', kind: 'paragraphs' as const, source: 'auto' as const, paragraphIds: ['2'],
    label: '上文', enabled: true, excerptChars: 2 }
  Reflect.deleteProperty(card, 'enabled')
  const settings = { ...state().settings, apiKey: 'k', baseUrl: 'https://x.test/v1', model: 'm', useProxy: false }
  useApp.setState({ settings, contextCards: [card] })
  const preview = buildPromptPlan({ actionId: 'rewrite', target: doc.paragraphs[3], targetIndex: 3,
    paragraphs: doc.paragraphs, contextCards: [card], settings })
  const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('data: [DONE]\n\n'))
  try {
    await state().startRun('rewrite')
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1))
    const body = JSON.parse(String(spy.mock.calls[0][1]?.body))
    expect(preview.kind).toBe('chat')
    if (preview.kind === 'chat') expect(body.messages).toEqual(preview.messages)
    expect(body.messages[1].content).toContain('甲🌙')
    expect(body.messages[1].content).not.toContain('不能发送的开头')
  } finally {
    spy.mockRestore()
  }
})

it('智能窗口即时重建，保留固定设置，编辑段落和切换目标时重新判定边界', () => {
  seedWriting()
  state().updateSettings({ autoPrev: 1 })
  const ids = () => state().contextCards.flatMap((c) => c.paragraphIds)
  render(<SettingsSheet />)
  fireEvent.click(screen.getByText('智能窗口'))
  expect(ids()).toEqual(['1', '2', '4', '5', '6'])
  const after = screen.getByLabelText('后文字数上限')
  fireEvent.change(after, { target: { value: '2' } })
  fireEvent.blur(after)
  expect(ids()).toEqual(['1', '2', '4', '5'])
  fireEvent.click(screen.getByLabelText('遇到章节边界停止'))
  expect(ids()).toContain('0')
  fireEvent.click(screen.getByText('固定段数'))
  expect(ids()).toEqual(['2', '4'])
  fireEvent.click(screen.getByText('智能窗口'))
  expect(state().settings.smartWindow?.after).toBe(2)
  fireEvent.click(screen.getByLabelText('遇到章节边界停止'))
  state().setParagraphText('4', '第四章')
  expect(ids()).toEqual(['1', '2'])
  state().setActiveParagraph('4')
  expect(ids()).toEqual(['5', '6'])
})

it('智能窗口保留停用的手动段和排除列表，卡片状态随预览动作和实际截取变化', () => {
  seedWriting()
  state().addParagraphsToContext(['4'])
  state().toggleContextCard(state().contextCards[0].id)
  state().updateSettings({ smartWindow: normalizeSmartWindow({ enabled: true, before: 2 }),
    fim: { enabled: true, endpoint: 'http://localhost/fim', model: 'mock' } })
  state().removeContextCard('auto-6')
  state().setActiveParagraph('3')
  expect(state().contextCards.flatMap((c) => c.paragraphIds)).toEqual(['2', '5', '4'])
  state().openSheet('context')
  render(<ContextSheet />)
  expect(screen.getByText('保留末尾 2 字')).toBeTruthy()
  expect(screen.getByText('已停用')).toBeTruthy()
  expect(screen.getByText('完整发送')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('预览动作'), { target: { value: 'continue' } })
  expect(screen.getByText('已省略')).toBeTruthy()
  expect(screen.queryByText('完整发送')).toBeNull()
})

it('智能窗口移除手动段落后不再自动发送，直到恢复自动上下文', async () => {
  const doc = seedWriting()
  state().addParagraphsToContext(['2'])
  const manual = state().contextCards[0]
  state().updateSettings({ smartWindow: normalizeSmartWindow({ enabled: true }) })
  const preview = () => buildPromptPlan({
    actionId: 'polish', target: doc.paragraphs[3], targetIndex: 3, paragraphs: doc.paragraphs,
    contextCards: state().contextCards, settings: state().settings,
  }).promptPreview
  expect(preview()).toContain('回头看')
  state().toggleContextCard(manual.id)
  expect(preview()).not.toContain('回头看')
  state().removeContextCard(manual.id)
  expect(preview()).not.toContain('回头看')
  state().rebuildAutoContext(3)
  expect(preview()).not.toContain('回头看')
  await waitFor(async () => expect((await loadDocContext(doc.id)).autoExcluded).toContain('2'))
  state().resetAutoExcluded()
  expect(preview()).toContain('回头看')
})

it('六个小说预设按需编辑保存，保留原顺序与自定义提示，改名后仍防重', () => {
  seedWriting()
  state().saveAction({ id: 'mine', label: '自己的', hint: '', instruction: '保留我', defaultMode: 'replace' })
  state().moveAction('mine', 0)
  const before = state().settings.actions
  state().openSheet('actions')
  render(<ActionEditorSheet />)
  fireEvent.click(screen.getByText('小说改写预设'))
  expect(NOVEL_PRESETS.map((p) => p.label)).toEqual(['小说润色', '小说改写', '细节扩写', '对话优化', '去 AI 味', '节奏调整'])
  for (const preset of NOVEL_PRESETS) {
    expect(screen.getByRole('button', { name: preset.label, description: preset.hint })).toBeTruthy()
    expect(screen.getByText(preset.hint)).toBeTruthy()
  }
  fireEvent.click(screen.getByText('对话优化'))
  expect(state().settings.actions).toEqual(before)
  expect((screen.getByLabelText('发给 AI 的提示词') as HTMLTextAreaElement).value).toContain('潜台词')
  fireEvent.change(screen.getByLabelText('按钮文字'), { target: { value: '人物对话' } })
  fireEvent.change(screen.getByLabelText('发给 AI 的提示词'), { target: { value: '保留口音' } })
  fireEvent.click(screen.getByText('保存'))
  expect(state().settings.actions.slice(0, -1)).toEqual(before)
  expect(state().settings.actions.at(-1)).toMatchObject({ label: '人物对话', instruction: '保留口音' })
  expect((screen.getByText('对话优化 · 已添加') as HTMLButtonElement).disabled).toBe(true)
})

it('切换与关闭标签都按最新全局设置恢复各自的上下文', () => {
  const doc = seedWriting()
  const other = makeDoc('另一篇')
  useApp.setState({ tabIds: [doc.id, other.id], parkedTabs: { [other.id]: {
    doc: other, activeParagraphId: other.paragraphs[0].id, contextCards: [], autoExcluded: [],
    history: state().history, outline: state().outline,
  } } })
  state().addNoteToContext('只给第一篇', '视角', 'requirement')
  state().switchTab(other.id)
  expect(state().contextCards).toEqual([])
  state().updateSettings({ smartWindow: normalizeSmartWindow({ enabled: true, before: 2 }) })
  state().closeTab(other.id)
  expect(state().doc?.id).toBe(doc.id)
  expect(state().contextCards[0]).toMatchObject({ id: 'auto-2', excerptChars: 2 })
  expect(state().contextCards.at(-1)?.text).toBe('只给第一篇')
})

it('只编辑笔记类别也会更新，完整备份保留笔记分类与智能窗口配置', async () => {
  const doc = seedWriting()
  state().updateSettings({ smartWindow: normalizeSmartWindow({ enabled: true, before: 740, stopAtChapter: false }) })
  state().openSheet('context')
  render(<ContextSheet />)
  fireEvent.change(screen.getByLabelText('笔记分类'), { target: { value: 'character' } })
  fireEvent.change(screen.getByPlaceholderText(/背景设定/), { target: { value: '保持第一人称' } })
  fireEvent.click(screen.getByText('加为上下文'))
  const note = screen.getByRole('button', { name: /保持第一人称，已启用/ })
  expect(within(note).getByText('人物设定')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('编辑「保持第一人称」'))
  fireEvent.change(screen.getByLabelText('编辑笔记分类'), { target: { value: 'requirement' } })
  fireEvent.click(screen.getByText('保存'))
  const cards = state().contextCards.filter((c) => c.kind === 'note')
  expect(cards[0].category).toBe('requirement')
  const backup = buildLibraryBackup({ settings: state().settings, docs: [{ doc, outline: state().outline,
    context: { version: 1, cards, autoExcluded: [] } }] })
  const parsed = parseLibraryBackup(serializeLibraryBackup(backup))
  if (!parsed.ok) throw new Error('导入失败')
  expect(parsed.backup.docs[0].context.cards[0].category).toBe('requirement')
  expect(parsed.backup.settings?.smartWindow).toEqual(state().settings.smartWindow)
  await waitFor(async () => {
    expect((await loadDocContext(doc.id)).cards[0]?.category).toBe('requirement')
    expect((await loadSettings()).smartWindow).toEqual(state().settings.smartWindow)
  })
})
