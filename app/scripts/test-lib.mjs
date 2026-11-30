#!/usr/bin/env node
// ============================================================
// lib 层纯逻辑测试。不需要任何构建工具：
// Node 24 原生支持直接 import .ts（类型擦除），所以直接 import 源码。
// 运行：npm run test:lib  （= node scripts/test-lib.mjs）
// ============================================================

import { estimateTokens, estimateTokensOfParagraphs } from '../src/lib/token.ts'
import {
  docTitleFromText,
  makeParagraph,
  newId,
  normalizeText,
  paragraphsFromText,
  splitIntoParagraphs,
} from '../src/lib/paragraphs.ts'
import { buildPrompt, estimateBudget } from '../src/lib/context.ts'
import { CUSTOM_ACTION, DEFAULT_ACTIONS, actionMeta, createAction, normalizeActions } from '../src/lib/actions.ts'
import {
  chatCompletionsUrl,
  normalizeBaseUrl,
  streamChat,
  testConnection,
} from '../src/lib/ai.ts'

// ---------------- 迷你测试框架 ----------------

const tests = []
let passed = 0
const failures = []

function test(name, fn) {
  tests.push({ name, fn })
}

function eq(actual, expected, msg = '') {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${msg}\n  期望: ${b}\n  实际: ${a}`)
}

function ok(cond, msg = '断言失败') {
  if (!cond) throw new Error(msg)
}

function includes(haystack, needle, msg = '') {
  if (typeof haystack !== 'string' || !haystack.includes(needle)) {
    throw new Error(`${msg}\n  期望包含: ${JSON.stringify(needle)}\n  实际: ${JSON.stringify(String(haystack).slice(0, 400))}`)
  }
}

function excludes(haystack, needle, msg = '') {
  if (typeof haystack === 'string' && haystack.includes(needle)) {
    throw new Error(`${msg}\n  期望不包含: ${JSON.stringify(needle)}`)
  }
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0
  let n = 0
  let i = 0
  while ((i = haystack.indexOf(needle, i)) >= 0) {
    n++
    i += needle.length
  }
  return n
}

// ---------------- 测试数据辅助 ----------------

const settings = (over = {}) => ({
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
  temperature: 0.8,
  maxTokens: 2000,
  contextWindow: 32000,
  ...over,
})

const para = (id, text) => ({ id, text })

const card = (over = {}) => ({
  id: over.id ?? 'card-1',
  kind: 'paragraphs',
  label: over.label ?? '前文 · 第 1 段',
  paragraphIds: over.paragraphIds,
  text: over.text,
  source: over.source ?? 'auto',
  enabled: over.enabled ?? true,
  ...over,
})

/** 生成 n 个"长上下文"用的段落 */
function longParagraphs(n, marker = '长') {
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(para(`p${i}`, `${marker}${i}：` + '这是一段用来占用上下文预算的较长文字。'.repeat(4)))
  }
  return out
}

// ============================================================
// token.ts
// ============================================================

test('token: 空文本与纯空白估算为 0', () => {
  eq(estimateTokens(''), 0)
  eq(estimateTokens('   \n\t  '), 0)
})

test('token: 中文按约 0.9 token/字估算（实测 o200k 为 1.13 字/token，取偏保守值）', () => {
  eq(estimateTokens('你好世界'), 4) // 4*0.9=3.6 → ceil 4
  ok(estimateTokens('你好，世界') >= 4 && estimateTokens('你好，世界') <= 6)
  const long = '这是一段中文。'.repeat(100) // 700 字符
  const t = estimateTokens(long)
  ok(t >= 560 && t <= 900, `700 个中文字符应落在 560~900 token，实际 ${t}`)
  // 与实测值（700 字 ≈ 619 token）的偏差不应超过 25%
  ok(Math.abs(t - 619) / 619 < 0.25, `与实测 619 偏差过大：${t}`)
})

test('token: 英文按约 4 字符/token 估算', () => {
  eq(estimateTokens('hello world'), 3)
  ok(estimateTokens('hello world') <= 4)
  ok(estimateTokens('Hello, world! This is a test.') <= 10)
})

test('token: 同样长度中文比英文贵', () => {
  const zh = '中文内容中文内容中文内容中文内容'
  const en = 'abcdefghijklmnopqrstuvwxyzabcdef'
  ok(estimateTokens(zh) > estimateTokens(en), '中文 token 应多于同长度英文')
})

test('token: 段落汇总等于逐段求和', () => {
  const paras = [para('a', '你好'), para('b', 'hello world'), para('c', '')]
  const expected = paras.reduce((n, p) => n + estimateTokens(p.text), 0)
  eq(estimateTokensOfParagraphs(paras), expected)
  eq(estimateTokensOfParagraphs([]), 0)
})

test('token: emoji / 生僻字不会算崩', () => {
  const t = estimateTokens('😀😀😀𠀀𠀀')
  ok(Number.isFinite(t) && t > 0 && t < 50, `实际 ${t}`)
})

// ============================================================
// paragraphs.ts
// ============================================================

test('paragraphs: newId 唯一且非空', () => {
  const seen = new Set()
  for (let i = 0; i < 500; i++) {
    const id = newId()
    ok(typeof id === 'string' && id.length >= 8, `id 太短: ${id}`)
    ok(!seen.has(id), `出现重复 id: ${id}`)
    seen.add(id)
  }
})

test('paragraphs: makeParagraph 默认空段、换行归一', () => {
  const p = makeParagraph()
  ok(p.id && p.text === '')
  const p2 = makeParagraph('第一行\r\n第二行\r第三行')
  eq(p2.text, '第一行\n第二行\n第三行')
})

test('paragraphs: normalizeText 处理 BOM / CRLF / 连续空行 / 行首尾空白', () => {
  const raw = '\uFEFF  第一段  \r\n\r\n\r\n\r\n第二段\t\r\n  \r\n第三段   '
  eq(normalizeText(raw), '第一段\n\n第二段\n\n第三段')
})

test('paragraphs: normalizeText 处理零宽字符与不换行空格', () => {
  eq(normalizeText('a\u200Bb\u00a0c'), 'ab c')
  eq(normalizeText(''), '')
})

test('paragraphs: normalizeText 处理 Word 软换行 / Unicode 行分隔符', () => {
  eq(normalizeText('第一行\u000b第二行'), '第一行\n第二行')
  eq(normalizeText('第一行\u2028第二行'), '第一行\n第二行')
  eq(normalizeText('第一行\u2029第二行'), '第一行\n第二行')
})

test('paragraphs: splitIntoParagraphs 无空行时一行一段', () => {
  eq(splitIntoParagraphs('第一行\n第二行\n第三行'), ['第一行', '第二行', '第三行'])
  eq(splitIntoParagraphs('a\n\n\nb'), ['a', 'b'])
  eq(splitIntoParagraphs('   \n  \n'), [])
})

test('paragraphs: splitIntoParagraphs 有空行时按空行分段且保留段内换行', () => {
  const raw = '第一段第一行\n第一段第二行\n\n第二段第一行\n\n\n第三段'
  eq(splitIntoParagraphs(raw), ['第一段第一行\n第一段第二行', '第二段第一行', '第三段'])
})

test('paragraphs: 超长无换行文本保持为一段（不按句号硬切）', () => {
  const long = '这是一句很长的文字。'.repeat(300)
  const out = splitIntoParagraphs(long)
  eq(out.length, 1)
  eq(out[0].length, long.length)
})

test('paragraphs: paragraphsFromText 处理真实脏数据', () => {
  const raw = '\uFEFF\r\n\r\n  第一段文字。  \r\n\r\n\r\n  第二段文字。\r\n'
  eq(paragraphsFromText(raw), ['第一段文字。', '第二段文字。'])
  eq(paragraphsFromText(''), [])
  eq(paragraphsFromText('   \r\n  \r\n'), [])
})

test('paragraphs: docTitleFromText 去掉 markdown 标题符号', () => {
  eq(docTitleFromText('# 我的标题\n正文内容', '兜底'), '我的标题')
  eq(docTitleFromText('### 三级标题 ##\n正文', '兜底'), '三级标题')
  eq(docTitleFromText('> 引用标题\n正文', '兜底'), '引用标题')
  eq(docTitleFromText('**加粗标题**\n正文', '兜底'), '加粗标题')
})

test('paragraphs: docTitleFromText 取第一行前 20 字', () => {
  const title = '这是一个超过二十个字符的标题用来测试截断行为'
  eq(docTitleFromText(`# ${title}\n正文`, '兜底'), title.slice(0, 20))
  // 短标题不截断
  eq(docTitleFromText('# 短标题\n正文', '兜底'), '短标题')
})

test('paragraphs: docTitleFromText 空文本 / 空标题回退', () => {
  eq(docTitleFromText('', '兜底标题'), '兜底标题')
  eq(docTitleFromText('   \n\n  ', '兜底标题'), '兜底标题')
  eq(docTitleFromText('#\n正文', '兜底标题'), '兜底标题')
})

// ============================================================
// context.ts
// ============================================================

function makePromptInput(over = {}) {
  const paragraphs = over.paragraphs ?? [
    para('p0', '第一段：前情提要。'),
    para('p1', '第二段：目标段落，需要润色。'),
    para('p2', '第三段：后文独有句子XYZ。'),
  ]
  return {
    actionId: 'polish',
    instruction: undefined,
    target: paragraphs[1],
    targetIndex: 1,
    paragraphs,
    contextCards: [],
    settings: settings(),
    ...over,
  }
}

test('context: messages 结构正确，system 要求只输出正文', () => {
  const built = buildPrompt(makePromptInput())
  eq(built.messages.length, 2)
  eq(built.messages[0].role, 'system')
  eq(built.messages[1].role, 'user')
  includes(built.messages[0].content, '只输出处理后的正文本身')
  includes(built.messages[0].content, '代码块')
  includes(built.messages[0].content, '不要输出任何解释')
  ok(built.promptTokens > 0, 'promptTokens 应大于 0')
  eq(built.trimmed, [])
})

test('context: 上下文卡和目标段落在 prompt 里', () => {
  const input = makePromptInput({
    contextCards: [
      card({ id: 'c1', label: '前文 · 第 1 段', paragraphIds: ['p0'], source: 'auto' }),
      card({ id: 'c2', kind: 'note', label: '写作要求', text: '保持口语化', source: 'user' }),
    ],
  })
  const built = buildPrompt(input)
  const user = built.messages[1].content
  includes(user, '第一段：前情提要。')
  includes(user, '保持口语化')
  includes(user, '第二段：目标段落，需要润色。')
  includes(user, '前文 · 第 1 段')
  includes(user, '写作要求')
  includes(built.promptPreview, '【System】')
  includes(built.promptPreview, '【User】')
  includes(built.promptPreview, '【任务】')
})

test('context: 润色任务文案正确', () => {
  const built = buildPrompt(makePromptInput({ actionId: 'polish' }))
  includes(built.messages[1].content, '润色【目标段落】')
  includes(built.messages[1].content, '保持原意')
  excludes(built.messages[1].content, '【后文】')
})

test('context: 续写明确要求不要重复已有内容，并带后文', () => {
  const paragraphs = [
    para('p0', '前文段落。'),
    para('p1', '目标段落：故事写到这里。'),
    para('p2', '后文独有句子XYZ。'),
  ]
  const built = buildPrompt(
    makePromptInput({
      actionId: 'continue',
      paragraphs,
      target: paragraphs[1],
      targetIndex: 1,
      contextCards: [card({ id: 'c-auto-p2', label: '后文 · 第 3 段', paragraphIds: ['p2'], source: 'auto' })],
    }),
  )
  const user = built.messages[1].content
  includes(user, '不要重复已有内容')
  includes(user, '【后文】')
  includes(user, '后文独有句子XYZ。')
  // 后文卡已被合并进【后文】段，不能重复出现两次
  eq(countOccurrences(built.promptPreview, '后文独有句子XYZ。'), 1, '后文内容不应重复')
  includes(built.messages[0].content, '续写规则')
  includes(built.messages[0].content, '直接接在已有文字的后面')
  includes(built.messages[0].content, '不要重复已有内容')
})

test('context: 改写带后文，后文卡同样去重', () => {
  const paragraphs = [para('p0', '前文。'), para('p1', '目标段落。'), para('p2', '后文独有句子XYZ。')]
  const built = buildPrompt(
    makePromptInput({
      actionId: 'rewrite',
      paragraphs,
      target: paragraphs[1],
      targetIndex: 1,
      contextCards: [card({ id: 'c-auto-p2', label: '后文 · 第 3 段', paragraphIds: ['p2'], source: 'auto' })],
    }),
  )
  includes(built.messages[1].content, '改写【目标段落】')
  includes(built.messages[1].content, '【后文】')
  eq(countOccurrences(built.promptPreview, '后文独有句子XYZ。'), 1)
})

test('context: 自定义指令进入 prompt', () => {
  const built = buildPrompt(makePromptInput({ actionId: 'custom', instruction: '改成第一人称' }))
  includes(built.messages[1].content, '改成第一人称')
  includes(built.messages[1].content, '自定义要求')
})

test('context: 续写空目标段不崩，仍能组装', () => {
  const paragraphs = [para('p0', '前文。'), para('p1', '')]
  const built = buildPrompt(
    makePromptInput({ actionId: 'continue', paragraphs, target: paragraphs[1], targetIndex: 1 }),
  )
  ok(built.promptTokens > 0)
  includes(built.messages[1].content, '空')
})

test('context: 禁用的上下文卡被忽略', () => {
  const built = buildPrompt(
    makePromptInput({
      contextCards: [
        card({ id: 'on', label: '启用的卡', paragraphIds: ['p0'], enabled: true }),
        card({ id: 'off', label: '禁用的卡', paragraphIds: ['p0'], enabled: false }),
      ],
    }),
  )
  includes(built.messages[1].content, '启用的卡')
  excludes(built.messages[1].content, '禁用的卡')
})

test('context: 未超预算时不裁剪', () => {
  const paragraphs = longParagraphs(3, '普')
  const built = buildPrompt(
    makePromptInput({
      paragraphs,
      target: paragraphs[1],
      targetIndex: 1,
      contextCards: [
        card({ id: 'a1', label: '卡A', paragraphIds: ['p0'], source: 'auto' }),
        card({ id: 'a2', label: '卡B', paragraphIds: ['p2'], source: 'auto' }),
      ],
      settings: settings({ contextWindow: 32000, maxTokens: 2000 }),
    }),
  )
  eq(built.trimmed, [])
  includes(built.messages[1].content, '卡A')
  includes(built.messages[1].content, '卡B')
})

test('context: 超预算时先裁 auto 卡再裁 user 卡', () => {
  const paragraphs = longParagraphs(9, '超')
  const cards = [
    card({ id: 'auto-1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' }),
    card({ id: 'auto-2', label: '自动卡2', paragraphIds: ['p1'], source: 'auto' }),
    card({ id: 'auto-3', label: '自动卡3', paragraphIds: ['p3'], source: 'auto' }),
    card({ id: 'user-1', label: '用户卡1', paragraphIds: ['p7'], source: 'user' }),
    card({ id: 'user-2', label: '用户卡2', paragraphIds: ['p8'], source: 'user' }),
  ]
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[4],
    targetIndex: 4,
    contextCards: cards,
    settings: settings({ contextWindow: 700, maxTokens: 100 }),
  })
  const built = buildPrompt(input)
  ok(built.trimmed.length > 0, '应当发生裁剪')
  ok(built.promptTokens <= 600, `裁剪后不应超过可用预算 600，实际 ${built.promptTokens}`)
  // trimmed 要能让人看懂裁了什么
  for (const line of built.trimmed) ok(typeof line === 'string' && line.length > 0)
  // 顺序约束：只要有用户卡被裁，所有 auto 卡必须已经先被裁掉
  const autoTrimmed = built.trimmed.filter((t) => t.includes('自动加入的上下文')).length
  const userTrimmed = built.trimmed.filter((t) => t.includes('你添加的上下文')).length
  if (userTrimmed > 0) eq(autoTrimmed, 3, 'user 卡被裁前应先裁掉全部 auto 卡')
  // 被裁掉的卡不能还留在 prompt 里
  for (const c of cards) {
    const marker = paragraphs.find((p) => c.paragraphIds.includes(p.id)).text
    const label = c.label
    const removed = built.trimmed.some((t) => t.includes(label))
    if (!removed) includes(built.promptPreview, marker, `未裁掉的卡 ${label} 内容应保留`)
    else excludes(built.promptPreview, marker, `已裁掉的卡 ${label} 内容不应出现`)
  }
})

test('context: 极端小预算下也不会崩（目标段保留）', () => {
  const paragraphs = longParagraphs(5, '小')
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[2],
    targetIndex: 2,
    contextCards: [
      card({ id: 'a1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' }),
      card({ id: 'u1', label: '用户卡1', paragraphIds: ['p1'], source: 'user' }),
    ],
    settings: settings({ contextWindow: 300, maxTokens: 200 }),
  })
  const built = buildPrompt(input)
  ok(built.promptTokens > 0)
  includes(built.messages[1].content, paragraphs[2].text)
  ok(built.trimmed.some((t) => t.includes('目标段落本身较长')), '应提示目标段落本身过长')
})

test('context: promptTokens 与 messages 内容一致', () => {
  const built = buildPrompt(makePromptInput())
  const expected = estimateTokens(built.messages[0].content) + estimateTokens(built.messages[1].content) + 8
  eq(built.promptTokens, expected)
})

test('context: estimateBudget 的 total 是可用预算（窗口-预留输出），used 是未裁剪需求', () => {
  const paragraphs = longParagraphs(6, '预')
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[2],
    targetIndex: 2,
    contextCards: [card({ id: 'a1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' })],
    settings: settings({ contextWindow: 1000, maxTokens: 100 }),
  })
  const budget = estimateBudget(input)
  ok(budget.used > 0, 'used 应大于 0')
  // total 与 buildPrompt 的真实裁剪阈值一致：contextWindow(1000) - maxTokens(100) = 900
  eq(budget.total, 900)
  ok(Math.abs(budget.ratio - budget.used / 900) < 1e-9, 'ratio 应等于 used/total')
  ok(budget.segments.context > 0, 'context 段应有值')
  ok(budget.segments.target > 0, 'target 段应有值')
  // used 是原始需求，允许超过 total
  const built = buildPrompt(input)
  ok(built.promptTokens <= 900, 'buildPrompt 应裁到可用预算内（=total）')
  ok(budget.used >= built.promptTokens, '原始需求应不小于裁剪后的 token')
})

test('context: 小窗口时 ratio 可以超过 1，供 UI 显示超预算', () => {
  const paragraphs = longParagraphs(8, '爆')
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[3],
    targetIndex: 3,
    contextCards: [
      card({ id: 'a1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' }),
      card({ id: 'a2', label: '自动卡2', paragraphIds: ['p1'], source: 'auto' }),
    ],
    settings: settings({ contextWindow: 200, maxTokens: 50 }),
  })
  const budget = estimateBudget(input)
  ok(budget.ratio > 1, `应超过 1，实际 ${budget.ratio}`)
})

test('context: estimateBudget 两个分段之和等于总用量', () => {
  const paragraphs = longParagraphs(6, '分')
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[2],
    targetIndex: 2,
    contextCards: [card({ id: 'a1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' })],
    settings: settings({ contextWindow: 1000, maxTokens: 100 }),
  })
  const budget = estimateBudget(input)
  // 分段条是给人看用量的，两段加起来必须等于总量，否则 UI 会低估实际消耗
  eq(budget.segments.context + budget.segments.target, budget.used)
})

test('context: maxTokens 大于窗口时可用预算不会超过窗口', () => {
  // window 1000、maxTokens 5000：total - reserve 是负数，不能被 MIN_USABLE 抬到超过窗口
  const budget = estimateBudget(
    makePromptInput({ settings: settings({ contextWindow: 1000, maxTokens: 5000 }) }),
  )
  ok(budget.total > 0, '可用预算应大于 0')
  ok(budget.total <= 1000, `可用预算不应超过窗口 1000，实际 ${budget.total}`)
})

test('context: 窗口极小时可用预算被窗口钳住', () => {
  const budget = estimateBudget(makePromptInput({ settings: settings({ contextWindow: 100, maxTokens: 50 }) }))
  eq(budget.total, 100)
})

test('context: 自动卡按「离目标越远越先裁」的顺序裁剪', () => {
  const paragraphs = longParagraphs(9, '远')
  const built = buildPrompt(
    makePromptInput({
      paragraphs,
      target: paragraphs[4],
      targetIndex: 4,
      contextCards: [
        card({ id: 'near', label: '近卡', paragraphIds: ['p3'], source: 'auto' }),
        card({ id: 'far', label: '远卡', paragraphIds: ['p0'], source: 'auto' }),
      ],
      settings: settings({ contextWindow: 400, maxTokens: 100 }),
    }),
  )
  ok(built.trimmed.length > 0, '应当发生裁剪')
  const idxFar = built.trimmed.findIndex((t) => t.includes('远卡'))
  const idxNear = built.trimmed.findIndex((t) => t.includes('近卡'))
  ok(idxFar >= 0, `离目标更远的卡应先被裁，实际裁剪: ${JSON.stringify(built.trimmed)}`)
  if (idxNear >= 0) ok(idxFar < idxNear, '更远的卡必须排在更近的卡前面被裁')
})

test('context: 后文截断后不超过 FOLLOW_MAX_CHARS（800 字符）', () => {
  const long = '后'.repeat(2000)
  const paragraphs = [para('p0', '目标段落。'), para('p1', long), para('p2', long)]
  const built = buildPrompt(
    makePromptInput({ actionId: 'rewrite', paragraphs, target: paragraphs[0], targetIndex: 0 }),
  )
  const raw = built.messages[1].content
  includes(raw, '【后文】', 'prompt 里应该带后文分段')
  const section = raw.split('【后文】')[1]
  const body = section.slice(section.indexOf('\n') + 1)
  const len = Array.from(body).length
  ok(len > 0, '应当带上后文')
  ok(len <= 800, `后文不应超过 800 字符，实际 ${len}`)
})

// ============================================================
// ai.ts
// ============================================================

test('ai: normalizeBaseUrl 补协议 / 去空白引号 / 去末尾斜杠', () => {
  eq(normalizeBaseUrl(''), '')
  eq(normalizeBaseUrl('   '), '')
  eq(normalizeBaseUrl('api.deepseek.com/v1'), 'https://api.deepseek.com/v1')
  eq(normalizeBaseUrl('  https://api.deepseek.com/v1/  '), 'https://api.deepseek.com/v1')
  eq(normalizeBaseUrl('"https://api.openai.com/v1"'), 'https://api.openai.com/v1')
  eq(normalizeBaseUrl('https://api.x.com/v1///'), 'https://api.x.com/v1')
  eq(normalizeBaseUrl('http://localhost:8000/v1'), 'http://localhost:8000/v1')
})

test('ai: normalizeBaseUrl 去掉误粘贴的 /chat/completions', () => {
  eq(normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions'), 'https://api.deepseek.com/v1')
  eq(normalizeBaseUrl('https://api.deepseek.com/chat/completions/'), 'https://api.deepseek.com')
})

test('ai: chatCompletionsUrl 拼接', () => {
  eq(chatCompletionsUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions')
  eq(chatCompletionsUrl('api.deepseek.com'), 'https://api.deepseek.com/chat/completions')
  eq(chatCompletionsUrl(''), '')
})

test('ai: chatCompletionsUrl 保留 baseURL 上的查询串（Azure 风格）', () => {
  // 字符串直接相加会拼成 `...?api-version=2024-02-01/chat/completions`，是非法地址
  eq(
    chatCompletionsUrl('https://x.openai.azure.com/openai/deployments/y?api-version=2024-02-01'),
    'https://x.openai.azure.com/openai/deployments/y/chat/completions?api-version=2024-02-01',
  )
})

// ---- fetch 打桩辅助 ----

const realFetch = globalThis.fetch

function stubFetch(handler) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return calls
}

function restoreFetch() {
  globalThis.fetch = realFetch
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sseResponse(chunks, contentType = 'text/event-stream') {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': contentType } })
}

function sseChunk(content) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
}

/** 跑一次 streamChat，返回收集到的回调事件 */
async function runStream(opts = {}) {
  const events = { deltas: [], done: null, errors: [], doneCalls: 0, errorCalls: 0 }
  await streamChat({
    settings: settings(),
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'user' },
    ],
    onDelta: (d) => events.deltas.push(d),
    onDone: (full) => {
      events.done = full
      events.doneCalls++
    },
    onError: (err) => {
      events.errors.push(err)
      events.errorCalls++
    },
    ...opts,
  })
  return events
}

test('ai: streamChat SSE 流式成功，请求头只有 Content-Type 和 Authorization', async () => {
  const calls = stubFetch(() => sseResponse([sseChunk('你'), sseChunk('好'), 'data: [DONE]\n\n']))
  try {
    const events = await runStream()
    eq(events.deltas, ['你', '好'])
    eq(events.done, '你好')
    eq(events.doneCalls, 1)
    eq(events.errorCalls, 0)
    eq(calls.length, 1)
    const { url, init } = calls[0]
    eq(url, 'https://api.deepseek.com/v1/chat/completions')
    eq(init.method, 'POST')
    // 关键：只能有两个头，多一个 X-* 都会让严格厂商的 CORS 预检失败
    eq(Object.keys(init.headers).sort(), ['Authorization', 'Content-Type'])
    eq(init.headers['Content-Type'], 'application/json')
    eq(init.headers.Authorization, 'Bearer sk-test')
    const body = JSON.parse(init.body)
    eq(body.model, 'deepseek-chat')
    eq(body.stream, true)
    eq(body.temperature, 0.8)
    eq(body.max_tokens, 2000)
    eq(body.messages.length, 2)
  } finally {
    restoreFetch()
  }
})

test('ai: SSE 数据被拆到多个 chunk 时仍能拼对', async () => {
  stubFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"cont',
      'ent":"跨块"}}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  )
  try {
    const events = await runStream()
    eq(events.done, '跨块')
    eq(events.errorCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('ai: SSE 使用 CRLF 换行也能解析', async () => {
  stubFetch(() =>
    sseResponse([`data: ${JSON.stringify({ choices: [{ delta: { content: 'CRLF' } }] })}\r\n\r\n`, 'data: [DONE]\r\n\r\n']),
  )
  try {
    const events = await runStream()
    eq(events.done, 'CRLF')
  } finally {
    restoreFetch()
  }
})

test('ai: 非流式 JSON 响应兜底取 message.content', async () => {
  stubFetch(() => jsonResponse({ choices: [{ message: { content: '整段结果' } }] }))
  try {
    const events = await runStream()
    eq(events.done, '整段结果')
    eq(events.deltas, [])
    eq(events.errorCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('ai: 401 / 403 分类为 auth', async () => {
  for (const status of [401, 403]) {
    stubFetch(() => jsonResponse({ error: { message: 'invalid api key' } }, status))
    try {
      const events = await runStream()
      eq(events.errors.length, 1)
      eq(events.errors[0].kind, 'auth')
      includes(events.errors[0].message, 'Key')
      eq(events.doneCalls, 0)
    } finally {
      restoreFetch()
    }
  }
})

test('ai: 404 分类为 notfound 且提示检查 baseURL', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'not found' } }, 404))
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'notfound')
    includes(events.errors[0].message, 'baseURL')
  } finally {
    restoreFetch()
  }
})

test('ai: 429 分类为 ratelimit', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'rate limit' } }, 429))
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'ratelimit')
  } finally {
    restoreFetch()
  }
})

test('ai: 5xx 分类为 server', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'boom' } }, 503))
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'server')
  } finally {
    restoreFetch()
  }
})

test('ai: 400 且响应提到 model 分类为 model', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'Model Not Exist: gpt-x' } }, 400))
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'model')
    includes(events.errors[0].message, '模型名')
  } finally {
    restoreFetch()
  }
})

test('ai: 400 其它情况给出参数提示', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'invalid temperature' } }, 400))
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, '400')
  } finally {
    restoreFetch()
  }
})

test('ai: fetch 抛 TypeError 分类为 cors，并提示换厂商/中转', async () => {
  stubFetch(() => {
    throw new TypeError('Failed to fetch')
  })
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'cors')
    includes(events.errors[0].message, 'CORS')
    includes(events.errors[0].message, '中转')
    includes(events.errors[0].detail, 'Failed to fetch')
  } finally {
    restoreFetch()
  }
})

test('ai: AbortError 分类为 aborted', async () => {
  stubFetch(() => {
    throw new DOMException('The operation was aborted.', 'AbortError')
  })
  try {
    const events = await runStream()
    eq(events.errors[0].kind, 'aborted')
    eq(events.doneCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('ai: 流读到一半断开分类为 network（不是 cors）', async () => {
  stubFetch(() => {
    const encoder = new TextEncoder()
    let sent = false
    const stream = new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(encoder.encode(sseChunk('半')))
          return
        }
        controller.error(new TypeError('terminated'))
      },
    })
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
  try {
    const events = await runStream()
    eq(events.deltas, ['半'])
    eq(events.errors[0].kind, 'network')
    includes(events.errors[0].message, '中断')
    eq(events.doneCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('ai: 没有 [DONE] 直接关流时也能正常结束', async () => {
  stubFetch(() => sseResponse([sseChunk('正常'), sseChunk('结束')]))
  try {
    const events = await runStream()
    eq(events.done, '正常结束')
    eq(events.errorCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('ai: 只有 reasoning_content 时给出换非推理模型的提示', async () => {
  stubFetch(() =>
    sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '思考中…' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]),
  )
  try {
    const events = await runStream()
    eq(events.errorCalls, 1)
    eq(events.errors[0].kind, 'parse')
    includes(events.errors[0].message, '思考')
    includes(events.errors[0].message, '非推理模型')
  } finally {
    restoreFetch()
  }
})

test('ai: 配置不全时不发请求，直接回调 onError', async () => {
  let called = false
  stubFetch(() => {
    called = true
    return jsonResponse({})
  })
  try {
    const events = await runStream({ settings: settings({ baseUrl: '' }) })
    eq(called, false, '配置不全不应发请求')
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, 'baseURL')

    const events2 = await runStream({ settings: settings({ apiKey: '  ' }) })
    eq(called, false)
    eq(events2.errors[0].kind, 'auth')

    const events3 = await runStream({ settings: settings({ model: '' }) })
    eq(called, false)
    eq(events3.errors[0].kind, 'model')
  } finally {
    restoreFetch()
  }
})

test('ai: testConnection 成功', async () => {
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: 'pong' } }] }))
  try {
    const res = await testConnection(settings())
    eq(res, { ok: true })
    eq(calls.length, 1)
    eq(Object.keys(calls[0].init.headers).sort(), ['Authorization', 'Content-Type'])
    const body = JSON.parse(calls[0].init.body)
    eq(body.stream, false)
    ok(body.max_tokens <= 32, '测试连接应尽量少花 token')
  } finally {
    restoreFetch()
  }
})

test('ai: testConnection 失败时返回分类后的错误', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'invalid api key' } }, 401))
  try {
    const res = await testConnection(settings())
    eq(res.ok, false)
    eq(res.error.kind, 'auth')
  } finally {
    restoreFetch()
  }

  stubFetch(() => {
    throw new TypeError('Failed to fetch')
  })
  try {
    const res = await testConnection(settings())
    eq(res.ok, false)
    eq(res.error.kind, 'cors')
  } finally {
    restoreFetch()
  }
})

test('ai: testConnection 配置缺失时不发请求', async () => {
  let called = false
  stubFetch(() => {
    called = true
    return jsonResponse({})
  })
  try {
    const res = await testConnection(settings({ baseUrl: '' }))
    eq(res.ok, false)
    eq(called, false)
  } finally {
    restoreFetch()
  }
})

test('ai: testConnection 响应体挂住时按超时失败，不会误报连接成功', async () => {
  // 服务端先回 200 响应头、再挂住 body：超时信号要到 body 读取阶段才触发
  const timeoutErr = new Error('The operation timed out.')
  timeoutErr.name = 'TimeoutError'
  stubFetch(() => ({
    ok: true,
    status: 200,
    text: async () => {
      throw timeoutErr
    },
  }))
  try {
    const res = await testConnection(settings())
    eq(res.ok, false)
    eq(res.error.kind, 'network')
    includes(res.error.message, '超时')
  } finally {
    restoreFetch()
  }
})

test('ai: SSE 流里的 error 载荷会透出真实原因', async () => {
  // 部分厂商先回 200，再在流里下发限流 / 余额不足 / 模型下线
  stubFetch(() =>
    sseResponse([
      'data: {"error":{"message":"余额不足","code":402,"type":"insufficient_quota"}}\n\n',
      'data: [DONE]\n\n',
    ]),
  )
  try {
    const events = await runStream()
    eq(events.doneCalls, 0)
    eq(events.errorCalls, 1)
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, '余额不足')
  } finally {
    restoreFetch()
  }
})

test('ai: 流出部分正文后报错，仍按错误处理而不是半截成功', async () => {
  // 厂商可能在流一半时因限流 / 审核中断下发 error：半截文本不能当成功结果给用户接受
  stubFetch(() =>
    sseResponse([sseChunk('有正文'), 'data: {"error":{"message":"流尾错误"}}\n\n', 'data: [DONE]\n\n']),
  )
  try {
    const events = await runStream()
    eq(events.doneCalls, 0)
    eq(events.errorCalls, 1)
    includes(events.errors[0].message, '流尾错误')
    eq(events.done, null, '不应把半截正文当成最终结果')
  } finally {
    restoreFetch()
  }
})

test('ai: testConnection 带超时信号，超时给出可操作提示', async () => {
  const calls = stubFetch(() => {
    const err = new Error('The operation timed out.')
    err.name = 'TimeoutError'
    throw err
  })
  try {
    const res = await testConnection(settings())
    // 没有 signal 的话，厂商不响应时设置页会一直转圈
    ok(calls[0].init.signal instanceof AbortSignal, 'testConnection 必须带 AbortSignal')
    eq(res.ok, false)
    eq(res.error.kind, 'network')
    includes(res.error.message, '超时')
  } finally {
    restoreFetch()
  }
})

// ============================================================
// actions.ts —— 用户可配置的动作与提示词
// ============================================================

test('actions: 默认五个动作都带按钮文字和提示词', () => {
  eq(
    DEFAULT_ACTIONS.map((a) => a.id),
    ['polish', 'rewrite', 'continue', 'expand', 'shorten'],
  )
  for (const a of DEFAULT_ACTIONS) {
    ok(a.label.trim().length > 0, `动作 ${a.id} 应有按钮文字`)
    ok(a.instruction.trim().length > 0, `动作 ${a.id} 应有提示词`)
  }
})

test('actions: 续写的行为标记来自元数据而不是硬编码', () => {
  const c = DEFAULT_ACTIONS.find((a) => a.id === 'continue')
  eq(c.allowEmptyTarget, true)
  eq(c.useFollowing, true)
  ok(Boolean(c.systemExtra && c.systemExtra.trim()), '续写应有附加系统规则')
})

test('actions: normalizeActions 对老数据 / 脏数据兜底', () => {
  // 老版本存下的动作没有 instruction 字段 → 回退到内置默认提示词
  const migrated = normalizeActions([{ id: 'polish', label: '润色' }])
  eq(migrated.length, 1)
  eq(migrated[0].instruction, DEFAULT_ACTIONS[0].instruction)
  // 不是数组 → 全部回到默认
  eq(normalizeActions(undefined).length, DEFAULT_ACTIONS.length)
  eq(normalizeActions('bad').length, DEFAULT_ACTIONS.length)
  // 空数组 / 条目全是脏数据 → 也要回退默认，否则 dock 一个动作都没有
  eq(normalizeActions([]).length, DEFAULT_ACTIONS.length)
  eq(normalizeActions([null, 'x']).length, DEFAULT_ACTIONS.length)
  // 脏条目丢掉，重复 id 只留第一个
  const messy = normalizeActions([
    null,
    42,
    { id: 'a1', label: 'A', instruction: 'x' },
    { id: 'a1', label: 'B', instruction: 'y' },
  ])
  eq(messy.length, 1)
  eq(messy[0].label, 'A')
})

test('actions: createAction 生成唯一 id', () => {
  const a = createAction()
  const b = createAction()
  ok(a.id.startsWith('act-'), `id 应以 act- 开头，实际 ${a.id}`)
  ok(a.id !== b.id, '两次生成不应相同')
})

test('actions: actionMeta 找不到时回退到安全定义', () => {
  const meta = actionMeta('deleted-action', DEFAULT_ACTIONS)
  eq(meta.id, 'deleted-action')
  eq(meta.defaultMode, 'replace')
  // 自定义动作即使不在列表里也要能取到
  eq(actionMeta('custom', []).label, CUSTOM_ACTION.label)
})

// ============================================================
// context.ts —— 动作提示词可被用户改写
// ============================================================

test('context: 用户改过的提示词会替代内置提示词', () => {
  const actions = DEFAULT_ACTIONS.map((a) =>
    a.id === 'polish' ? { ...a, instruction: '把【目标段落】改写成给客户看的正式语气。' } : a,
  )
  const built = buildPrompt(makePromptInput({ settings: settings({ actions }) }))
  includes(built.messages[1].content, '给客户看的正式语气')
  excludes(built.messages[1].content, '让句子更通顺')
})

test('context: 用户新增的动作能正常组装 prompt', () => {
  const actions = [
    ...DEFAULT_ACTIONS,
    { id: 'act-gw', label: '公文化', hint: '改成公文体', instruction: '把【目标段落】改写成公文体。', defaultMode: 'replace' },
  ]
  const built = buildPrompt(makePromptInput({ actionId: 'act-gw', settings: settings({ actions }) }))
  includes(built.messages[1].content, '改写成公文体')
})

test('context: 动作的附加系统规则会追加进 system 消息', () => {
  const actions = DEFAULT_ACTIONS.map((a) => (a.id === 'polish' ? { ...a, systemExtra: '只用短句。' } : a))
  const built = buildPrompt(makePromptInput({ settings: settings({ actions }) }))
  includes(built.messages[0].content, '只用短句。')
})

test('context: 提示词被清空时回退到按钮说明，不会发出空任务', () => {
  const actions = DEFAULT_ACTIONS.map((a) => (a.id === 'polish' ? { ...a, instruction: '' } : a))
  const built = buildPrompt(makePromptInput({ settings: settings({ actions }) }))
  includes(built.messages[1].content, '保持原意，改得更通顺准确')
})

test('context: 删掉所有动作后仍能组装（用安全兜底）', () => {
  const built = buildPrompt(makePromptInput({ settings: settings({ actions: [] }) }))
  ok(built.promptTokens > 0)
  includes(built.messages[1].content, '【任务】')
})

// ---------------- 执行 ----------------

for (const { name, fn } of tests) {
  try {
    await fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (e) {
    failures.push({ name, error: e })
    console.log(`  ✗ ${name}`)
    console.log(`      ${String(e?.message ?? e).split('\n').join('\n      ')}`)
  }
}

console.log('')
if (failures.length === 0) {
  console.log(`✅ lib 层测试全部通过（${passed} 项）`)
  process.exit(0)
} else {
  console.log(`❌ 失败 ${failures.length} 项 / 共 ${tests.length} 项`)
  for (const f of failures) console.log(`   - ${f.name}`)
  process.exit(1)
}
