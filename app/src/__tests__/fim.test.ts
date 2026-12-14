// ============================================================
// FIM 补全链路（store + ai）的集成测试。
// 纯函数在 scripts/test-lib.mjs 里测；这里验证「点了续写之后到底发了哪个接口、
// 发了什么字段、结果卡状态对不对」——这是用户唯一能直接感知的契约。
// ============================================================

import { clear, set } from 'idb-keyval'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ACTIONS } from '../lib/actions'
import { makeParagraph, newId } from '../lib/paragraphs'
import { DEFAULT_SETTINGS, loadSettings } from '../lib/storage'
import { useApp } from '../store'
import type { AiSettings, ContextCard, Doc } from '../types'
import { seedState } from './helpers'

function makeFimDoc(): { doc: Doc; cards: ContextCard[] } {
  const paragraphs = [
    makeParagraph('第一段正文。'),
    makeParagraph('第二段正文，紧挨目标。'),
    makeParagraph('目标段落，接着这里写。'),
    makeParagraph('后文段落，用来接缝。'),
  ]
  const doc: Doc = { id: newId(), title: 'FIM 测试文档', paragraphs, createdAt: Date.now(), updatedAt: Date.now() }
  const cards: ContextCard[] = [
    {
      id: 'c-p2',
      kind: 'paragraphs',
      label: '前文 · 第 2 段',
      paragraphIds: [paragraphs[1].id],
      source: 'auto',
      enabled: true,
    },
    {
      id: 'c-p4',
      kind: 'paragraphs',
      label: '后文 · 第 4 段',
      paragraphIds: [paragraphs[3].id],
      source: 'auto',
      enabled: true,
    },
  ]
  return { doc, cards }
}

function settingsWithFim(over: Partial<AiSettings> = {}): AiSettings {
  return {
    ...DEFAULT_SETTINGS,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-chat',
    actions: DEFAULT_ACTIONS.map((a) => ({ ...a })),
    fim: { enabled: true, endpoint: 'https://api.deepseek.com/beta/completions', model: 'deepseek-flash' },
    ...over,
  }
}

interface Call {
  url: string
  body: Record<string, unknown>
}

function stubFetch(handler: (url: string, init: RequestInit) => Response): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown> })
    return handler(String(url), init)
  })
  return calls
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function fimChunk(text: string): string {
  return `data: ${JSON.stringify({ object: 'text_completion', choices: [{ index: 0, text }] })}\n\n`
}

function chatChunk(content: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
}

describe('FIM 补全链路', () => {
  beforeEach(async () => {
    await clear()
    seedState()
  })

  it.each([true, false])('移除自动后文后续写请求不会从原文补回，FIM 开关 %s', async (enabled) => {
    const { doc, cards } = makeFimDoc()
    const settings = settingsWithFim()
    settings.fim.enabled = enabled
    seedState({ doc, activeParagraphId: doc.paragraphs[2].id, contextCards: cards, settings })
    useApp.getState().removeContextCard(cards[1].id)
    useApp.getState().rebuildAutoContext(2)
    const calls = stubFetch(() => sseResponse([enabled ? fimChunk('新句子') : chatChunk('新句子'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')
      expect(calls).toHaveLength(1)
      expect(JSON.stringify(calls[0].body)).not.toContain('后文段落，用来接缝')
      expect(JSON.stringify(calls[0].body)).toContain('目标段落，接着这里写')
      expect(useApp.getState().run?.status).toBe('done')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('启用 FIM 后，续写发到 FIM 端点，body 只有 prompt/suffix', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: settingsWithFim(),
    })
    const calls = stubFetch(() => sseResponse([fimChunk('新写的'), fimChunk('一句。'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')

      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://api.deepseek.com/beta/completions')
      expect(calls[0].body).not.toHaveProperty('messages')
      expect(calls[0].body.model).toBe('deepseek-flash')
      expect(String(calls[0].body.prompt)).toContain('第二段正文，紧挨目标。')
      expect(String(calls[0].body.prompt).endsWith('目标段落，接着这里写。')).toBe(true)
      expect(calls[0].body.suffix).toBe('后文段落，用来接缝。')

      const run = useApp.getState().run
      expect(run?.fim).toBe(true)
      expect(run?.status).toBe('done')
      expect(run?.text).toBe('新写的一句。')
      expect(run?.promptPreview).toContain('【FIM 前文】')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('FIM 结果强制插入新段，且不允许再切回「替换本段」', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: settingsWithFim(),
    })
    stubFetch(() => sseResponse([fimChunk('补全文字。'), 'data: [DONE]\n\n']))
    try {
      // 即使调用方传了 replace（例如从别的入口重试），FIM 也只能插入
      await useApp.getState().startRun('continue', { mode: 'replace' })
      expect(useApp.getState().run?.mode).toBe('append')

      useApp.getState().setRunMode('replace')
      expect(useApp.getState().run?.mode).toBe('append')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('走 FIM 但缺 API Key 时提示去设置，不发请求也不留下 run', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: settingsWithFim({ apiKey: '' }),
    })
    const calls = stubFetch(() => sseResponse([fimChunk('不该出现'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')
      expect(calls).toHaveLength(0)
      expect(useApp.getState().run).toBeNull()
      expect(useApp.getState().sheet).toBe('settings')
      expect(useApp.getState().toasts.some((t) => t.text.includes('Key'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('只配了 FIM 时点普通动作（润色）会被引导去补 baseURL，而不是发一个必然失败的请求', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: { ...settingsWithFim(), baseUrl: '', model: '' },
    })
    const calls = stubFetch(() => sseResponse([chatChunk('不该出现'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('polish')
      expect(calls).toHaveLength(0)
      expect(useApp.getState().run).toBeNull()
      expect(useApp.getState().sheet).toBe('settings')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('老版本设置（没有 fim 字段）读出来补成关闭状态，不会崩', async () => {
    // 升级前的设置对象里没有 fim；loadSettings 必须补默认值，否则设置页读到 undefined 直接崩
    await set('runbi:settings', { baseUrl: 'https://x.test/v1', apiKey: 'sk-x', model: 'm', actions: [] })
    const loaded = await loadSettings()
    expect(loaded.fim).toEqual({ enabled: false, endpoint: '', model: '' })
    expect(loaded.actions.length).toBeGreaterThan(0)
  })

  it('存储里的脏设置（null / 数字 / 负值）逐字段回退默认，不把设置页带崩', async () => {
    await set('runbi:settings', {
      baseUrl: null,
      apiKey: 123,
      model: { x: 1 },
      // null 不能被 Number() 转成 0（否则温度静默变成确定性采样）
      temperature: null,
      maxTokens: '5000',
      contextWindow: 0,
      systemPrompt: 42,
      actions: 'bad',
      fim: 'bad',
    })
    const loaded = await loadSettings()
    expect(loaded.baseUrl).toBe('')
    expect(loaded.apiKey).toBe('')
    expect(loaded.model).toBe('')
    expect(loaded.temperature).toBe(0.8)
    expect(loaded.maxTokens).toBe(2000)
    expect(loaded.contextWindow).toBe(32000)
    expect(loaded.systemPrompt).toBe('')
    expect(loaded.fim).toEqual({ enabled: false, endpoint: '', model: '' })
    expect(loaded.actions.length).toBeGreaterThan(0)
  })

  it('没启用 FIM 时，续写仍走 chat 接口并带 messages', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: settingsWithFim({ fim: { enabled: false, endpoint: '', model: '' } }),
    })
    const calls = stubFetch(() => sseResponse([chatChunk('普通续写'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')

      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
      expect(Array.isArray(calls[0].body.messages)).toBe(true)
      expect(useApp.getState().run?.fim).toBe(false)
      expect(useApp.getState().run?.text).toBe('普通续写')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('备注类上下文不发给 FIM，并在结果卡上如实提示', async () => {
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: [
        ...cards,
        { id: 'c-note', kind: 'note', label: '主角设定', text: '主角是女性，三十岁。', source: 'user', enabled: true },
      ],
      settings: settingsWithFim(),
    })
    const calls = stubFetch(() => sseResponse([fimChunk('接着写。'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')
      expect(String(calls[0].body.prompt)).not.toContain('主角是女性')
      expect(useApp.getState().run?.trimmed.some((t) => t.includes('备注'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('只配了 FIM 端点（没填聊天 baseURL）也能续写', async () => {
    // 用户可能只买了一个 FIM 网关：不能因为 baseURL 空着就把人拦在「先配置 AI 接口」上
    const { doc, cards } = makeFimDoc()
    seedState({
      doc,
      activeParagraphId: doc.paragraphs[2].id,
      contextCards: cards,
      settings: {
        ...settingsWithFim(),
        baseUrl: '',
        model: '',
        fim: { enabled: true, endpoint: 'http://127.0.0.1:5301/beta/completions', model: 'local-fim' },
      },
    })
    const calls = stubFetch(() => sseResponse([fimChunk('接着写。'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')
      expect(calls[0].url).toBe('http://127.0.0.1:5301/beta/completions')
      expect(calls[0].body.model).toBe('local-fim')
      expect(useApp.getState().run?.status).toBe('done')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('空文档没有前文时退回普通对话接口，并告知原因', async () => {
    const doc: Doc = {
      id: newId(),
      title: '空文档',
      paragraphs: [makeParagraph('')],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    seedState({ doc, activeParagraphId: doc.paragraphs[0].id, contextCards: [], settings: settingsWithFim() })
    const calls = stubFetch(() => sseResponse([chatChunk('第一句。'), 'data: [DONE]\n\n']))
    try {
      await useApp.getState().startRun('continue')

      expect(calls[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
      expect(useApp.getState().run?.fim).toBe(false)
      expect(useApp.getState().run?.trimmed.some((t) => t.includes('FIM 需要至少一段前文'))).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
