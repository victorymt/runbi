#!/usr/bin/env node
// ============================================================
// lib 层纯逻辑测试。不需要任何构建工具：
// Node 24 原生支持直接 import .ts（类型擦除），所以直接 import 源码。
// 运行：npm run test:lib  （= node scripts/test-lib.mjs）
// ============================================================

import { throws } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MESSAGE_OVERHEAD_TOKENS, estimateTokens, estimateTokensOfParagraphs } from '../src/lib/token.ts'
import { diffStats, diffText, tokenizeForDiff } from '../src/lib/diff.ts'
import { exportFileName, formatDocExport } from '../src/lib/export.ts'
import { VERSION_NAME_MAX, VersionBackupError } from '../src/lib/versions.ts'
import {
  BACKUP_APP,
  BACKUP_MAX_PARAS_PER_DOC,
  BACKUP_MAX_PARAS_PER_VERSION,
  BACKUP_MAX_VERSION_PARAS,
  BACKUP_MAX_VERSIONS_PER_DOC,
  BACKUP_VERSION,
  backupFileName,
  buildLibraryBackup,
  mergeImportedSettings,
  parseLibraryBackup,
  resolveBackupImportEntries,
  serializeLibraryBackup,
  summarizeLibraryBackup,
} from '../src/lib/backup.ts'
import {
  FIND_DEBOUNCE_CHARS,
  FIND_DEBOUNCE_PARAS,
  escapeRegExp,
  findMatches,
  nearestMatchIndex,
  nextMatchIndexAfterReplace,
  replaceAllInParagraphs,
  replaceSingleMatch,
  shouldDebounceFind,
  stepMatchIndex,
} from '../src/lib/find.ts'
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/lib/storage.ts'
import { normalizeSmartWindow, smartNeighbors, SMART_BEFORE_LIMIT, SMART_AFTER_LIMIT } from '../src/lib/smart-window.ts'
import { requestChatOnce } from '../src/lib/chat-once.ts'
import { Readable } from 'node:stream'
import { createAiProxy, MAX_BODY_BYTES } from './ai-proxy.mjs'
import { hasAiProxy } from '../src/lib/ai-request.ts'
import { classifyHttpError } from '../src/lib/ai.ts'
import {
  docTitleFromText,
  insertParagraphAfter,
  isCaretAtBoundary,
  makeParagraph,
  moveParagraph,
  newId,
  normalizeText,
  paragraphsFromText,
  splitIntoParagraphs,
} from '../src/lib/paragraphs.ts'
import {
  FOLLOW_MAX_CHARS,
  FOLLOW_MAX_PARAS,
  MIN_USABLE_TOKENS,
  budgetOf,
  buildFimPrompt,
  buildPrompt,
  buildPromptPlan,
  estimateBudget,
} from '../src/lib/context.ts'
import {
  CUSTOM_ACTION,
  DEFAULT_ACTIONS,
  actionMeta,
  createAction,
  defaultActionOrder,
  dropIndex,
  isDefaultActionOrder,
  moveActionOrder,
  moveActionStep,
  normalizeActions,
} from '../src/lib/actions.ts'
import {
  chatCompletionsUrl,
  fimCompletionsUrl,
  normalizeBaseUrl,
  streamChat,
  streamFim,
  testConnection,
  testFimConnection,
} from '../src/lib/ai.ts'
import {
  OUTLINE_INPUT_MAX_CHARS,
  OUTLINE_PARA_MAX_CHARS,
  buildOutlineMessages,
  fitParagraphs,
  mapParagraphIndexes,
  nodesFromModelJson,
  extractOutline,
  outlineTokenBudget,
  OUTLINE_RESERVE_TOKENS,
} from '../src/lib/outline-extract.ts'
import { parseModelJson } from '../src/lib/model-json.ts'
import {
  buildOutlineCheckMessages,
  CHECK_RESERVE_TOKENS,
  checkOutlineDeviation,
  deviatingNodeIds,
  normalizeCheckPayload,
} from '../src/lib/outline-check.ts'
import {
  OUTLINE_MAX_LEVEL,
  clampLevel,
  OUTLINE_MAX_NODES,
  changeLevel,
  countWithDescendants,
  createOutlineNode,
  emptyOutline,
  indentOf,
  insertNode,
  isOutlineStale,
  mappedParagraphIds,
  moveNode,
  nodeSyncState,
  normalizeLevels,
  normalizeOutlineNodes,
  normalizeStoredOutline,
  orphanParagraphIds,
  outlineToText,
  removeNode,
  removeNodeKeepChildren,
  canChangeLevel,
  canReuseOutlineMarks,
  canReorder,
  siblingDropTarget,
  siblingRange,
  subtreeRange,
  sourceSignature,
  updateNode,
  outlineToContextText,
  paragraphRangeOf,
  rangeLabel,
  markNodeSynced,
  paragraphOutlineMarks,
  outlineCoverage,
  outlineChapterScope,
} from '../src/lib/outline.ts'
import {
  CONTEXT_WINDOW_DEFAULT,
  MAX_TOKENS_DEFAULT,
  MAX_TOKENS_MAX,
  MAX_TOKENS_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN,
} from '../src/lib/limits.ts'
import {
  AUTO_EXCLUDED_MAX,
  CARD_LABEL_MAX,
  emptyStoredContext,
  moveUserCard,
  normalizeStoredContext,
  pruneStoredContext,
  userCardsOf,
} from '../src/lib/context-cards.ts'
import {
  HISTORY_COALESCE_MS,
  HISTORY_LIMIT,
  emptyHistory,
  pushSnapshot,
  redoStep,
  shouldCoalesce,
  snapshotOf,
  undoStep,
} from '../src/lib/history.ts'
import {
  EMPTY_FIM,
  FIM_ENDPOINT_MAX,
  FIM_MAX_TOKENS,
  fimModelOf,
  fimReserveOf,
  isFimActive,
  normalizeFim,
  shouldUseFim,
} from '../src/lib/fim.ts'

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
  includes(user, '【前文】\n第一段：前情提要。')
  excludes(user, '前文 · 第 1 段')
  includes(user, '写作要求')
  includes(built.promptPreview, '【System】')
  includes(built.promptPreview, '【User】')
  includes(built.promptPreview, '【任务】')
})

test('outline: 节点覆盖的段落范围与标签', () => {
  const paragraphs = [olPara('p1', '甲'), olPara('p2', '乙'), olPara('p3', '丙'), olPara('p4', '丁')]
  // 连续一段
  const one = { ...olNode('第一章', 1), paragraphIds: ['p2'] }
  eq(paragraphRangeOf(one, paragraphs), { from: 2, to: 2, count: 1 })
  eq(rangeLabel(paragraphRangeOf(one, paragraphs)), '第 2 段')
  // 连续多段
  const span = { ...olNode('第二章', 1), paragraphIds: ['p2', 'p3', 'p4'] }
  eq(rangeLabel(paragraphRangeOf(span, paragraphs)), '第 2–4 段')
  // 不连续：count 少于 to-from+1，标签要说明「几处」
  const scattered = { ...olNode('第三章', 1), paragraphIds: ['p1', 'p3'] }
  eq(paragraphRangeOf(scattered, paragraphs), { from: 1, to: 3, count: 2 })
  eq(rangeLabel(paragraphRangeOf(scattered, paragraphs)), '第 1–3 段（2 处）')
  // 段落已被删：映射里只剩失效 id，视为没有范围
  eq(paragraphRangeOf({ ...olNode('第四章', 1), paragraphIds: ['gone'] }, paragraphs), null)
  eq(paragraphRangeOf({ ...olNode('第五章', 1), paragraphIds: [] }, paragraphs), null)
})

test('outline: 注入文本带层级编号，可按最大层截断', () => {
  const nodes = [
    olNode('第一章 深夜', 1),
    olNode('豆浆摊', 2),
    olNode('价钱', 3),
    olNode('老周的报纸', 2),
    olNode('第二章 末班车', 1),
    olNode('站台', 2),
  ]
  const full = outlineToContextText(nodes)
  eq(full.text.split('\n'), ['1 第一章 深夜', '  1.1 豆浆摊', '    1.1.1 价钱', '  1.2 老周的报纸', '2 第二章 末班车', '  2.1 站台'])
  eq(full.droppedLevels, [])

  // 砍到 2 层：三级条目消失，并如实报告省略了第 3 层
  const two = outlineToContextText(nodes, 2)
  eq(two.text.split('\n'), ['1 第一章 深夜', '  1.1 豆浆摊', '  1.2 老周的报纸', '2 第二章 末班车', '  2.1 站台'])
  eq(two.droppedLevels, [3])

  // 只有两层的大纲，砍到 2 层不受影响
  eq(outlineToContextText([olNode('甲', 1), olNode('乙', 2)], 2).droppedLevels, [])
  // 空大纲
  eq(outlineToContextText([]).text, '')
})

test('outline: 注入文本可选带上要点，不带正文', () => {
  const nodes = [{ ...olNode('第一章', 1), note: '交代场景' }]
  includes(outlineToContextText(nodes).text, '交代场景')
  excludes(outlineToContextText(nodes, 3, { includeNotes: false }).text, '交代场景')
})

test('context: 所有普通对话按原文顺序合并前后文，保留自然分段和唯一的目标', () => {
  const paragraphs = ['雨停了。', '他推开窗。', '“你听见了吗？”', '她把信折起来。', '“是火车。”', '两人望向站台。']
    .map((text, i) => para(`p${i}`, text))
  const contextCards = [
    card({ id: 'later', paragraphIds: ['p5', 'p4', 'p3'] }),
    card({ id: 'near', paragraphIds: ['p2'], source: 'user' }),
    card({ id: 'early', paragraphIds: ['p0', 'p1', 'p2'] }),
  ]
  for (const actionId of ['polish', 'rewrite', 'expand', 'shorten', 'continue', 'custom']) {
    const input = makePromptInput({ actionId, target: paragraphs[3], targetIndex: 0, paragraphs, contextCards })
    const result = buildPromptPlan(input)
    const user = result.messages[1].content
    includes(user, '【前文】\n雨停了。\n\n他推开窗。\n\n“你听见了吗？”\n\n【目标段落】\n她把信折起来。\n\n【后文】')
    ok(user.endsWith('\n“是火车。”\n\n两人望向站台。'))
    includes(user.split('【后文】')[1], '不要重写或重复后文')
    for (const p of paragraphs) eq(countOccurrences(user, p.text), 1)
    excludes(user, '[上下文')
    excludes(user, '第 1 段')
    excludes(user, '【参考资料】')
    includes(result.promptPreview, user)
    eq(estimateBudget(input).used, result.promptTokens)
    eq(estimateBudget(input).segments.target, estimateBudget({ ...input, contextCards: [] }).used)
  }
})

test('context: 缺口两侧的远处资料按卡片顺序单列，备注和大纲独立，重复引用只发一次', () => {
  const paragraphs = ['远处甲', '停用甲', '附近甲', '正文目标', '附近乙', '未选乙', '远处乙'].map((t, i) => para(`p${i}`, t))
  const input = makePromptInput({
    paragraphs, target: paragraphs[3], targetIndex: 3,
    contextCards: [
      card({ id: 'o1', kind: 'outline', label: '大纲', source: 'user' }),
      card({ id: 'b', label: '地点', paragraphIds: ['p6', 'p3', 'p4'], source: 'user' }),
      card({ id: 'a', label: '人物', paragraphIds: ['p0', 'p2', 'p6'], source: 'user' }),
      card({ id: 'off', enabled: false, paragraphIds: ['p1'] }),
      card({ id: 'n', kind: 'note', label: '写作要求', text: '保持口语化', source: 'user' }),
    ],
    outlineNodes: [olNode('第一章 深夜', 1), olNode('豆浆摊', 2)],
  })
  const user = buildPrompt(input).messages[1].content
  const order = ['【任务】', '【备注】', '保持口语化', '【大纲】', '1 第一章 深夜', '  1.1 豆浆摊', '【参考资料】',
    '[地点]\n远处乙', '[人物]\n远处甲', '【前文】\n附近甲', '【目标段落】\n正文目标', '【后文】', '附近乙']
  let last = -1
  for (const section of order) {
    const pos = user.indexOf(section)
    ok(pos > last, `缺少区块或顺序错误：${section}`)
    last = pos
  }
  for (const [i, p] of paragraphs.entries()) eq(countOccurrences(user, p.text), [1, 5].includes(i) ? 0 : 1)
})

test('context: 空大纲自动跳过，不发空的【大纲】段', () => {
  const input = makePromptInput({
    contextCards: [card({ id: 'o1', kind: 'outline', label: '大纲', source: 'user' })],
    outlineNodes: [],
  })
  const built = buildPrompt(input)
  excludes(built.messages[1].content, '【大纲】')
  eq(built.trimmed, [])
})

test('context: 超预算时从最深层砍大纲，并说明省略了第几层', () => {
  const many = []
  for (let i = 1; i <= 12; i++) {
    many.push(olNode(`第 ${i} 章 标题写得长一点占更多 token`, 1))
    many.push(olNode(`第 ${i} 节的标题也写长一些`, 2))
    many.push(olNode(`第 ${i} 条的标题同样很长很占地方`, 3))
  }
  const input = makePromptInput({
    contextCards: [
      card({ id: 'o1', kind: 'outline', label: '大纲', source: 'user' }),
      card({ id: 'n1', kind: 'note', label: '写作要求', text: '保持口语化', source: 'user' }),
    ],
    outlineNodes: many,
  })
  // 用只含第一层时的实际用量给定预算，提示词精简后仍能验证逐层裁剪。
  const top = estimateBudget({ ...input, outlineNodes: many.filter((n) => n.level === 1) })
  input.settings = settings({ contextWindow: top.used + 100, maxTokens: 100 })
  const built = buildPrompt(input)
  const user = built.messages[1].content
  // 砍掉的是最深那层，不是随机丢条目
  eq(built.delivery.get('o1').kind, 'reduced')
  includes(user, '第 1 章')
  ok(built.trimmed.some((t) => t.includes('第 3 层')), '应说明省略了第 3 层')
  // 第 3、2 层的条目必须从注入文本里消失，否则「按层裁剪」等于没做
  excludes(user, '同样很长很占地方')
  excludes(user, '节的标题也写长一些')
  includes(user, '【大纲】')
  // 删层优先于驱逐卡片：备注卡必须还在（砍一层结构的损失比整张卡被丢小得多）。
  // 同时用 trimmed 断言行为，避免只靠 token 边界兜住这个意图。
  includes(user, '保持口语化')
  ok(!built.trimmed.some((t) => t.includes('写作要求')), '删层应优先于驱逐卡片')
})

test('fim: 大纲不会被注入，并明确提示原因', () => {
  const input = makePromptInput({
    contextCards: [card({ id: 'o1', kind: 'outline', label: '大纲', source: 'user' })],
    outlineNodes: [olNode('第一章 深夜', 1)],
    settings: fimSettings(),
    actionId: 'continue',
  })
  const fim = buildFimPrompt(input)
  excludes(fim.prompt, '第一章 深夜')
  const msg = fim.trimmed.find((t) => t.includes('大纲')) ?? ''
  ok(msg, '应提示 FIM 不发送大纲')
  // 必须是「大纲专属」的那句，不能退化成通用的「已省略上下文」——后者会让用户
  // 以为大纲只是被裁掉了，实际是 FIM 根本没有指令位可用
  includes(msg, '没有指令位')
  excludes(msg, '已省略上下文')
})

test('context-cards: 大纲卡只存引用，清洗后仍然保留', () => {
  // 大纲卡没有 paragraphIds / text，若按「段落卡必须有引用」的规则清洗会被整张丢掉，
  // 表现为「加入大纲 → 刷新后卡片消失」
  const stored = normalizeStoredContext({
    version: 1,
    cards: [
      { id: 'ol', kind: 'outline', source: 'user', enabled: true },
      { id: 'ol2', kind: 'outline', label: '全篇结构', source: 'user', enabled: false },
    ],
    autoExcluded: [],
  })
  eq(stored.cards.length, 2)
  eq(stored.cards[0].kind, 'outline')
  eq(stored.cards[0].label, '大纲')
  eq(stored.cards[1].label, '全篇结构')
  eq(stored.cards[1].enabled, false)
})

test('context-cards: prune 不能把大纲卡裁掉（它没有段落引用可裁）', () => {
  // 打开文档时会走 pruneStoredContext：只保留 still-exists 的段落引用。
  // 大纲卡没有任何 paragraphIds，若按「段落卡必须有引用」处理会被丢掉，
  // 表现为「加入大纲 → 刷新后卡片消失」。
  const ctx = {
    version: 1,
    cards: [
      { id: 'ol', kind: 'outline', label: '大纲', source: 'user', enabled: true },
      { id: 'p1', kind: 'paragraphs', label: '段落', paragraphIds: ['gone'], source: 'user', enabled: true },
      { id: 'p2', kind: 'paragraphs', label: '段落', paragraphIds: ['p0'], source: 'user', enabled: true },
      { id: 'n1', kind: 'note', label: '备注', text: '设定', source: 'user', enabled: true },
    ],
    autoExcluded: [],
  }
  const pruned = pruneStoredContext(ctx, (id) => id === 'p0')
  eq(pruned.cards.map((c) => c.id), ['ol', 'p2', 'n1'])
})

test('context: 预算分段把大纲算进「上下文」而不是「目标段落」', () => {
  const paragraphs = [para('p0', '前情。'), para('p1', '目标段。')]
  const base = {
    actionId: 'polish',
    target: paragraphs[1],
    targetIndex: 1,
    paragraphs,
    settings: settings(),
  }
  const without = estimateBudget({ ...base, contextCards: [] })
  const withOutline = estimateBudget({
    ...base,
    contextCards: [card({ id: 'o1', kind: 'outline', label: '大纲', source: 'user' })],
    outlineNodes: [olNode('第一章', 1), olNode('第一节', 2), olNode('第二条', 3)],
  })
  // 加了大纲：总用量变大
  ok(withOutline.used > without.used, '大纲应计入用量')
  // 增量必须落在 context 段，target 段不该被大纲撑大
  ok(withOutline.segments.context > without.segments.context, '大纲 token 应计入 context 段')
  // target 段不该被大纲撑大（token 估算按 ceil 取整，允许几 token 误差）
  ok(
    Math.abs(withOutline.segments.target - without.segments.target) <= 8,
    `大纲不该计入 target 段（差 ${withOutline.segments.target - without.segments.target}）`,
  )
  // 两段之和恒等于 used，否则分段条会误导
  eq(withOutline.segments.context + withOutline.segments.target, withOutline.used)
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
        card({ id: 'off', label: '禁用的卡', paragraphIds: ['p2'], enabled: false }),
      ],
    }),
  )
  includes(built.messages[1].content, '第一段：前情提要。')
  excludes(built.messages[1].content, '后文独有句子XYZ')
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
  includes(built.messages[1].content, paragraphs[0].text)
  includes(built.messages[1].content, paragraphs[2].text)
})

test('context: 超预算时优先省略自动参考资料，再省略手动参考资料', () => {
  const paragraphs = longParagraphs(9, '超')
  const cards = [
    card({ id: 'auto-1', label: '自动卡1', paragraphIds: ['p0'], source: 'auto' }),
    card({ id: 'auto-2', label: '自动卡2', paragraphIds: ['p1'], source: 'auto' }),
    card({ id: 'auto-3', label: '自动卡3', paragraphIds: ['p2'], source: 'auto' }),
    card({ id: 'user-1', label: '用户卡1', paragraphIds: ['p7'], source: 'user' }),
    card({ id: 'user-2', label: '用户卡2', paragraphIds: ['p8'], source: 'user' }),
  ]
  const input = makePromptInput({
    paragraphs,
    target: paragraphs[4],
    targetIndex: 4,
    contextCards: cards,
    settings: settings({ contextWindow: 510, maxTokens: 100 }),
  })
  const built = buildPrompt(input)
  ok(built.trimmed.length > 0, '应当发生裁剪')
  ok(built.promptTokens <= 410, `裁剪后不应超过可用预算 410，实际 ${built.promptTokens}`)
  // trimmed 要能让人看懂裁了什么
  for (const line of built.trimmed) ok(typeof line === 'string' && line.length > 0)
  // 顺序约束：只要有用户卡被裁，所有 auto 卡必须已经先被裁掉
  const autoTrimmed = built.trimmed.filter((t) => t.includes('自动加入的上下文')).length
  const userTrimmed = built.trimmed.filter((t) => t.includes('你添加的上下文')).length
  ok(userTrimmed > 0)
  eq(autoTrimmed, 3, 'user 卡被裁前应先裁掉全部 auto 卡')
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
  const expected = estimateTokens(built.messages[0].content) + estimateTokens(built.messages[1].content) + MESSAGE_OVERHEAD_TOKENS * 2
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

test('context: 预算预留的 maxTokens 与请求体使用同一套边界', () => {
  // 上限：窗口 128000、maxTokens 64000 时，实际只发 32768，预算不该按 64000 预留
  const big = budgetOf(settings({ contextWindow: 128000, maxTokens: 64000 }))
  eq(big.usable, 128000 - MAX_TOKENS_MAX)
  // 下限：maxTokens 10 实际会发 64，预算也要按 64 预留
  const tiny = budgetOf(settings({ contextWindow: 4000, maxTokens: 10 }))
  eq(tiny.usable, 4000 - MAX_TOKENS_MIN)
  // 脏值 / 非正数：请求侧会回退成 DEFAULT（2000），预算也按同一默认值预留
  eq(budgetOf(settings({ contextWindow: 4000, maxTokens: 0 })).usable, 4000 - MAX_TOKENS_DEFAULT)
})

test('context: 普通对话的预算预留用 maxTokens，不套用 FIM 的 4096 上限', () => {
  const long = '字'.repeat(2000) // ≈1780 token
  const paragraphs = [para('p1', long), para('p2', '目标段落。')]
  const built = buildPrompt({
    actionId: 'polish',
    target: paragraphs[1],
    targetIndex: 1,
    paragraphs,
    contextCards: [card({ id: 'c1', label: '前文 · 第 1 段', paragraphIds: ['p1'] })],
    settings: settings({ contextWindow: 12000, maxTokens: 32000 }),
  })
  // 按 maxTokens 32000 预留 → usable 只剩 MIN_USABLE(256)，长上下文必须被裁；
  // 若误把 FIM 的 4096 预留套进来 → usable 7904，2000 字会整段塞进 prompt
  ok(built.trimmed.some((t) => t.includes('已省略')))
  excludes(built.promptPreview, '字字字')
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

test('context: 续写和改写只取已启用的后文，遇到缺口不把远处段落当作紧邻后文', () => {
  const paragraphs = [para('a', '起点'), para('b', '未选择段落'), para('c', '较远资料')]
  const input = makePromptInput({
    paragraphs, target: paragraphs[0], targetIndex: 0, actionId: 'continue',
    contextCards: [
      card({ id: 'off', paragraphIds: ['b'], enabled: false }),
      card({ id: 'far', label: '较远卡片', paragraphIds: ['c'] }),
    ],
  })
  for (const actionId of ['continue', 'rewrite']) {
    const chat = buildPrompt({ ...input, actionId })
    excludes(chat.promptPreview, '未选择段落')
    excludes(chat.promptPreview, '【后文】')
    includes(chat.promptPreview, '较远资料')
  }
  const fim = buildFimPrompt(input)
  eq(fim.suffix, '')
  includes(fim.trimmed.join(''), '较远卡片')
  excludes(fim.promptPreview, '较远资料')
})

test('context: 多段引用与目标、后文和其他卡片部分重合时只发一次，保留独有内容', () => {
  const paragraphs = [para('a', '原始材料'), para('b', '主题句'), para('c', '接缝句'), para('d', '附录句')]
  const input = makePromptInput({
    actionId: 'continue', paragraphs,
    contextCards: [
      card({ id: 'first', paragraphIds: ['b', 'c', 'a', 'a'] }),
      card({ id: 'other', paragraphIds: ['a', 'd'] }),
    ],
  })
  const chat = buildPrompt(input)
  for (const p of paragraphs) eq(countOccurrences(chat.messages[1].content, p.text), 1)
  includes(chat.messages[1].content, '【后文】')
  eq(estimateBudget(input).used, chat.promptTokens)
})

test('context: 单个相邻长段超预算时保留靠近目标的一端，完整保留目标段和手动备注', () => {
  const marker = { a: '临近上文', c: '临近下文' }
  const paragraphs = [
    para('a', '遥远开头' + '甲'.repeat(800) + marker.a),
    para('b', '完整目标'),
    para('c', marker.c + '乙'.repeat(800) + '遥远结尾'),
  ]
  for (const id of ['a', 'c']) {
    const input = makePromptInput({
      paragraphs, settings: settings({ contextWindow: 600, maxTokens: 100 }),
      contextCards: [
        card({ id: 'near', source: 'auto', paragraphIds: [id] }),
        card({ id: 'manual', source: 'user', kind: 'note', text: '请用第一人称写作' }),
      ],
    })
    const built = buildPrompt(input)
    includes(built.promptPreview, marker[id])
    const match = built.messages[1].content.match(/[甲乙]+/u)
    ok(match, '裁剪后应保留紧邻目标的正文')
    const retained = match[0].length + marker[id].length
    eq(built.delivery.get('near'), { kind: id === 'a' ? 'tail' : 'head', chars: retained })
    excludes(built.promptPreview, '遥远')
    includes(built.promptPreview, '完整目标')
    includes(built.promptPreview, '请用第一人称写作')
    includes(built.trimmed.join(''), '仅保留')
    ok(built.promptTokens <= 500)
    eq(estimateBudget(input).used > 500, true)
  }
})

test('context: 前后文同时过长时共享剩余预算，保留完整目标、备注和两侧原文', () => {
  const paragraphs = [
    para('a', '甲'.repeat(330)), para('b', '乙'.repeat(330)), para('c', '丙'.repeat(326) + '前文结尾'),
    para('t', '她把信折起来。'), para('d', '后文开头' + '丁'.repeat(756)),
  ]
  const contextCards = ['a', 'b', 'c', 'd'].map((id) => card({ id, paragraphIds: [id] }))
  contextCards.push(card({ id: 'note', kind: 'note', source: 'user', label: '写作要求', text: '保留信件的悬念。' }))
  for (const maxTokens of [200, 400]) {
    const input = makePromptInput({
      paragraphs, target: paragraphs[3], targetIndex: 3, actionId: 'rewrite', contextCards,
      settings: settings({ contextWindow: 1000, maxTokens }),
    })
    const result = buildPromptPlan(input)
    const user = result.messages[1].content
    for (const text of ['她把信折起来。', '保留信件的悬念。', '丙'.repeat(100) + '前文结尾', '后文开头' + '丁'.repeat(100)]) {
      includes(user, text)
    }
    excludes(user, '甲')
    const limit = 1000 - maxTokens
    // 两侧都是足够长的纯汉字，只允许分段取整和省略号留下少量余量。
    ok(result.promptTokens <= limit && result.promptTokens >= limit - 5)
    eq(result.trimmed.length, 2)
    eq(result.promptTokens, estimateTokens(result.messages[0].content) + estimateTokens(user) + MESSAGE_OVERHEAD_TOKENS * 2)
    includes(result.trimmed.join(''), '前文')
    includes(result.trimmed.join(''), '后文')
  }
})

test('context: 相邻正文过长时只移除放不下的远处自动资料', () => {
  const paragraphs = ['远处'.repeat(400), '较近参考', '未选段', '长'.repeat(900) + '结尾', '编辑目标', '开头' + '后'.repeat(400)]
    .map((text, i) => para(`p${i}`, text))
  const input = makePromptInput({
    paragraphs, target: paragraphs[4], targetIndex: 4,
    contextCards: [1, 0, 3, 5].map((i) => card({ id: `c${i}`, paragraphIds: [`p${i}`] })),
    settings: settings({ contextWindow: 1000, maxTokens: 400 }),
  })
  const result = buildPrompt(input)
  includes(result.promptPreview, '较近参考')
  excludes(result.promptPreview, '远处远处')
  includes(result.promptPreview, '结尾')
  includes(result.promptPreview, '开头')
  ok(result.promptTokens <= 600)
})

test('context: 只剩一级大纲仍超预算时优先保留备注和相邻正文', () => {
  const result = buildPrompt(makePromptInput({
    contextCards: [
      card({ id: 'outline', kind: 'outline', source: 'user' }),
      card({ id: 'n', kind: 'note', source: 'user', text: '保留悬念' }),
      card({ id: 'a', paragraphIds: ['p0', 'p2'] }),
    ],
    outlineNodes: Array.from({ length: 10 }, () => olNode('过长'.repeat(30), 1)),
    settings: settings({ contextWindow: 600, maxTokens: 100 }),
  }))
  includes(result.promptPreview, '保留悬念')
  includes(result.promptPreview, '第一段：前情提要。')
  includes(result.promptPreview, '第三段：后文独有句子XYZ。')
  excludes(result.promptPreview, '【大纲】')
  includes(result.trimmed.join(''), '大纲较长，已整体省略')
  ok(result.promptTokens <= 500)
})

test('context: 续写时长后文保留开头，不挤掉手动笔记', () => {
  const paragraphs = [para('t', '目标'), para('n', '开头衔接' + '后'.repeat(700) + '尾部资料')]
  const built = buildPrompt(makePromptInput({
    actionId: 'continue', paragraphs, target: paragraphs[0], targetIndex: 0,
    contextCards: [
      card({ id: 'after', paragraphIds: ['n'] }),
      card({ id: 'note', kind: 'note', source: 'user', text: '必须使用过去时' }),
    ],
    settings: settings({ contextWindow: 650, maxTokens: 100 }),
  }))
  includes(built.promptPreview, '必须使用过去时')
  includes(built.promptPreview, '开头衔接')
  excludes(built.promptPreview, '尾部资料')
  ok(built.promptTokens <= 550)
})

test('context: 后文截断后不超过 FOLLOW_MAX_CHARS（800 字符）', () => {
  const long = '后'.repeat(2000)
  const paragraphs = [para('p0', '目标段落。'), para('p1', long), para('p2', long)]
  const built = buildPrompt(
    makePromptInput({
      actionId: 'rewrite', paragraphs, target: paragraphs[0], targetIndex: 0,
      contextCards: [card({ paragraphIds: ['p1'] })],
    }),
  )
  const raw = built.messages[1].content
  includes(raw, '【后文】', 'prompt 里应该带后文分段')
  const section = raw.split('【后文】')[1]
  const body = section.slice(section.indexOf('\n') + 1)
  const len = Array.from(body).length
  ok(len > 0, '应当带上后文')
  ok(len <= 800, `后文不应超过 800 字符，实际 ${len}`)
  includes(built.trimmed.join(''), '后文过长')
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

test('ai: 中转覆盖聊天、FIM、连接测试及大纲，保留查询串和取消信号', async () => {
  const chat = 'https://x.test/v1/chat/completions?api-version=1'
  const fim = 'https://api.deepseek.com/beta/completions'
  const config = fimSettings({ useProxy: true, baseUrl: chat })
  const signal = new AbortController().signal
  const calls = stubFetch((url, init) => {
    const res = jsonResponse({ choices: [{ message: { content: '通过' } }] })
    if (JSON.parse(init.body).stream) {
      const chunk = init.headers['X-Runbi-Endpoint'] === fim ? fimSseChunk('补') : sseChunk('写')
      const stream = sseResponse([chunk, 'data: [DONE]\n\n'])
      stream.headers.set('X-Runbi-Proxy', 'upstream')
      return stream
    }
    res.headers.set('X-Runbi-Proxy', 'upstream')
    return res
  })
  try {
    eq((await testConnection(config)).ok, true)
    eq((await testFimConnection(config)).ok, true)
    eq((await runStream({ settings: config, signal })).deltas, ['写'])
    eq((await runFim({ settings: config, signal })).deltas, ['补'])
    const once = await requestChatOnce({ settings: config, messages: [], temperature: 0.2, label: '提取', timeoutMs: 1000 })
    eq(JSON.parse(calls[4].init.body).temperature, 0.2)
    eq(once.content, '通过')
    eq(calls.map(({ init }) => init.headers['X-Runbi-Endpoint']), [chat, fim, chat, fim, chat])
    ok(calls[2].init.signal === signal && calls[3].init.signal === signal)
    for (const { url, init } of calls) {
      eq(url, '/api/ai-proxy')
      eq(init.mode, 'same-origin')
      eq(init.redirect, 'error')
      eq(init.credentials, 'omit')
      eq(init.headers.Authorization, 'Bearer sk-test')
      eq(init.headers['Content-Type'], 'application/json')
    }
  } finally {
    restoreFetch()
  }
})

test('ai: 中转缺失或拒绝时不误报成功、不回退直连，上游 401 仍提示 Key', async () => {
  const config = fimSettings({ useProxy: true })
  const responses = [
    new Response('<html>SPA fallback</html>'),
    new Response(null, { status: 403, headers: { 'X-Runbi-Proxy': 'denied' } }),
    new Response(null, { status: 401, headers: { 'X-Runbi-Proxy': 'upstream' } }),
  ]
  const calls = stubFetch(() => responses.shift())
  try {
    includes((await testConnection(config)).error.message, '中转不可用')
    includes((await runFim({ settings: config })).errors[0].message, 'RUNBI_PROXY_ENDPOINTS')
    eq((await testFimConnection(config)).error.kind, 'auth')
    eq(calls.map(({ url }) => url), Array(3).fill('/api/ai-proxy'))
  } finally {
    restoreFetch()
  }
})

test('ai: 清理失败也保留中转错误，网络中断时大纲与聊天提示一致', async () => {
  const config = settings({ useProxy: true })
  const once = () => requestChatOnce({ settings: config, messages: [], temperature: 0.2, label: '提取', timeoutMs: 1000 })
  const response = new Response('failed', { status: 403, headers: { 'X-Runbi-Proxy': 'denied' } })
  // 持有 reader 锁，让 cancel() 拒绝，确认清理失败不会掩盖中转的拒绝原因。
  const reader = response.body.getReader()
  try {
    stubFetch(() => response)
    includes((await once()).error.message, 'RUNBI_PROXY_ENDPOINTS')
    stubFetch(() => { throw new TypeError('offline Bearer test-token') })
    const error = (await once()).error
    eq(error.detail, 'TypeError: offline Bearer ***')
    eq(error, (await testConnection(config)).error)
    for (const [status, message] of [['timeout', '超时'], ['too-large', '缩短上下文']]) {
      stubFetch(() => new Response(null, { headers: { 'X-Runbi-Proxy': status } }))
      includes((await once()).error.message, message)
    }
  } finally {
    reader.releaseLock()
    restoreFetch()
  }
})

test('ai: 探测中转不带用户信息，静态托管的首页及网络错误回退直连', async () => {
  const calls = stubFetch(() => new Response('<html>static</html>'))
  try {
    eq(await hasAiProxy(), false)
    eq(calls[0].url, '/api/ai-proxy')
    eq(calls[0].init.method, 'HEAD')
    eq(calls[0].init.credentials, 'omit')
    eq(calls[0].init.headers, undefined)
    eq(calls[0].init.body, undefined)
    stubFetch(() => { throw new TypeError('offline') })
    eq(await hasAiProxy(), false)
  } finally {
    restoreFetch()
  }
})

test('ai: 中转空闲超时允许空白配置，仍拒绝无效数值', () => {
  for (const value of ['', '  ', ' 1000 ']) {
    eq(typeof createAiProxy({ RUNBI_PROXY_IDLE_MS: value }), 'function')
  }
  for (const value of ['0', '-1', '1.5', 'no', '2147483648']) {
    throws(() => createAiProxy({ RUNBI_PROXY_IDLE_MS: value }), /RUNBI_PROXY_IDLE_MS/)
  }
})

test('ai: 公网 HTTPS 自定义端点免配置，连接复用已验证的解析结果，不转发站点 Cookie', async () => {
  const custom = 'http://127.0.0.1:5301/v1/chat/completions?api-version=1'
  const calls = []
  const publicIP = { address: '8.8.8.8', family: 4 }
  const resolve = async (host) => {
    if (host === 'unavailable.test') throw new Error('offline')
    if (host === 'invalid.test') return [{ address: 'invalid', family: 4 }]
    if (host === 'mixed.test') return [publicIP, { address: '10.0.0.2', family: 4 }]
    if (host === 'local.test') return [{ address: '192.168.1.1', family: 4 }]
    if (host === '127.0.0.1') return [{ address: host, family: 4 }]
    if (host.includes(':')) return [{ address: host, family: 6 }]
    return [publicIP]
  }
  const env = { RUNBI_PROXY_ENDPOINTS: custom, RUNBI_PROXY_IDLE_MS: '40700' }
  const proxy = createAiProxy(env, (url, options) => calls.push({ url: url.href, options }), resolve)
  async function send(endpoint, origin = 'https://editor.test', method = 'POST', chunks = [Buffer.from('{}')], headers = {}) {
    let status
    const req = Object.assign(Readable.from(chunks), {
      method, url: '/api/ai-proxy',
      headers: {
        origin, host: 'editor.test', cookie: 'site=value', 'content-type': 'application/json',
        authorization: 'Bearer test', 'x-runbi-endpoint': endpoint, ...headers,
      },
    })
    await proxy(req, { setHeader() {}, writeHead(code) { status = code }, end() {} })
    return status
  }
  eq(await send(undefined, undefined, 'HEAD'), 204)
  eq(await send(custom, 'https://different.test'), 403)
  eq(await send(custom, undefined, 'GET'), 405)
  // 仅查询串不同也不能沿用内网例外。
  eq(await send('http://127.0.0.1:5301/v1/chat/completions?api-version=12'), 403)
  eq(await send(custom, undefined, 'POST', [], { 'content-length': String(MAX_BODY_BYTES + 1) }), 413)
  const half = Buffer.alloc(MAX_BODY_BYTES / 2)
  eq(await send(custom, undefined, 'POST', [half, half, Buffer.from('!')]), 413)
  eq(await send('https://invalid.test/completions'), 403)
  eq(await send('https://unavailable.test/completions'), 502)
  eq(await send('https://example.test/not-a-completion'), 400)
  eq(await send('https://user@example.test/completions'), 400)
  eq(await send('http://example.test/completions'), 403)
  for (const host of ['127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', 'local.test', 'mixed.test']) {
    eq(await send(`https://${host}/v1/completions`), 403, host)
  }
  const endpoints = [custom, 'https://provider.test:8443/v1/chat/completions?api-version=1', 'https://another.test/beta/completions']
  for (const endpoint of endpoints) await send(endpoint)
  eq(calls.map(({ url }) => url), endpoints)
  for (const { options } of calls) {
    eq(options.timeout, 40700)
    eq(options.headers, { Authorization: 'Bearer test', 'Content-Type': 'application/json', 'Content-Length': '2' })
  }
  const { lookup } = calls[1].options
  let addresses
  lookup('provider.test', { all: true }, (_, result) => { addresses = result })
  eq(addresses, [publicIP])
})

test('ai: 设置清洗不凭空启用中转，导入备份保留本机选择', () => {
  eq(sanitizeSettings({}).useProxy, false)
  eq(sanitizeSettings({ useProxy: 'true' }).useProxy, false)
  const enabled = sanitizeSettings({ useProxy: true })
  eq(enabled.useProxy, true)
  eq(mergeImportedSettings(DEFAULT_SETTINGS, enabled).useProxy, false)
  eq(mergeImportedSettings(enabled, DEFAULT_SETTINGS).useProxy, true)
})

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

test('ai: 请求体 temperature / max_tokens 按共享边界夹取', async () => {
  // 绕过设置面板和读回清洗的入口（导入设置、直接 setState、旧版本数据）可能留下
  // 9 / 999999 这种越界值，请求侧必须再夹一次，否则某些厂商会直接 400。
  // 这里锁住「第二道夹取」用的是同一份边界常量。
  const calls = stubFetch(() => sseResponse(['data: [DONE]\n\n']))
  try {
    await runStream({ settings: settings({ temperature: 9, maxTokens: 999999 }) })
    const body = JSON.parse(calls[0].init.body)
    eq(body.temperature, TEMPERATURE_MAX)
    eq(body.max_tokens, MAX_TOKENS_MAX)

    await runStream({ settings: settings({ temperature: -5, maxTokens: 0 }) })
    const body2 = JSON.parse(calls[1].init.body)
    eq(body2.temperature, TEMPERATURE_MIN)
    eq(body2.max_tokens, MAX_TOKENS_DEFAULT)

    // 正数但小于下界：请求侧要抬到 MIN（旧实现会原样发 10，和预算口径不一致）
    await runStream({ settings: settings({ maxTokens: 10 }) })
    const body3 = JSON.parse(calls[2].init.body)
    eq(body3.max_tokens, MAX_TOKENS_MIN)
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


// ============================================================
// fim.ts —— 可选的 FIM 补全配置 / 启用判定
// ============================================================

const fimConf = () => ({ enabled: true, endpoint: 'https://api.deepseek.com/beta/completions', model: 'deepseek-flash' })
const fimSettings = (over = {}) => settings({ fim: fimConf(), ...over })

test('fim: normalizeFim 缺字段 / 脏数据都回退到关闭', () => {
  eq(normalizeFim(undefined), EMPTY_FIM)
  eq(normalizeFim('nope'), EMPTY_FIM)
  eq(normalizeFim({ enabled: 'true', endpoint: 123, model: null }), EMPTY_FIM)
  // 只有显式 true 才算启用：手改成 1 / "yes" 都不该悄悄发 FIM 请求
  eq(normalizeFim({ enabled: 1, endpoint: fimConf().endpoint }).enabled, false)
})

test('fim: normalizeFim trim 合法值并截断超长地址', () => {
  const out = normalizeFim({ enabled: true, endpoint: '  https://x.test/beta/completions  ', model: ' deepseek-flash ' })
  eq(out, { enabled: true, endpoint: 'https://x.test/beta/completions', model: 'deepseek-flash' })
  const long = normalizeFim({ endpoint: 'h'.repeat(FIM_ENDPOINT_MAX + 80) })
  eq(Array.from(long.endpoint).length, FIM_ENDPOINT_MAX)
})

test('fim: normalizeFim 按字符截断，非 BMP 字符不会留下半个代理项', () => {
  // 第 500 个字符边界上放 emoji：按 UTF-16 码元 slice 会切出孤立代理项
  const endpoint = 'a'.repeat(FIM_ENDPOINT_MAX - 1) + '😀😀'
  const out = normalizeFim({ endpoint })
  eq(Array.from(out.endpoint).length, FIM_ENDPOINT_MAX)
  ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out.endpoint), '不能留下孤立代理项')
  ok(out.endpoint.endsWith('😀'), '边界上的完整字符应保留')
})

test('fim: 只开开关不填地址不算可用（运行时退回普通对话接口）', () => {
  eq(isFimActive(settings()), false)
  eq(isFimActive(settings({ fim: { ...fimConf(), enabled: false } })), false)
  eq(isFimActive(settings({ fim: { ...fimConf(), endpoint: '   ' } })), false)
  eq(isFimActive(fimSettings()), true)
})

test('fim: FIM 专用模型名留空时沿用主模型', () => {
  eq(fimModelOf(fimSettings()), 'deepseek-flash')
  eq(fimModelOf(settings({ fim: { ...fimConf(), model: '  ' } })), 'deepseek-chat')
  eq(fimModelOf(settings({ fim: { ...fimConf(), model: 'my-fim' } })), 'my-fim')
})

test('fim: 只有「插入新段 + 显式声明 useFim + 端点可用」三个条件都满足才走 FIM', () => {
  const continueMeta = DEFAULT_ACTIONS.find((a) => a.id === 'continue')
  const polishMeta = DEFAULT_ACTIONS.find((a) => a.id === 'polish')
  ok(continueMeta?.useFim === true, '内置「续写」应默认声明 useFim')
  ok(polishMeta?.useFim !== true, '润色这类替换动作不该声明 useFim')

  eq(shouldUseFim(continueMeta, fimSettings()), true)
  // 端点没提供：无论动作声明什么都退回普通接口
  eq(shouldUseFim(continueMeta, settings()), false)
  // 用户把续写改成「替换本段」：FIM 没有中间可填
  eq(shouldUseFim({ ...continueMeta, defaultMode: 'replace' }, fimSettings()), false)
  // 用户关掉了这个动作的 FIM
  eq(shouldUseFim({ ...continueMeta, useFim: false }, fimSettings()), false)
  // 普通替换动作即使手改 useFim 也不该走 FIM
  eq(shouldUseFim({ ...polishMeta, useFim: true }, fimSettings()), false)
})

test('fim: fimCompletionsUrl 清洗端点并补 /completions', () => {
  eq(fimCompletionsUrl(''), '')
  eq(fimCompletionsUrl('   '), '')
  eq(
    fimCompletionsUrl('https://api.deepseek.com/beta/completions'),
    'https://api.deepseek.com/beta/completions',
  )
  eq(fimCompletionsUrl('api.deepseek.com/beta'), 'https://api.deepseek.com/beta/completions')
  eq(fimCompletionsUrl('"https://api.deepseek.com/beta/completions/"'), 'https://api.deepseek.com/beta/completions')
  eq(fimCompletionsUrl('http://127.0.0.1:8000/v1'), 'http://127.0.0.1:8000/v1/completions')
  // 用户把聊天端点整段粘进来：去掉 chat 段，而不是把 prompt/suffix 发到 chat 端点
  eq(
    fimCompletionsUrl('https://api.deepseek.com/v1/chat/completions'),
    'https://api.deepseek.com/v1/completions',
  )
  // 查询串要保留（和 chatCompletionsUrl 同样的 Azure 坑）
  eq(
    fimCompletionsUrl('https://x.test/openai/deployments/y?api-version=2024-02-01'),
    'https://x.test/openai/deployments/y/completions?api-version=2024-02-01',
  )
})

// ============================================================
// context.ts —— FIM 的前文 / 后文组装
// ============================================================

function fimPromptInput(over = {}) {
  const paragraphs = over.paragraphs ?? [
    para('p1', '第一段正文。'),
    para('p2', '第二段正文，紧挨目标。'),
    para('p3', '目标段落，接着这里写。'),
    para('p4', '后文段落，用来接缝。'),
  ]
  return {
    actionId: 'continue',
    target: paragraphs[2],
    targetIndex: 2,
    paragraphs,
    contextCards: [
      card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] }),
      card({ id: 'c-p4', label: '后文 · 第 4 段', paragraphIds: ['p4'] }),
    ],
    settings: settings(),
    ...over,
  }
}

test('fim: 预算预留按 FIM 的 4096 上限算，不按用户的 maxTokens 过度裁剪', () => {
  eq(fimReserveOf(settings({ maxTokens: 32000 })), FIM_MAX_TOKENS)
  eq(fimReserveOf(settings({ maxTokens: 10 })), MAX_TOKENS_MIN)
  eq(fimReserveOf(settings({ maxTokens: 0 })), MAX_TOKENS_DEFAULT)

  // 窗口 6000、用户 maxTokens 32000：FIM 实际只发 4096，可用预算约 1904；
  // 若误按 32000 预留，可用预算会被压到 MIN_USABLE(256)，前文就会被裁掉
  const long = '字'.repeat(500) // ≈445 token，落在 256 和 1904 之间
  const paragraphs = [para('p1', '开头。'), para('p2', long), para('p3', '目标，接着写。')]
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      target: paragraphs[2],
      targetIndex: 2,
      // FIM 的前文只收「紧邻且被上下文覆盖」的段落，长段落要放在卡片里才会进 prefix
      contextCards: [card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] })],
      settings: settings({ contextWindow: 6000, maxTokens: 32000 }),
    }),
  )
  eq(built.trimmed, [])
  includes(built.prompt, '字字字')
})

test('context: estimateBudget 对 FIM 动作按 FIM 预留口径估算', () => {
  const long = '字'.repeat(500)
  const paragraphs = [para('p1', '开头。'), para('p2', long), para('p3', '目标，接着写。')]
  // 复用 FIM prompt 的 fixture（默认 actionId 就是 continue），避免两份长段 fixture 各自漂移
  const base = fimPromptInput({
    paragraphs,
    target: paragraphs[2],
    targetIndex: 2,
    contextCards: [card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] })],
    settings: fimSettings({ contextWindow: 6000, maxTokens: 32000 }),
  })
  // 「续写」+ 已配置 FIM：实际按 4096 预留 → 可用预算 = 6000 - 4096
  eq(estimateBudget(base).total, 6000 - FIM_MAX_TOKENS)
  // 同一份设置走普通润色：按 32000 预留，可用预算被压到 MIN_USABLE
  eq(estimateBudget({ ...base, actionId: 'polish' }).total, MIN_USABLE_TOKENS)

  // 用户在动作编辑器里把「续写」的 FIM 关掉：实际 run 走普通对话，估算也必须切回 chat 口径
  const actions = normalizeActions(
    DEFAULT_ACTIONS.map((a) => (a.id === 'continue' ? { ...a, useFim: false } : a)),
  )
  const chatBudget = estimateBudget({
    ...base,
    settings: fimSettings({ contextWindow: 6000, maxTokens: 32000, actions }),
  })
  eq(chatBudget.total, MIN_USABLE_TOKENS)
})

test('fim: 预览和预算只计连续正文，首段为空时一同回退到对话', () => {
  const base = fimPromptInput({ settings: fimSettings({ contextWindow: 8000, maxTokens: 7000 }) })
  base.contextCards.push(card({ id: 'note', kind: 'note', text: '长备注'.repeat(1000) }))
  const fim = buildPromptPlan(base)
  const budget = estimateBudget(base)
  eq(fim.kind, 'fim')
  eq(budget.kind, fim.kind)
  eq(budget.used, estimateTokens(fim.prompt) + estimateTokens(fim.suffix))
  eq(budget.segments.context + budget.segments.target, budget.used)
  excludes(fim.promptPreview, '长备注')
  const first = para('blank', '')
  const empty = { ...base, paragraphs: [first], target: first, targetIndex: 0, contextCards: [] }
  const chat = buildPromptPlan(empty)
  eq(chat.kind, 'chat')
  eq(estimateBudget(empty).kind, 'chat')
  eq(estimateBudget(empty).total, 1000)
  eq(estimateBudget(empty).used, chat.promptTokens)
  includes(chat.trimmed.join(''), '普通对话')
})

test('fim: 极小窗口裁空前文时按实际接口估算，非法小数窗口使用默认值', () => {
  const target = para('t', '这是目标')
  for (const contextWindow of [1, 0.5]) {
    const input = fimPromptInput({ paragraphs: [target], target, targetIndex: 0, contextCards: [],
      settings: fimSettings({ contextWindow }),
    })
    const budget = estimateBudget(input)
    eq(budget.kind, buildPromptPlan(input).kind)
    eq(budget.kind, contextWindow === 1 ? 'chat' : 'fim')
    if (contextWindow < 1) eq(budget.total, CONTEXT_WINDOW_DEFAULT - fimReserveOf(input.settings))
    ok(budget.total > 0 && Number.isFinite(budget.ratio))
  }
})

test('fim: 后文能放入窗口但会挤掉目标段时保留完整目标', () => {
  const paragraphs = [para('t', '目标'.repeat(100)), para('next', '后文'.repeat(100))]
  const input = fimPromptInput({
    paragraphs, target: paragraphs[0], targetIndex: 0,
    contextCards: [card({ paragraphIds: ['next'] })],
    settings: settings({ contextWindow: 400, maxTokens: 100 }),
  })
  const built = buildFimPrompt(input)
  eq(built.prompt, paragraphs[0].text)
  eq(built.suffix, '')
  includes(built.trimmed.join(''), '已省略「后文」')
})

test('fim: 前文 = 紧邻段落 + 目标段，后文进 suffix，不拼【任务】', () => {
  const built = buildFimPrompt(fimPromptInput())
  eq(built.prompt, '第二段正文，紧挨目标。\n\n目标段落，接着这里写。')
  eq(built.suffix, '后文段落，用来接缝。')
  eq(built.trimmed, [])
  excludes(built.prompt, '【任务】')
  excludes(built.prompt, '【目标段落】')
  includes(built.promptPreview, '【FIM 前文】')
  includes(built.promptPreview, '【FIM 后文】')
  ok(built.promptTokens > 0)
})

test('fim: 前文中间缺一段就停（FIM 的 prefix 必须是连续正文）', () => {
  // 只有第 1 段有卡片，第 2 段没被覆盖：不能把第 1 段隔空拼到目标段前面
  const built = buildFimPrompt(
    fimPromptInput({
      contextCards: [
        card({ id: 'c-p1', label: '前文 · 第 1 段', paragraphIds: ['p1'] }),
        card({ id: 'c-p4', label: '后文 · 第 4 段', paragraphIds: ['p4'] }),
      ],
    }),
  )
  eq(built.prompt, '目标段落，接着这里写。')
  eq(built.suffix, '后文段落，用来接缝。')
  eq(built.trimmed.length, 1)
  includes(built.trimmed[0], '第 1 段')
})

test('fim: 备注类上下文不发送并如实提示', () => {
  const built = buildFimPrompt(
    fimPromptInput({
      contextCards: [
        card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] }),
        card({ id: 'c-note', kind: 'note', label: '主角设定', text: '主角是女性，三十岁。' }),
      ],
    }),
  )
  excludes(built.prompt, '主角是女性')
  eq(built.prompt, '第二段正文，紧挨目标。\n\n目标段落，接着这里写。')
  ok(
    built.trimmed.some((t) => t.includes('备注') && t.includes('主角设定')),
    `trimmed 应说明备注被省略，实际 ${JSON.stringify(built.trimmed)}`,
  )
})

test('fim: 只覆盖目标段落的卡片不会被误报「已省略」', () => {
  // 目标段落本来就是前文尾部、而且已经发送；把它标成「已省略」会自相矛盾
  const built = buildFimPrompt(
    fimPromptInput({
      contextCards: [card({ id: 'c-target', label: '目标段落', paragraphIds: ['p3'] })],
    }),
  )
  eq(built.prompt, '目标段落，接着这里写。')
  eq(built.trimmed, [])
})

test(`fim: 后文取紧邻的 ${FOLLOW_MAX_PARAS} 段一起进 suffix`, () => {
  // 第 4、5 段都在 FOLLOW_MAX_PARAS 窗口内，会一起进 suffix
  const paragraphs = [
    para('p1', '第一段正文。'),
    para('p2', '第二段正文，紧挨目标。'),
    para('p3', '目标段落，接着这里写。'),
    para('p4', '后文段落，用来接缝。'),
    para('p5', '更后面的段落。'),
  ]
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      contextCards: [
        card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] }),
        card({ id: 'c-p4', paragraphIds: ['p4'] }),
        card({ id: 'c-p5', label: '后面的段落', paragraphIds: ['p5'] }),
      ],
    }),
  )
  eq(built.suffix, '后文段落，用来接缝。\n\n更后面的段落。')
  // p5 已经在 following 窗口里（后文最多 2 段），不算被省略
  eq(built.trimmed, [])
})

test('fim: 后文窗口（2 段）之外的段落只提示、不塞进 suffix', () => {
  const paragraphs = [
    para('p1', '第一段正文。'),
    para('p2', '第二段正文，紧挨目标。'),
    para('p3', '目标段落，接着这里写。'),
    para('p4', '后文第一段。'),
    para('p5', '后文第二段。'),
    para('p6', '后文第三段，超出紧邻窗口。'),
  ]
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      contextCards: [
        card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] }),
        card({ id: 'adjacent', paragraphIds: ['p4', 'p5'] }),
        card({ id: 'c-p6', label: '第 6 段', paragraphIds: ['p6'] }),
      ],
    }),
  )
  eq(built.suffix, '后文第一段。\n\n后文第二段。')
  excludes(built.suffix, '后文第三段')
  ok(
    built.trimmed.some((t) => t.includes('第 6 段')),
    `窗口外段落应被如实提示，实际 ${JSON.stringify(built.trimmed)}`,
  )
})

test('fim: 超出上下文预算时从开头截前文，保留紧挨续写点的结尾', () => {
  const long = longParagraphs(6, '长')
  const target = para('target', '目标段落本身很短，必须留下。')
  const paragraphs = [...long, target]
  const cards = long.map((p, i) =>
    card({ id: `c-${p.id}`, label: `前文 · 第 ${i + 1} 段`, paragraphIds: [p.id], source: 'auto' }),
  )
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      target,
      targetIndex: paragraphs.length - 1,
      contextCards: cards,
      // 走正常「窗口 - maxTokens」预算，而不是 MIN_USABLE_TOKENS 兜底夹紧
      settings: settings({ contextWindow: 400, maxTokens: 100 }),
    }),
  )
  const usable = Math.min(400, Math.max(MIN_USABLE_TOKENS, 400 - 100))
  ok(built.prompt.startsWith('…'), `应从头截断，实际开头：${built.prompt.slice(0, 20)}`)
  ok(built.prompt.endsWith('目标段落本身很短，必须留下。'), '结尾（续写点）必须保留')
  ok(built.promptTokens <= usable, `应裁进可用预算 ${usable}，实际 ${built.promptTokens}`)
  ok(
    built.trimmed.some((t) => t.includes('前文过长')),
    `trimmed 应说明前文被截断，实际 ${JSON.stringify(built.trimmed)}`,
  )
})

test('fim: 后文因预算被丢掉后，前文按完整预算重裁（不会只剩一个省略号）', () => {
  const long = longParagraphs(6, '长')
  const target = para('target', '目标段落。')
  const following = [
    para('f1', '后文一：' + '用来占预算的后文字符。'.repeat(40)),
    para('f2', '后文二：' + '再占一点预算。'.repeat(10)),
  ]
  const paragraphs = [...long, target, ...following]
  const cards = long.map((p, i) =>
    card({ id: `c-${p.id}`, label: `前文 · 第 ${i + 1} 段`, paragraphIds: [p.id], source: 'auto' }),
  )
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      target,
      targetIndex: paragraphs.length - following.length - 1,
      contextCards: [...cards, card({ id: 'after', paragraphIds: ['f1', 'f2'] })],
      // usable = 256，后文大于可用预算，必须给前文腾出空间
      settings: settings({ contextWindow: 400, maxTokens: 2000 }),
    }),
  )
  ok(
    built.trimmed.some((t) => t.includes('已省略「后文」')),
    `应因为预算丢掉后文，实际 ${JSON.stringify(built.trimmed)}`,
  )
  // 丢掉后文后预算变宽 256：前文必须重新裁到 256 而不是保留第一轮的 1 token
  ok(built.promptTokens >= 200, `前文应按完整预算重裁，实际只剩 ${built.promptTokens} token`)
  ok(built.promptTokens <= 256, `不能超出可用预算，实际 ${built.promptTokens}`)
})

test('fim: 窗口内但被 800 字上限挤掉的段落，要按「已省略」提示（不能当成已发送）', () => {
  const paragraphs = [
    para('p1', '第一段正文。'),
    para('p2', '第二段正文，紧挨目标。'),
    para('p3', '目标段落，接着这里写。'),
    // 第一段后文就写满 FOLLOW_MAX_CHARS 上限，窗口里第二段后文实际没进 suffix
    para('p4', '后文四：' + '后'.repeat(FOLLOW_MAX_CHARS + 50)),
    para('p5', '后文五：这段实际没发给模型。'),
  ]
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      contextCards: [
        card({ id: 'c-p2', label: '前文 · 第 2 段', paragraphIds: ['p2'] }),
        card({ id: 'c-p4', paragraphIds: ['p4'] }),
        card({ id: 'c-p5', label: '第 5 段', paragraphIds: ['p5'] }),
      ],
    }),
  )
  excludes(built.suffix, '这段实际没发给模型')
  ok(
    built.trimmed.some((t) => t.includes('第 5 段')),
    `窗口内但没进 suffix 的段落应提示已省略，实际 ${JSON.stringify(built.trimmed)}`,
  )
})

test('fim: 后文挤爆预算、丢掉后前文恢复全长时，不应误报「前文过长」', () => {
  const paragraphs = [
    para('p1', '第一段正文，很短。'),
    para('p2', '目标段落，接着这里写。'),
    para('p3', '后文：' + '把预算顶爆的后文。'.repeat(80)),
  ]
  const built = buildFimPrompt(
    fimPromptInput({
      paragraphs,
      target: paragraphs[1],
      targetIndex: 1,
      contextCards: [
        card({ id: 'c-p1', label: '前文 · 第 1 段', paragraphIds: ['p1'] }),
        card({ id: 'c-p3', paragraphIds: ['p3'] }),
      ],
      settings: settings({ contextWindow: 400, maxTokens: 2000 }),
    }),
  )
  // 前文本身只有几十 token，丢掉后文后应该完整保留
  eq(built.prompt, '第一段正文，很短。\n\n目标段落，接着这里写。')
  ok(built.trimmed.some((t) => t.includes('已省略「后文」')), `应提示后文被丢弃，实际 ${JSON.stringify(built.trimmed)}`)
  ok(
    !built.trimmed.some((t) => t.includes('前文过长')),
    `前文其实完整发送，不能报「前文过长」，实际 ${JSON.stringify(built.trimmed)}`,
  )
})

test('fim: 空文档第一段没有前文时 prompt 为空（交给 store 回退普通接口）', () => {
  const only = para('only', '')
  const built = buildFimPrompt({
    actionId: 'continue',
    target: only,
    targetIndex: 0,
    paragraphs: [only],
    contextCards: [],
    settings: settings(),
  })
  eq(built.prompt, '')
  eq(built.suffix, '')
  eq(built.trimmed, [])
})

test('fim: 动作没声明「带上后续段落」时不发 suffix', () => {
  const built = buildFimPrompt(fimPromptInput({ actionId: 'polish' }))
  eq(built.suffix, '')
  ok(built.prompt.includes('目标段落，接着这里写。'))
})

// ---- FIM 请求 ----

function fimSseChunk(text) {
  return `data: ${JSON.stringify({ object: 'text_completion', choices: [{ index: 0, text, finish_reason: null }] })}\n\n`
}

async function runFim(opts = {}) {
  const events = { deltas: [], done: null, errors: [], doneCalls: 0, errorCalls: 0 }
  await streamFim({
    settings: fimSettings(),
    prompt: '前文内容',
    suffix: '后文内容',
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

test('fim: streamFim 发到用户填的端点，body 只有 prompt/suffix，不夹带 messages', async () => {
  const calls = stubFetch(() => sseResponse([fimSseChunk('补'), fimSseChunk('全'), 'data: [DONE]\n\n']))
  try {
    const events = await runFim()
    eq(events.deltas, ['补', '全'])
    eq(events.done, '补全')
    eq(events.doneCalls, 1)
    eq(events.errorCalls, 0)
    eq(calls.length, 1)
    const { url, init } = calls[0]
    eq(url, 'https://api.deepseek.com/beta/completions')
    eq(init.method, 'POST')
    // 和 chat 一样只能有两个头，否则严格网关的 CORS 预检会失败
    eq(Object.keys(init.headers).sort(), ['Authorization', 'Content-Type'])
    const body = JSON.parse(init.body)
    eq(body.model, 'deepseek-flash')
    eq(body.prompt, '前文内容')
    eq(body.suffix, '后文内容')
    eq(body.stream, true)
    eq('messages' in body, false, 'FIM 请求不应带 messages')
  } finally {
    restoreFetch()
  }
})

test('fim: max_tokens 超过 FIM 上限时自动裁到 4096（否则 DeepSeek 直接 400）', async () => {
  const calls = stubFetch(() => sseResponse([fimSseChunk('好'), 'data: [DONE]\n\n']))
  try {
    const events = await runFim({ settings: settings({ fim: fimConf(), maxTokens: 8000 }) })
    eq(events.done, '好')
    eq(JSON.parse(calls[0].init.body).max_tokens, 4096)
  } finally {
    restoreFetch()
  }

  // 没超上限时保持用户设置
  const calls2 = stubFetch(() => sseResponse([fimSseChunk('好'), 'data: [DONE]\n\n']))
  try {
    await runFim({ settings: settings({ fim: fimConf(), maxTokens: 2000 }) })
    eq(JSON.parse(calls2[0].init.body).max_tokens, 2000)
  } finally {
    restoreFetch()
  }
})

test('fim: 没有后文时省略 suffix 字段', async () => {
  const calls = stubFetch(() => sseResponse([fimSseChunk('写完'), 'data: [DONE]\n\n']))
  try {
    const events = await runFim({ suffix: '' })
    eq(events.done, '写完')
    const body = JSON.parse(calls[0].init.body)
    eq('suffix' in body, false)
  } finally {
    restoreFetch()
  }
})

test('fim: 兼容 delta.content 形式的网关（不能只认 choices[0].text）', async () => {
  stubFetch(() =>
    sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: '兼容' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ]),
  )
  try {
    const events = await runFim()
    eq(events.done, '兼容')
  } finally {
    restoreFetch()
  }
})

test('fim: 非流式 JSON 兜底取 choices[0].text', async () => {
  stubFetch(() =>
    jsonResponse({ object: 'text_completion', choices: [{ index: 0, text: '整段 FIM 结果', finish_reason: 'stop' }] }),
  )
  try {
    const events = await runFim()
    eq(events.done, '整段 FIM 结果')
    eq(events.errorCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('fim: 404 提示 FIM 端点路径（不是笼统的 baseURL）', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'not found' } }, 404))
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'notfound')
    includes(events.errors[0].message, '/beta/completions')
  } finally {
    restoreFetch()
  }
})

test('fim: 402 额度不足给出充值提示（不能引向检查地址）', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'insufficient balance' } }, 402))
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, '额度不足')
    includes(events.errors[0].message, '充值')
  } finally {
    restoreFetch()
  }
})

test('fim: 结构化错误里带 model 字样但真因是 suffix 不支持时，不能误报模型名', async () => {
  stubFetch(() =>
    jsonResponse(
      {
        error: {
          message: 'unsupported_parameter: suffix is not supported for model deepseek-chat',
          code: 'unsupported_parameter',
          param: 'suffix',
        },
      },
      400,
    ),
  )
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, 'prompt + suffix')
  } finally {
    restoreFetch()
  }
})

test('fim: 400 回显请求体里的 model 时不能误判模型名', async () => {
  // 网关把请求参数原样回显：error 是字符串、request 里有 model，但真因是不支持 suffix
  stubFetch(() =>
    jsonResponse(
      { error: 'unsupported parameter: suffix', request: { model: 'deepseek-chat', prompt: '前文', suffix: '后文' } },
      400,
    ),
  )
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, 'prompt + suffix')
  } finally {
    restoreFetch()
  }
})

test('fim: 结构化参数错误（unsupported_value / param=temperature）不误判模型名', async () => {
  stubFetch(() =>
    jsonResponse(
      {
        error: {
          message: "Unsupported value: '3' is not supported with this model.",
          type: 'invalid_request_error',
          param: 'temperature',
          code: 'unsupported_value',
        },
      },
      400,
    ),
  )
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'unknown')
  } finally {
    restoreFetch()
  }
})

test('fim: 结构化错误里 param 就是 model（code=invalid_value）时仍按模型名错误处理', async () => {
  stubFetch(() =>
    jsonResponse(
      {
        error: {
          message: 'Invalid value for parameter model',
          code: 'invalid_value',
          param: 'model',
          type: 'invalid_request_error',
        },
      },
      400,
    ),
  )
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'model')
  } finally {
    restoreFetch()
  }
})

test('fim: 400 且提到 model 时提示 FIM 模型名', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'Model Not Exist: deepseek-chat' } }, 400))
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'model')
    includes(events.errors[0].message, 'FIM 模型名')
  } finally {
    restoreFetch()
  }
})

test('fim: 没启用 FIM 时不发请求，直接回调配置错误', async () => {
  let called = false
  stubFetch(() => {
    called = true
    return jsonResponse({})
  })
  try {
    const events = await runFim({ settings: settings() })
    eq(called, false, '未启用 FIM 不应发请求')
    eq(events.errors[0].kind, 'unknown')
    includes(events.errors[0].message, 'FIM')
  } finally {
    restoreFetch()
  }
})

test('fim: AbortError 分类为 aborted', async () => {
  stubFetch(() => {
    throw new DOMException('The operation was aborted.', 'AbortError')
  })
  try {
    const events = await runFim()
    eq(events.errors[0].kind, 'aborted')
  } finally {
    restoreFetch()
  }
})

test('fim: testFimConnection 成功时发非流式 FIM 请求', async () => {
  const calls = stubFetch(() => jsonResponse({ object: 'text_completion', choices: [{ index: 0, text: 'ok' }] }))
  try {
    const res = await testFimConnection(fimSettings())
    eq(res, { ok: true })
    eq(calls.length, 1)
    eq(calls[0].url, 'https://api.deepseek.com/beta/completions')
    const body = JSON.parse(calls[0].init.body)
    eq(body.stream, false)
    ok(body.max_tokens <= 32, '测试 FIM 应尽量少花 token')
    ok(typeof body.prompt === 'string' && body.prompt.length > 0, '测试请求应带 prompt')
    ok(typeof body.suffix === 'string' && body.suffix.length > 0, '测试请求应带 suffix（有的网关只认带后文的 FIM）')
  } finally {
    restoreFetch()
  }
})

test('fim: testFimConnection 失败时返回分类后的错误', async () => {
  stubFetch(() => jsonResponse({ error: { message: 'not found' } }, 404))
  try {
    const res = await testFimConnection(fimSettings())
    eq(res.ok, false)
    eq(res.error.kind, 'notfound')
    includes(res.error.message, '/beta/completions')
  } finally {
    restoreFetch()
  }
})

test('fim: testFimConnection 配置缺失时不发请求', async () => {
  let called = false
  stubFetch(() => {
    called = true
    return jsonResponse({})
  })
  try {
    const res = await testFimConnection(settings())
    eq(res.ok, false)
    eq(called, false)
  } finally {
    restoreFetch()
  }
})

// ============================================================
// actions.ts —— useFim 标记的持久化/迁移
// ============================================================

test('actions: useFim 随动作一起保存，老数据回退到内置默认', () => {
  // 老版本存下的内置动作可能连 defaultMode 都没有：要回退到内置默认（续写=append），
  // 否则它会被当成 replace，模式变了、useFim 也被静默归零。
  const migrated = normalizeActions([{ id: 'continue', label: '续写' }])
  eq(migrated[0].defaultMode, 'append')
  eq(migrated[0].useFim, true)
  const custom = normalizeActions([{ id: 'x1', label: '自定义', instruction: '改写' }])
  eq(custom[0].useFim, false)
  const off = normalizeActions([{ id: 'continue', label: '续写', useFim: false }])
  eq(off[0].useFim, false)
  eq(createAction({ useFim: true }).useFim, true)
  eq(createAction().useFim, false)
})

test('actions: 清洗数据时「替换本段」的 useFim 一律归零（不依赖 UI 保存路径）', () => {
  const replace = normalizeActions([
    { id: 'x1', label: 'X', instruction: 'y', defaultMode: 'replace', useFim: true },
  ])
  eq(replace[0].useFim, false)
  const append = normalizeActions([{ id: 'x2', label: 'Y', instruction: 'z', defaultMode: 'append', useFim: true }])
  eq(append[0].useFim, true)
})


// ============================================================
// history.ts —— 撤销 / 重做的纯逻辑
// ============================================================

const makeHistDoc = (text = '正文', id = 'd1') => ({
  id,
  title: '测试文档',
  paragraphs: [para('p1', text)],
  createdAt: 1,
  updatedAt: 1,
})

const captureAt = (over = {}) => ({
  docId: 'd1',
  key: 'para:p1',
  kind: 'text',
  at: 1000,
  ...over,
})

test('history: 快照是浅拷贝，后续编辑不会污染历史', () => {
  const doc = makeHistDoc('原始')
  const snap = snapshotOf(doc, 'p1')
  // 模拟后续编辑：整体替换数组 + 换掉段落对象（和 store 的不可变更新一致）
  doc.paragraphs[0] = para('p1', '改过')
  doc.title = '改了标题'
  eq(snap.doc.paragraphs[0].text, '原始')
  eq(snap.doc.title, '测试文档')
  // 快照持有自己的数组：原地 push 也不影响
  doc.paragraphs.push(para('p2', '新增'))
  eq(snap.doc.paragraphs.length, 1)
})

test('history: 新操作入栈会清空重做栈，超出上限丢最老的一条', () => {
  let history = emptyHistory()
  for (let i = 0; i <= HISTORY_LIMIT; i++) {
    history = pushSnapshot(history, snapshotOf(makeHistDoc(`第 ${i} 版`), 'p1'))
  }
  eq(history.past.length, HISTORY_LIMIT)
  eq(history.past[0].doc.paragraphs[0].text, '第 1 版')
  eq(history.past[history.past.length - 1].doc.paragraphs[0].text, `第 ${HISTORY_LIMIT} 版`)

  // 撤销过（future 非空）之后再记一步：重做栈必须清空
  history = { ...history, future: [snapshotOf(makeHistDoc('被撤销的'), 'p1')] }
  history = pushSnapshot(history, snapshotOf(makeHistDoc('新的一步'), 'p1'))
  eq(history.future, [])
})

test('history: 连续输入合并窗口只认同文档 / 同目标 / 文本改动', () => {
  eq(shouldCoalesce(null, captureAt()), false)
  // 窗口内：合并
  eq(shouldCoalesce(captureAt({ at: 1000 }), captureAt({ at: 1000 + HISTORY_COALESCE_MS - 1 })), true)
  // 刚好到窗口边界：另起一步
  eq(shouldCoalesce(captureAt({ at: 1000 }), captureAt({ at: 1000 + HISTORY_COALESCE_MS })), false)
  // 换了段落 / 换了文档 / 结构操作：都不合并
  eq(shouldCoalesce(captureAt(), captureAt({ key: 'para:p2' })), false)
  eq(shouldCoalesce(captureAt(), captureAt({ docId: 'd2' })), false)
  eq(shouldCoalesce(captureAt(), captureAt({ kind: 'structural' })), false)
  eq(shouldCoalesce(captureAt({ kind: 'structural' }), captureAt({ at: 1001 })), false)
  // 系统时间回拨（NTP 校时 / 用户改表）时差值为负：不能趁机把两段无关输入并成一步
  eq(shouldCoalesce(captureAt({ at: 1000 }), captureAt({ at: 999 })), false)
})

test('history: 撤销把当前状态转进重做栈，重做再压回撤销栈', () => {
  const s0 = snapshotOf(makeHistDoc('第一版'), 'p1')
  const s1 = snapshotOf(makeHistDoc('第二版'), 'p1')
  const s2 = snapshotOf(makeHistDoc('第三版'), 'p1')
  const s3 = snapshotOf(makeHistDoc('第四版'), 'p1')
  const history = { ...emptyHistory(), past: [s0, s1, s2] }

  // 连续撤两步：重做栈里应有两步，栈顶是最新撤销掉的（第三版）
  const undone1 = undoStep(history, s3) // 撤销第四版 → 回到第三版
  const undone2 = undoStep(undone1.history, s2) // 再撤销第三版 → 回到第二版
  ok(undone2 !== null, '应能连续撤销')
  eq(undone2.applied.doc.paragraphs[0].text, '第二版')
  eq(undone2.history.future.length, 2)
  eq(undone2.history.future[0].doc.paragraphs[0].text, '第三版')
  eq(undone2.history.future[1].doc.paragraphs[0].text, '第四版')

  // 重做一步：应回到第三版，且剩余的第四版不能被清掉
  const redone = redoStep(undone2.history, s1)
  ok(redone !== null, '应能重做')
  eq(redone.applied.doc.paragraphs[0].text, '第三版')
  eq(redone.history.past.length, 2)
  eq(redone.history.future.length, 1)
  eq(redone.history.future[0].doc.paragraphs[0].text, '第四版')
})

test('history: 撤销时重做栈超过上限会丢掉最老的一条', () => {
  const current = snapshotOf(makeHistDoc('当前'), 'p1')
  const history = {
    ...emptyHistory(),
    past: [snapshotOf(makeHistDoc('可撤销'), 'p1')],
    future: Array.from({ length: HISTORY_LIMIT }, (_, i) => snapshotOf(makeHistDoc(`旧重做 ${i}`), 'p1')),
  }
  const step = undoStep(history, current)
  ok(step !== null, '应能撤销')
  eq(step.history.future.length, HISTORY_LIMIT)
  eq(step.history.future[0].doc.paragraphs[0].text, '当前')
  // 最老的那条被挤掉
  eq(step.history.future[step.history.future.length - 1].doc.paragraphs[0].text, `旧重做 ${HISTORY_LIMIT - 2}`)
})

test('history: 重做时撤销栈超过上限会丢掉最老的一条', () => {
  const current = snapshotOf(makeHistDoc('当前'), 'p1')
  const history = {
    ...emptyHistory(),
    past: Array.from({ length: HISTORY_LIMIT }, (_, i) => snapshotOf(makeHistDoc(`旧撤销 ${i}`), 'p1')),
    future: [snapshotOf(makeHistDoc('可重做'), 'p1')],
  }
  const step = redoStep(history, current)
  ok(step !== null, '应能重做')
  eq(step.history.past.length, HISTORY_LIMIT)
  // redo 把「当前」压到栈顶（末尾），最老的一条（旧撤销 0）被挤掉
  eq(step.history.past[step.history.past.length - 1].doc.paragraphs[0].text, '当前')
  eq(step.history.past[0].doc.paragraphs[0].text, '旧撤销 1')
})

test('history: 没有可撤销 / 可重做时返回 null', () => {
  eq(undoStep(emptyHistory(), snapshotOf(makeHistDoc(), 'p1')), null)
  eq(redoStep(emptyHistory(), snapshotOf(makeHistDoc(), 'p1')), null)
})


// ============================================================
// context-cards.ts —— 上下文持久化清洗 / 悬空引用裁剪 / 手动卡片排序
// ============================================================

const noteCard = (over = {}) => ({
  id: 'n1',
  kind: 'note',
  label: '人物设定',
  text: '主角是女性，三十岁。',
  source: 'user',
  enabled: true,
  ...over,
})

test('智能窗口按整段取舍，跳过空段和排除项，限制短对话数量', () => {
  const smart = normalizeSmartWindow({ enabled: true })
  eq(smart, { enabled: true, before: 1200, after: 500, stopAtChapter: true })
  const ps = Array.from({ length: 32 }, (_, i) => para(String(i), '甲乙'))
  ps[19].text = '   '
  const pick = (over) => smartNeighbors(ps, 20, { nodes: [] }, new Set(['21']), { ...smart, ...over })
  const before = Array.from({ length: SMART_BEFORE_LIMIT }, (_, i) => 19 - SMART_BEFORE_LIMIT + i)
  const after = Array.from({ length: SMART_AFTER_LIMIT }, (_, i) => 22 + i)
  eq(pick({}).map((p) => p.index), [...before, ...after])
  eq(pick({ before: 3, after: 1 }), [{ index: 18 }, { index: 22, excerptChars: 1 }])
  eq(pick({ before: 0, after: 0 }), [])
  eq(sanitizeSettings({ smartWindow: { enabled: 'yes', before: -5, after: 99999 } }).smartWindow,
    { enabled: false, before: 0, after: 20000, stopAtChapter: true })
})

test('智能窗口在目标下标失效时不发送相邻段落', () => {
  const ps = [para('a', '前'), para('b', '后')]
  for (const target of [-1, ps.length, 0.5, NaN]) {
    eq(smartNeighbors(ps, target, { nodes: [] }, new Set(), normalizeSmartWindow({ enabled: true })), [])
  }
})

test('智能窗口识别当前章首、下一章和已采纳大纲，不受大纲草稿干扰', () => {
  const ps = ['旧章', '第十二章 雨', '现在', '第三章里写道', 'Chapter 13', '后记'].map((t, i) => para(String(i), t))
  const nodes = [{ level: 1, paragraphIds: ['3'] }]
  const pick = (target, adopted, stopAtChapter = true) => smartNeighbors(ps, target, { adopted, nodes }, new Set(),
    normalizeSmartWindow({ enabled: true, stopAtChapter })).map((p) => p.index)
  eq(pick(2, false), [1, 3])
  eq(pick(2, true), [1])
  eq(pick(1, false), [2, 3])
  eq(pick(2, true, false), [0, 1, 3, 4, 5])
})

test('智能窗口在对话与 FIM 中保留六段后文，超长段按码位截取，估算与实际一致', () => {
  const paragraphs = ['前文甲🌙', '目标', '后文乙🌙', '三', '四', '五', '六', '七'].map((t, i) => para(String(i), t))
  const cards = paragraphs.map(({ id }) => ({ id, kind: 'paragraphs', paragraphIds: [id], source: 'auto', enabled: true }))
  const smartWindow = normalizeSmartWindow({ enabled: true })
  for (const actionId of ['rewrite', 'continue']) {
    const input = makePromptInput({ actionId, paragraphs, contextCards: cards, settings: fimSettings({ smartWindow }) })
    const plan = buildPromptPlan(input)
    eq(plan.kind, actionId === 'continue' ? 'fim' : 'chat')
    includes(plan.promptPreview, '后文乙🌙\n\n三\n\n四\n\n五\n\n六\n\n七')
    eq(plan.delivery.get('7'), { kind: 'merged' })
    const limited = { ...input, contextCards: cards.slice(0, 3).map((card) => ({ ...card, excerptChars: 2 })) }
    const result = buildPromptPlan(limited)
    includes(result.promptPreview, '甲🌙')
    excludes(result.promptPreview, '文甲🌙')
    excludes(result.promptPreview, '后文乙')
    eq(result.delivery.get('0'), { kind: 'tail', chars: 2 })
    eq(result.delivery.get('2'), { kind: 'head', chars: 2 })
    eq(result.promptTokens, estimateBudget(limited).used)
  }
})

test('旧卡片缺少 enabled 时按启用处理，摘录长度与实际发送一致', () => {
  const paragraphs = [para('a', '不可发送的开头甲🌙'), para('b', '目标')]
  const contextCards = [{ id: 'old', kind: 'paragraphs', source: 'auto', paragraphIds: ['a'], excerptChars: 2 }]
  for (const actionId of ['rewrite', 'continue']) {
    const input = makePromptInput({ actionId, paragraphs, contextCards, settings: fimSettings() })
    const plan = buildPromptPlan(input)
    eq(plan.kind, actionId === 'continue' ? 'fim' : 'chat')
    const sent = plan.kind === 'fim' ? plan.prompt : plan.messages[1].content
    includes(sent, '甲🌙')
    excludes(sent, '不可发送的开头')
    eq(plan.delivery.get('old'), { kind: 'tail', chars: 2 })
    eq(plan.promptTokens, estimateBudget(input).used)
  }
})

test('发送状态按段落身份区分重复文本、缺口、去重、停用和 FIM 省略', () => {
  const paragraphs = ['同句', '间隔', '同句', '目标', '后'.repeat(1000)].map((t, i) => para(String(i), t))
  const cards = paragraphs.map(({ id }) => ({ id, kind: 'paragraphs', paragraphIds: [id], source: 'user', enabled: id !== '1' }))
  const input = makePromptInput({ actionId: 'rewrite', paragraphs, target: paragraphs[3], targetIndex: 3,
    contextCards: [...cards, { ...cards[2], id: 'duplicate' }, noteCard()] })
  const chat = buildPromptPlan(input)
  eq(cards.map((c) => chat.delivery.get(c.id).kind), ['full', 'disabled', 'merged', 'target', 'head'])
  eq(chat.delivery.get('4').chars, FOLLOW_MAX_CHARS - '…'.length)
  eq(chat.delivery.get('duplicate').kind, 'duplicate')
  const fim = buildPromptPlan({ ...input, settings: fimSettings(), actionId: 'continue' })
  eq(fim.delivery.get('0').kind, 'omitted')
  eq(fim.delivery.get('n1').kind, 'omitted')
  eq(fim.delivery.get('2').kind, 'merged')
  eq(fim.delivery.get('4').chars, FOLLOW_MAX_CHARS - '…'.length)
})

test('FIM 重分配预算后标记目标保留字数，前后文状态与最终文本一致', () => {
  const paragraphs = [para('a', '前'.repeat(600)), para('b', '目'.repeat(800)), para('c', '后'.repeat(200))]
  const input = makePromptInput({ actionId: 'continue', paragraphs, settings: fimSettings({ contextWindow: 300 }),
    contextCards: paragraphs.map(({ id }) => card({ id, paragraphIds: [id] })) })
  const result = buildPromptPlan(input)
  eq(result.kind, 'fim')
  eq(result.suffix, '')
  eq(result.targetDelivery, { kind: 'tail', chars: result.prompt.match(/目/g).length })
  eq(result.delivery.get('b'), result.targetDelivery)
  eq(result.delivery.get('a').kind, 'omitted')
  eq(result.delivery.get('c').kind, 'omitted')
})

test('笔记分类保持组内次序，优先保留写作要求，旧数据与非法分类按普通参考处理', () => {
  const contextCards = ['background', 'reference', 'character', 'requirement', 'requirement'].map((category, i) =>
    noteCard({ category, id: String(i), label: '笔记', text: `内容${i}` }))
  const full = buildPrompt(makePromptInput({ contextCards }))
  const order = ['【写作要求】', '内容3', '内容4', '【人物设定】', '内容2', '【背景资料】', '内容0', '【普通参考】', '内容1']
  let last = -1
  for (const text of order) {
    const index = full.promptPreview.indexOf(text)
    eq(index > last, true, text)
    last = index
  }
  const clipped = buildPrompt(makePromptInput({ contextCards: [{ ...contextCards[1], text: '冗长'.repeat(2000) }, contextCards[3]],
    settings: settings({ contextWindow: 700, maxTokens: 150 }) }))
  eq(clipped.delivery.get('3').kind, 'full')
  eq(clipped.delivery.get('1').kind, 'omitted')
  includes(clipped.promptPreview, '内容3')
  excludes(clipped.promptPreview, '冗长')
  eq(normalizeStoredContext({ cards: [noteCard(), noteCard({ id: 'x', category: 'constructor' })] }).cards.map((c) => c.category),
    ['reference', 'reference'])
})

test('context-cards: 读回无效数据时返回空配置，不抛错', () => {
  eq(normalizeStoredContext(undefined), emptyStoredContext())
  eq(normalizeStoredContext('nope'), emptyStoredContext())
  eq(normalizeStoredContext({ cards: 'bad', autoExcluded: 3 }), emptyStoredContext())
})

test('context-cards: 丢掉坏卡片，强制 source=user，去重段落引用', () => {
  const normalized = normalizeStoredContext({
    cards: [
      noteCard(),
      { id: 'no-text', kind: 'note', text: '   ' },
      { id: 'no-ids', kind: 'paragraphs', label: '第 1 段' },
      { kind: 'note', text: '没有 id 的卡' },
      noteCard({ id: 'n1', text: '重复 id 的卡' }),
      {
        id: 'p1',
        kind: 'paragraphs',
        label: '第 2 段',
        paragraphIds: ['a', 'a', '', 42, 'b'],
        source: 'auto',
        enabled: false,
      },
    ],
    autoExcluded: ['x', 'x', '', 7],
  })
  eq(normalized.cards.length, 2)
  eq(normalized.cards[0].id, 'n1')
  eq(normalized.cards[1].id, 'p1')
  // 段落卡一律按手动卡恢复（自动卡是派生数据，不落盘）
  eq(normalized.cards[1].source, 'user')
  eq(normalized.cards[1].enabled, false)
  eq(normalized.cards[1].paragraphIds, ['a', 'b'])
  eq(normalized.autoExcluded, ['x'])
})

test('context-cards: 超长标题按上限截断，备注正文保留', () => {
  const normalized = normalizeStoredContext({
    cards: [noteCard({ label: '标'.repeat(CARD_LABEL_MAX + 20) })],
  })
  eq(Array.from(normalized.cards[0].label).length, CARD_LABEL_MAX)
  includes(normalized.cards[0].text, '主角是女性')
})

test('context-cards: 清理指向不存在段落的引用，全失效的段落卡整张丢弃', () => {
  const stored = normalizeStoredContext({
    cards: [
      noteCard(),
      { id: 'p1', kind: 'paragraphs', label: '第 1 段', paragraphIds: ['a', 'gone'] },
      { id: 'p2', kind: 'paragraphs', label: '第 2 段', paragraphIds: ['gone'] },
    ],
    autoExcluded: ['a', 'gone'],
  })
  const pruned = pruneStoredContext(stored, (id) => id === 'a')
  eq(pruned.cards.map((c) => c.id), ['n1', 'p1'])
  eq(pruned.cards[1].paragraphIds, ['a'])
  eq(pruned.autoExcluded, ['a'])
})

test('context-cards: 手动卡片排序只在手动卡之间交换，自动卡始终在前', () => {
  const cards = [
    { id: 'auto-1', kind: 'paragraphs', label: '前文 · 第 1 段', paragraphIds: ['p1'], source: 'auto', enabled: true },
    noteCard({ id: 'u1' }),
    noteCard({ id: 'u2' }),
    noteCard({ id: 'u3' }),
  ]
  const moved = moveUserCard(cards, 'u2', -1)
  eq(moved.map((c) => c.id), ['auto-1', 'u2', 'u1', 'u3'])
  // 边界 / 找不到：必须原样返回同一个引用 —— store 用 next === cards 判断「没变化，不写盘」，
  // 只做深比较的话返回新数组也能通过，测试就挡不住这个回归
  ok(moveUserCard(cards, 'u1', -1) === cards)
  ok(moveUserCard(cards, 'u3', 1) === cards)
  ok(moveUserCard(cards, 'nope', 1) === cards)
  ok(moveUserCard(cards, 'auto-1', 1) === cards)
})

test('context-cards: 排除列表有自己的上限，不会因跨段落累积超过 50 条就被截断', () => {
  const excluded = Array.from({ length: 60 }, (_, i) => `p${i}`)
  const normalized = normalizeStoredContext({ cards: [], autoExcluded: excluded })
  eq(normalized.autoExcluded.length, 60)
  eq(normalized.autoExcluded[59], 'p59')

  // 独立上限本身：超出 1 条应截到上限，且保留「最近排除的」（store 是向后追加的）
  const many = Array.from({ length: AUTO_EXCLUDED_MAX + 1 }, (_, i) => `q${i}`)
  const capped = normalizeStoredContext({ cards: [], autoExcluded: many }).autoExcluded
  eq(capped.length, AUTO_EXCLUDED_MAX)
  eq(capped[0], 'q1')
  eq(capped[capped.length - 1], `q${AUTO_EXCLUDED_MAX}`)
})

test('context-cards: 排除列表里重复 id 保留最近一次（去重方向不能反）', () => {
  // 同一个 id 出现在头部（老记录）和尾部（最近一次排除）：应保留尾部这次
  const excluded = ['dup', ...Array.from({ length: AUTO_EXCLUDED_MAX - 2 }, (_, i) => `a${i}`), 'dup']
  const normalized = normalizeStoredContext({ cards: [], autoExcluded: excluded })
  eq(normalized.autoExcluded.length, AUTO_EXCLUDED_MAX - 1)
  eq(normalized.autoExcluded[normalized.autoExcluded.length - 1], 'dup')
})

test('context-cards: 持久化只取手动卡', () => {
  const cards = [
    { id: 'auto-1', kind: 'paragraphs', label: '自动', paragraphIds: ['p1'], source: 'auto', enabled: true },
    noteCard({ id: 'u1' }),
  ]
  eq(userCardsOf(cards).map((c) => c.id), ['u1'])
})


// ============================================================
// actions.ts —— 按钮排序（拖拽落点 / 单步移动 / 恢复默认顺序）
// ============================================================

const namedActions = (...names) => names.map((name, i) => createAction({ id: `a${i}-${name}`, label: name }))
const actionLabels = (arr) => arr.map((a) => a.label)

test('actions: moveActionOrder 把动作移到目标下标（前移 / 后移 / 相邻）', () => {
  const list = namedActions('A', 'B', 'C', 'D')
  eq(actionLabels(moveActionOrder(list, list[0].id, 2)), ['B', 'C', 'A', 'D'])
  eq(actionLabels(moveActionOrder(list, list[3].id, 1)), ['A', 'D', 'B', 'C'])
  eq(actionLabels(moveActionOrder(list, list[1].id, 2)), ['A', 'C', 'B', 'D'])
  // 位置相同：原样返回同一个引用（store 靠 === 跳过写盘）
  ok(moveActionOrder(list, list[1].id, 1) === list)
})

test('actions: moveActionOrder 越界夹取，找不到 id 时原样返回', () => {
  const list = namedActions('A', 'B', 'C')
  eq(actionLabels(moveActionOrder(list, list[0].id, 99)), ['B', 'C', 'A'])
  eq(actionLabels(moveActionOrder(list, list[2].id, -5)), ['C', 'A', 'B'])
  ok(moveActionOrder(list, 'nope', 1) === list)
  // 只有一个动作：任何移动都是原样
  const single = namedActions('只有一个')
  ok(moveActionOrder(single, single[0].id, 0) === single)
})

test('actions: dropIndex 换算拖动落点（往后拖要修正移走造成的位移）', () => {
  // 元素在 0，放到 2 的下半 => 缝隙 3，移走前面元素后是 2
  eq(dropIndex(0, 2, 'after'), 2)
  // 元素在 0，放到 2 的上半 => 缝隙 2，移走后是 1
  eq(dropIndex(0, 2, 'before'), 1)
  // 元素在 3，放到 1 的上半 => 缝隙 1，前面没有元素被移走，仍是 1
  eq(dropIndex(3, 1, 'before'), 1)
  // 相邻互换
  eq(dropIndex(1, 2, 'after'), 2)
  eq(dropIndex(2, 1, 'before'), 1)
})

test('actions: moveActionStep 到边界时不动，否则移动一格', () => {
  const list = namedActions('A', 'B', 'C')
  eq(actionLabels(moveActionStep(list, list[1].id, -1)), ['B', 'A', 'C'])
  eq(actionLabels(moveActionStep(list, list[1].id, 1)), ['A', 'C', 'B'])
  ok(moveActionStep(list, list[0].id, -1) === list)
  ok(moveActionStep(list, list[2].id, 1) === list)
  ok(moveActionStep(list, 'nope', 1) === list)
})

test('actions: defaultActionOrder 内置按内置顺序在前，自定义保持相对顺序在后', () => {
  // 用户把动作打乱，并插了两个自定义动作
  const custom1 = createAction({ id: 'act-1', label: '改口径' })
  const custom2 = createAction({ id: 'act-2', label: '客户版' })
  const shuffled = [
    custom1,
    actionMeta('continue', DEFAULT_ACTIONS),
    actionMeta('polish', DEFAULT_ACTIONS),
    custom2,
    actionMeta('shorten', DEFAULT_ACTIONS),
  ]
  const ordered = defaultActionOrder(shuffled)
  eq(ordered.map((a) => a.label), ['润色', '续写', '缩写', '改口径', '客户版'])
  // 只调顺序：动作对象本身（提示词等）不换
  eq(ordered[0], actionMeta('polish', DEFAULT_ACTIONS))
  eq(ordered.length, shuffled.length)
})

test('actions: 恢复默认顺序不影响提示词与自定义动作', () => {
  const polish = { ...actionMeta('polish', DEFAULT_ACTIONS), instruction: '我自己改过的润色提示词' }
  const custom = createAction({ id: 'act-x', label: '我的动作', instruction: '我的提示词' })
  const list = [custom, polish, actionMeta('continue', DEFAULT_ACTIONS)]
  const ordered = defaultActionOrder(list)
  eq(ordered.map((a) => a.label), ['润色', '续写', '我的动作'])
  eq(ordered[0].instruction, '我自己改过的润色提示词')
  eq(ordered[2].instruction, '我的提示词')
})

test('actions: isDefaultActionOrder 判定当前是否已是默认顺序', () => {
  const list = DEFAULT_ACTIONS.map((a) => ({ ...a }))
  ok(isDefaultActionOrder(list))
  ok(isDefaultActionOrder(defaultActionOrder([...list].reverse())))
  ok(!isDefaultActionOrder([...list].reverse()))
  // 只有自定义动作时，它们自己就是「默认顺序」
  ok(isDefaultActionOrder(namedActions('A', 'B')))
})


// ============================================================
// outline.ts —— 大纲纯逻辑：清洗 / 层级 / 增删改 / 指纹 / 派生状态
// ============================================================

const olNode = (title, level = 1, ids = []) => createOutlineNode({ title, level, paragraphIds: ids })
const titles = (nodes) => nodes.map((n) => `${n.level}${n.title}`)

test('outline: 空数据清洗成空大纲，不抛错', () => {
  eq(normalizeStoredOutline(undefined), emptyOutline())
  eq(normalizeStoredOutline('bad'), emptyOutline())
  eq(normalizeStoredOutline({ nodes: 'bad' }), emptyOutline())
  // 没有节点就不算已采纳，避免空大纲挂着无意义的采纳态
  eq(normalizeStoredOutline({ nodes: [], adopted: true }).adopted, false)
})

test('outline: 清洗丢坏节点、夹层级、去重段落引用', () => {
  const nodes = normalizeOutlineNodes([
    { id: 'a', title: '第一章', level: 1, paragraphIds: ['p1', 'p1', '', 3] },
    { id: 'a', title: '重复 id', level: 1 },
    { id: 'b', title: '   ', level: 1 }, // 空标题：大纲唯一必需内容，丢掉
    { id: 'c', title: '第二章', level: 9 },
    { title: '没有 id' },
  ])
  eq(titles(nodes), ['1第一章', '2第二章', '1没有 id'])
  eq(nodes[0].paragraphIds, ['p1'])
  // level 9 被夹到 2（前一个是 1，最多深一级）
  eq(nodes[1].level, 2)
  ok(nodes.every((n) => n.id))
})

test('outline: clampLevel 把任意输入夹到 1–3', () => {
  eq(clampLevel(0), 1)
  eq(clampLevel(-5), 1)
  eq(clampLevel(1), 1)
  eq(clampLevel(2), 2)
  eq(clampLevel(3), 3)
  eq(clampLevel(9), OUTLINE_MAX_LEVEL)
  // 非整数 / 脏类型一律当 1
  eq(clampLevel(1.5), 1)
  eq(clampLevel('2'), 1)
  eq(clampLevel(undefined), 1)
})

test('outline: 层级跳跃被压平（保证每个层级都有父级）', () => {
  // 每次最多比前一个深一级：B 从 3 压到 2，C 的前一个是 2 所以能到 3
  const nodes = normalizeLevels([olNode('A', 1), olNode('B', 3), olNode('C', 3)])
  eq(nodes.map((n) => n.level), [1, 2, 3])
  // 第一个节点必须从 1 起
  eq(normalizeLevels([olNode('X', 3)]).map((n) => n.level), [1])
  // 层级上限
  eq(normalizeLevels([olNode('A', 1), olNode('B', 2), olNode('C', 3), olNode('D', 3)]).map((n) => n.level), [1, 2, 3, 3])
})

test('outline: 节点数量超上限时截断', () => {
  const many = Array.from({ length: OUTLINE_MAX_NODES + 20 }, (_, i) => ({ id: `n${i}`, title: `节点${i}`, level: 1 }))
  eq(normalizeOutlineNodes(many).length, OUTLINE_MAX_NODES)
})

test('outline: 正文指纹能发现增删段与改字数', () => {
  const p1 = { id: 'p1', text: '第一段内容' }
  const p2 = { id: 'p2', text: '第二段内容' }
  const base = sourceSignature([p1])
  // 只改段落 id、不改文本：指纹应保持稳定（指纹只关心内容与结构）
  eq(base, sourceSignature([{ ...p1, id: 'p1-renamed' }]), '指纹只与文本内容相关')
  // 指纹必须以「段落数」开头：删段/加段必须能立刻看出来
  eq(base.split(':')[0], '1')
  eq(sourceSignature([p1, p2]).split(':')[0], '2')
  ok(base !== sourceSignature([p1, p2]), '加一段应该改变指纹')
  ok(base !== sourceSignature([{ ...p1, text: '第一段内容改了' }]), '改字数应该改变指纹')
  eq(sourceSignature([]), '0:')
})

test('outline: 大纲过期判定（正文变了才算，空大纲不算过期）', () => {
  const paragraphs = [{ id: 'p1', text: '正文' }]
  const outline = { ...emptyOutline(), nodes: [olNode('A', 1, ['p1'])], sourceSig: sourceSignature(paragraphs) }
  eq(isOutlineStale(outline, paragraphs), false)
  ok(isOutlineStale(outline, [{ ...paragraphs[0], text: '正文变了' }]), '正文变了应判过期')
  // 空大纲永远不算过期
  eq(isOutlineStale(emptyOutline(), paragraphs), false)
})

test('outline: 插入节点继承锚点层级，追加到末尾', () => {
  const nodes = [olNode('A', 1), olNode('B', 2)]
  const appended = insertNode(nodes, { title: 'C' })
  eq(titles(appended), ['1A', '2B', '2C'])
  const inserted = insertNode(nodes, { title: 'X' }, 0)
  eq(titles(inserted), ['1A', '1X', '2B'])
})

test('outline: 删除节点不影响其它节点，也不动正文映射的语义', () => {
  const nodes = [olNode('A', 1, ['p1']), olNode('B', 2, ['p2']), olNode('C', 1, ['p3'])]
  const left = removeNode(nodes, nodes[1].id)
  eq(titles(left), ['1A', '1C'])
  // 剩下的映射原样保留（删除大纲不等于删正文）
  eq(left[1].paragraphIds, ['p3'])
})

test('outline: countWithDescendants 统计连同子节点要删几个', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2), olNode('A2', 2), olNode('A1a', 3), olNode('B', 1)]
  eq(countWithDescendants(nodes, nodes[0].id), 4)
  eq(countWithDescendants(nodes, nodes[3].id), 1)
  eq(countWithDescendants(nodes, 'nope'), 0)
})

test('outline: 改标题 / 要点会刷新 editedAt，空标题被拒绝', () => {
  const nodes = [olNode('A', 1, ['p1'])]
  const updated = updateNode(nodes, nodes[0].id, { title: '新标题' }, 1000)
  eq(updated[0].title, '新标题')
  eq(updated[0].editedAt, 1000)
  // 空标题不接受：原样返回同一引用
  ok(updateNode(nodes, nodes[0].id, { title: '   ' }, 2000) === nodes)
  // 内容没变也不写 editedAt
  ok(updateNode(nodes, nodes[0].id, { title: 'A' }, 2000) === nodes)
  // 要点可以清空
  const withNote = updateNode(nodes, nodes[0].id, { note: '要点' }, 1000)
  eq(withNote[0].note, '要点')
  eq(updateNode(withNote, nodes[0].id, { note: '  ' }, 2000)[0].note, undefined)
})

test('outline: 升一级带着子树一起走', () => {
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('C', 3), olNode('D', 3)]
  // B 从 2 升到 1：它下面的 C、D 跟着从 3 变 2（否则父级关系会错乱）
  eq(changeLevel(nodes, nodes[1].id, -1, 1).map((n) => n.level), [1, 1, 2, 2])
})

test('outline: 升一级时子树超上限则整体拒绝（不夹取、不压平）', () => {
  // C(2) 升到 3 会让子节点 D(3) 变成 4：必须整体拒绝，而不是把 D 夹回 3 变成 C 的同级
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('C', 2), olNode('D', 3)]
  ok(changeLevel(nodes, nodes[2].id, 1, 1) === nodes, '子树会超上限时应原样返回')
})

test('outline: 降级需要有可当父级的前置节点，边界原样返回', () => {
  const nodes = [olNode('A', 1), olNode('B', 1), olNode('C', 2)]
  // 首个节点不能升级（已在 1 级）：原样返回同一引用
  ok(changeLevel(nodes, nodes[0].id, -1, 1) === nodes)
  // B 降级：前面有 A(1) 可以当父级。注意原本跟在 B 后面的 C(2) 现在成了 B 的子节点，
  // 会跟着一起降一级变成 3 —— 这正是「带着子树走」的预期
  eq(changeLevel(nodes, nodes[1].id, 1, 1).map((n) => n.level), [1, 2, 3])
  // 已经在 3 级：不能再降
  const deep = [olNode('A', 1), olNode('B', 2), olNode('C', 3)]
  ok(changeLevel(deep, deep[2].id, 1, 1) === deep)
  // 孤立数据：1 级节点后面直接跟 3 级（脏数据），升级时前面有 1 级可当父级 → 允许
  const broken = [olNode('A', 1), olNode('C', 3)]
  eq(changeLevel(broken, broken[1].id, -1, 1).map((n) => n.level), [1, 2])
  // 降级的真正边界：只有 1 级节点、前面没有任何节点时，降级会造出「没有父级的二级」，
  // 必须原样拒绝（这条以前被「前面有 A(1)」的例子掩盖了）
  const solitary = [olNode('Solo', 1)]
  ok(changeLevel(solitary, solitary[0].id, 1, 1) === solitary, '没有前置父级时降级应被拒绝')
  // 反过来：后面还有 3 级？那前面依然没有 1 级，不能降
  const lead = [olNode('X', 2), olNode('Y', 2)]
  ok(changeLevel(lead, lead[0].id, 1, 1) === lead, '前面没有 level-1 时不能降级')
})

test('outline: 移动节点连同子树一起搬，不改层级', () => {
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('C', 1)]
  // C 移到最前：A 带着子节点 B 一起后移，层级不变
  eq(titles(moveNode(nodes, nodes[2].id, 0)), ['1C', '1A', '2B'])
  // A(1) 带着子节点 B(2) 一起搬到末尾：B 不会掉在原地挂到 C 下面
  eq(titles(moveNode(nodes, nodes[0].id, 2)), ['1C', '1A', '2B'])
  // 位置没变：原样返回同一引用
  ok(moveNode(nodes, nodes[0].id, 0) === nodes)
  // 越界夹取到末尾：用**中间**节点，target 才真的被夹（from=1、rest=[A,C]、target=min(2,99)=2）
  eq(titles(moveNode(nodes, nodes[1].id, 99)), ['1A', '1C', '2B'])
  // 末尾节点 + 越界下标会被夹回 from，走「位置没变」的提前返回：
  // 断言同一引用才能真正区分夹取是否生效（slice 对越界下标是宽容的，只看内容抓不到）
  ok(moveNode(nodes, nodes[2].id, 99) === nodes, '末尾节点越界移动应夹回原位并返回同一引用')
})

test('outline: 删除父节点会连同子树一起删（不留孤儿）', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2), olNode('A2', 2), olNode('B', 1)]
  // 删 A：子节点 A1/A2 一起走，不留没有父级的二级节点
  eq(titles(removeNode(nodes, nodes[0].id)), ['1B'])
  // 删中间的 A1：只少它自己
  eq(titles(removeNode(nodes, nodes[1].id)), ['1A', '2A2', '1B'])
})

test('outline: removeNodeKeepChildren 删掉一层但保留内容（子节点升一级）', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2), olNode('A1a', 3), olNode('B', 1)]
  eq(titles(removeNodeKeepChildren(nodes, nodes[0].id)), ['1A1', '2A1a', '1B'])

  // 多个同级子节点：全都要升一级，不能只升第一个（归一化会把其余压成错乱结构）
  const multi = [olNode('X', 1), olNode('A', 2), olNode('A1', 3), olNode('A2', 3), olNode('B', 2)]
  eq(titles(removeNodeKeepChildren(multi, multi[1].id)), ['1X', '2A1', '2A2', '2B'])
})

test('outline: siblingRange 圈出同级兄弟（含各自子树）', () => {
  // A(1) B(2) B1(3) C(2) D(1)
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('B1', 3), olNode('C', 2), olNode('D', 1)]
  // C 的同级区间 = B 到 C（B 的子树 B1 也算在区间内）
  eq(siblingRange(nodes, nodes[3].id), { start: 1, end: 4, level: 2 })
  // A 是一级：整份大纲都是它的同级区间
  eq(siblingRange(nodes, nodes[0].id), { start: 0, end: 5, level: 1 })
  // D 也是二级的兄弟
  eq(siblingRange(nodes, nodes[1].id), { start: 1, end: 4, level: 2 })
  eq(siblingRange(nodes, '不存在'), null)
})

test('outline: siblingDropTarget 吸附到同级锚点（不制造跨级重挂）', () => {
  // A(1) B(2) B1(3) C(2) D(1)
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('B1', 3), olNode('C', 2), olNode('D', 1)]
  const C = nodes[3]
  // C 往前拖到 B 之前：落点下标 1
  eq(siblingDropTarget(nodes, C.id, 1), 1)
  // 移到 B 之前再往前 —— A 是一级，跨级不允许，夹回该父级下的最前
  eq(siblingDropTarget(nodes, C.id, 0), 1)
  // C 拖到 D 之后（落点 4 = rest 里 D 之后）：D 是一级，跨级不行 → 落到二级的末尾
  const moved = moveNode(nodes, C.id, siblingDropTarget(nodes, C.id, 4))
  eq(titles(moved), ['1A', '2B', '3B1', '2C', '1D'])
  // B1 是三级，它是 C 之后唯一的兄弟？不是：B1 的兄弟只有它自己 → 不可拖
  eq(siblingDropTarget(nodes, nodes[2].id, 1), null)
  // 落回原位：不移动
  eq(siblingDropTarget(nodes, C.id, 3), null)
})

test('outline: 向下拖过带子节点的兄弟要落到它的子树之后（等距平局）', () => {
  // A(1) B(1) b1(2) C(1)：把 A 拖到 B 行的下半部
  // dropIndex(0, 1, 'after') = 1 → anchor = 2，与锚点 1、3 等距
  const nodes = [olNode('A', 1), olNode('B', 1), olNode('b1', 2), olNode('C', 1)]
  const target = siblingDropTarget(nodes, nodes[0].id, 1)
  // 必须落到 b1 之后（anchor 3 → rest 下标 2），不能夹回原位 0
  ok(target !== null, '等距时不能退化成「不移动」')
  eq(target, 2)
  eq(titles(moveNode(nodes, nodes[0].id, target)), ['1B', '2b1', '1A', '1C'])
})

test('outline: 向上拖过带子节点的兄弟落到它之前', () => {
  // 反向：把 C 向上拖到 b1 行 —— 应该落在 B 之前，而不是 B 的子树之后
  const nodes = [olNode('A', 1), olNode('B', 1), olNode('b1', 2), olNode('C', 1)]
  const target = siblingDropTarget(nodes, nodes[3].id, 1)
  eq(target, 1)
  eq(titles(moveNode(nodes, nodes[3].id, target)), ['1A', '1C', '1B', '2b1'])
})

test('outline: canReorder 判定有没有同级兄弟', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2), olNode('B', 1)]
  ok(canReorder(nodes, nodes[0].id), 'A 有 B 这个同级')
  ok(!canReorder(nodes, nodes[1].id), 'A1 是独子，拖不动')
  ok(!canReorder(nodes, '不存在'))
})

test('outline: canChangeLevel 与 changeLevel 的判定完全一致', () => {
  // C(2) 带一个 3 级子节点 D：降级会让 D 变成 4 级，必须整体拒绝
  const deep = [olNode('A', 1), olNode('B', 2), olNode('C', 2), olNode('D', 3)]
  ok(!canChangeLevel(deep, deep[2].id, 1), '子树会超上限时按钮应置灰')
  ok(changeLevel(deep, deep[2].id, 1, 1) === deep, 'changeLevel 也必须拒绝')
  // 反过来每一处允许的都必须真的生效（防止两处判定漂移）
  for (const nodes of [
    [olNode('A', 1), olNode('B', 2)],
    [olNode('A', 1), olNode('B', 1), olNode('C', 2)],
    [olNode('A', 1), olNode('B', 2), olNode('C', 3)],
  ]) {
    for (const node of nodes) {
      for (const delta of [-1, 1]) {
        const allowed = canChangeLevel(nodes, node.id, delta)
        const changed = changeLevel(nodes, node.id, delta, 1) !== nodes
        eq(changed, allowed, `${node.title} ${delta > 0 ? '降' : '升'}级：判定与执行必须一致`)
      }
    }
  }
})

test('outline: 同级排序时整棵子树跟着走', () => {
  // A(1) B(2) B1(3) B2(3) C(2)
  const nodes = [olNode('A', 1), olNode('B', 2), olNode('B1', 3), olNode('B2', 3), olNode('C', 2)]
  const target = siblingDropTarget(nodes, nodes[1].id, 4) // 把 B 移到 C 之后
  const moved = moveNode(nodes, nodes[1].id, target)
  eq(titles(moved), ['1A', '2C', '2B', '3B1', '3B2'])
})

test('outline: 只有自己一个兄弟时不许拖', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2)]
  eq(siblingDropTarget(nodes, nodes[1].id, 0), null)
  eq(siblingDropTarget(nodes, nodes[1].id, 2), null)
})

test('outline: subtreeRange 覆盖整棵子树', () => {
  const nodes = [olNode('A', 1), olNode('A1', 2), olNode('A1a', 3), olNode('A2', 2), olNode('B', 1)]
  eq(subtreeRange(nodes, 0), { start: 0, end: 4 })
  eq(subtreeRange(nodes, 1), { start: 1, end: 3 })
  eq(subtreeRange(nodes, 4), { start: 4, end: 5 })
})

test('outline: 段落标注——待同步 / 大纲外，草稿态一律不标', () => {
  const paragraphs = [olPara('p1', '甲'), olPara('p2', '乙'), olPara('p3', '丙')]
  const nodes = [
    { ...olNode('第一章', 1), paragraphIds: ['p1'], editedAt: 2000 },
    { ...olNode('第二章', 1), paragraphIds: ['p2'] },
  ]
  const adopted = { ...emptyOutline(), nodes, extractedAt: 1000, adopted: true }
  const marks = paragraphOutlineMarks(nodes, adopted, paragraphs)
  // p1 所属节点在提取后被改过 → 待同步；p3 不属于任何节点 → 大纲外；p2 正常
  eq([...marks.keys()].sort(), ['p1', 'p3'])
  eq(marks.get('p1'), 'stale')
  eq(marks.get('p3'), 'orphan')

  // 空段落不标：用户刚按回车新起一段、还没写内容时不该先看到「大纲外内容」
  eq(paragraphOutlineMarks([{ ...olNode('甲', 1), paragraphIds: ['p1'] }], adopted, [
    olPara('p1', '有内容'),
    olPara('p9', '   '),
  ]).size, 0)

  // 同一段被多个节点映射（章覆盖 1-3、节又覆盖第 2）：任一节点 stale 就要标
  // stale 必须放在**先出现**的节点上：旧实现是 last-wins（owner 恒取最后出现的节点），
  // 把 stale 放在后出现的节点上，旧代码同样会标出来，用例挡不住真正的回归。
  const multi = [
    { ...olNode('章', 1), paragraphIds: ['p1', 'p2'], editedAt: 2000 },
    { ...olNode('节', 2), paragraphIds: ['p2'] },
  ]
  eq(
    paragraphOutlineMarks(multi, { ...emptyOutline(), nodes: multi, extractedAt: 1000, adopted: true }, [
      olPara('p1', '甲'),
      olPara('p2', '乙'),
    ]).get('p2'),
    'stale',
  )

  // 反方向：stale 落在后出现的节点上也要标（first-wins 的实现会漏）
  const multiReverse = [
    { ...olNode('章', 1), paragraphIds: ['p1', 'p2'] },
    { ...olNode('节', 2), paragraphIds: ['p2'], editedAt: 2000 },
  ]
  eq(
    paragraphOutlineMarks(
      multiReverse,
      { ...emptyOutline(), nodes: multiReverse, extractedAt: 1000, adopted: true },
      [olPara('p1', '甲'), olPara('p2', '乙')],
    ).get('p2'),
    'stale',
  )

  // 草稿态：一个都不标（否则点一次提取就满屏标记）
  const draft = { ...adopted, adopted: false }
  eq(paragraphOutlineMarks(nodes, draft, paragraphs).size, 0)
  // 没有大纲：也不标（否则全篇都是「大纲外内容」）
  eq(paragraphOutlineMarks([], { ...adopted, nodes: [] }, paragraphs).size, 0)
})

test('outline: 标记已同步清掉 editedAt，标记随之消失；再编辑会回来', () => {
  const paragraphs = [olPara('p1', '甲')]
  const nodes = [{ ...olNode('第一章', 1), paragraphIds: ['p1'], editedAt: 2000 }]
  const outline = { ...emptyOutline(), nodes, extractedAt: 1000, adopted: true }
  eq(paragraphOutlineMarks(nodes, outline, paragraphs).get('p1'), 'stale')

  const synced = markNodeSynced(nodes, nodes[0].id)
  ok(synced !== nodes, '应产生新数组')
  eq(synced[0].editedAt, undefined)
  eq(paragraphOutlineMarks(synced, outline, paragraphs).size, 0)

  // 已经是同步态：原样返回同一引用（不写盘）
  ok(markNodeSynced(synced, synced[0].id) === synced)
  // 再编辑一次，标记回来
  eq(paragraphOutlineMarks(updateNode(synced, synced[0].id, { title: '改名' }, 3000), outline, paragraphs).get('p1'), 'stale')
})

test('outline: 派生状态 ok / stale / unwritten', () => {
  const adopted = { ...emptyOutline(), nodes: [olNode('A', 1, ['p1'])], extractedAt: 1000, adopted: true }
  // 有映射、没改过 → ok
  eq(nodeSyncState(adopted.nodes[0], adopted), 'ok')
  // 提取后改过 → stale
  const edited = { ...adopted, nodes: [{ ...adopted.nodes[0], editedAt: 2000 }] }
  eq(nodeSyncState(edited.nodes[0], edited), 'stale')
  // 没有映射 → unwritten
  eq(nodeSyncState(olNode('B', 1, []), adopted), 'unwritten')
  // 草稿态不标注：改过也是 ok
  const draft = { ...adopted, adopted: false, nodes: [{ ...adopted.nodes[0], editedAt: 2000 }] }
  eq(nodeSyncState(draft.nodes[0], draft), 'ok')
})

test('outline: 游离段落 = 不属于任何节点的正文', () => {
  const nodes = [olNode('A', 1, ['p1', 'p2'])]
  const paragraphs = [{ id: 'p1', text: 'a' }, { id: 'p2', text: 'b' }, { id: 'p3', text: 'c' }]
  eq([...mappedParagraphIds(nodes)], ['p1', 'p2'])
  eq([...orphanParagraphIds(nodes, paragraphs)], ['p3'])
  // 空段落不算游离：与正文侧标注共用 isOrphanParagraph，两处口径必须一致
  eq([...orphanParagraphIds(nodes, [...paragraphs, { id: 'p4', text: '   ' }])], ['p3'])
})

test('outline: 注入文本只含标题与层级（可选要点），不含正文', () => {
  const nodes = [olNode('第一章', 1), olNode('第一节', 2), olNode('第二节', 2)]
  nodes[1].note = '交代人物'
  const text = outlineToText(nodes)
  includes(text, '1. 第一章')
  includes(text, '  2. 第一节')
  // 默认不带要点
  excludes(text, '交代人物')
  includes(outlineToText(nodes, { includeNotes: true }), '要点：交代人物')
  eq(indentOf(1), 0)
  eq(indentOf(OUTLINE_MAX_LEVEL), OUTLINE_MAX_LEVEL - 1)
})

test('outline: 覆盖检查能发现游离段落与同级重复映射', () => {
  const paragraphs = [olPara('p1', '甲'), olPara('p2', '乙'), olPara('p3', '丙')]
  const nodes = [
    olNode('章', 1, ['p1', 'p2']),
    olNode('节一', 2, ['p1']),
    olNode('节二', 2, ['p1']),
  ]
  const coverage = outlineCoverage(nodes, paragraphs)
  eq(coverage.missing, [3])
  eq(coverage.overlaps, 1)
  eq(coverage.mapped, 2)
})

// ============================================================
// outline-extract.ts —— 提示词 / 截断 / JSON 解析与映射
// ============================================================

const olPara = (id, text) => ({ id, text })

test('outline: 检查层级范围、顺序和空段，拒绝跨章重提', () => {
  const paras = [olPara('a', '甲'), olPara('blank', '  '), olPara('b', '乙'), olPara('c', '丙')]
  const nodes = [olNode('甲章', 1, ['a', 'c']), olNode('甲节', 2, ['b', 'a']), olNode('乙章', 1, ['b'])]
  const coverage = outlineCoverage(nodes, paras)
  eq(coverage.total, 3)
  eq(coverage.missingParents, 1)
  eq(coverage.gaps, 1)
  eq(coverage.outOfOrder, 1)
  eq(outlineChapterScope(nodes, paras, 'a'), null)
})

test('outline-extract: 缺少正文的旧段落按空段处理，不占段号和覆盖数', async () => {
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: '{"nodes":[{"title":"章","paragraphs":[1]}]}' } }] }))
  try {
    const config = settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' })
    const paragraphs = [{ id: 'missing' }, olPara('a', '甲')]
    eq((await extractOutline({ settings: config, paragraphs: paragraphs.slice(0, 1) })).ok, false)
    const result = await extractOutline({ settings: config, paragraphs })
    eq(calls.length, 1)
    eq(result.covered, { used: 1, total: 1 })
    eq(result.nodes?.[0].paragraphIds, ['a'])
    eq(outlineCoverage(result.nodes, paragraphs).total, 1)
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 分批段号映射回原文，空段不发送，单段截断有记录', async () => {
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: '{"nodes":[{"title":"章","paragraphs":[1]}]}' } }] }))
  try {
    const progress = []
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 64000 }),
      paragraphs: [olPara('a', '甲'.repeat(13000)), olPara('empty', '  '), olPara('b', '乙'.repeat(12000))],
      onProgress: (step) => progress.push(step),
    })
    eq(result.nodes?.map((node) => node.paragraphIds), [['a'], ['b']])
    eq(result.clippedParagraphIds, ['a'])
    eq(result.covered, { used: 2, total: 2 })
    eq(progress, [{ batch: 1, total: 2 }, { batch: 2, total: 2 }])
    eq(calls.length, 2)
    includes(JSON.parse(calls[1].init.body).messages[1].content, '【第 1 段】乙')
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 其他章节已占满或超过额度时给出可执行提示，不发请求', async () => {
  const calls = stubFetch(() => jsonResponse({ choices: [] }))
  try {
    for (const retainedNodes of [OUTLINE_MAX_NODES, OUTLINE_MAX_NODES + 1]) {
      const result = await extractOutline({ retainedNodes, paragraphs: [olPara('a', '本章')],
        settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }) })
      eq(result.ok, false)
      includes(result.error.message, '先精简其他章节')
      excludes(result.error.message, '最多可容纳')
    }
    eq(calls.length, 0)
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 窗口不足或批次过多不发请求，单批条目超限不静默截断', async () => {
  const nodes = Array.from({ length: OUTLINE_MAX_NODES + 1 }, () => ({ title: '章', paragraphs: [1] }))
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: JSON.stringify({ nodes }) } }] }))
  const config = settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 4000, maxTokens: 2000 })
  try {
    const paragraphs = [olPara('p', '正文')]
    eq((await extractOutline({ settings: { ...config, maxTokens: 4000 }, paragraphs })).error?.kind, 'context')
    const many = nodes.map((_, i) => olPara(String(i), '字'.repeat(2000)))
    eq((await extractOutline({ settings: config, paragraphs: many })).error?.kind, 'context')
    eq(calls.length, 0)
    eq((await extractOutline({ settings: config, paragraphs })).error?.kind, 'context')
    eq(calls.length, 1)
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 提示词要求 JSON + 层级 + 段落映射', () => {
  const messages = buildOutlineMessages([olPara('p1', '第一段'), olPara('p2', '第二段')])
  eq(messages.length, 2)
  eq(messages[0].role, 'system')
  includes(messages[0].content, 'JSON')
  includes(messages[0].content, '"level"')
  includes(messages[0].content, '"paragraphs"')
  includes(messages[1].content, '【第 1 段】第一段')
  includes(messages[1].content, '共 2 段')
})

test('outline-extract: 正文超长时截断并标记，不静默丢内容', () => {
  // 单段超长：截到 OUTLINE_PARA_MAX_CHARS 并标 truncated（不能整段几十万字发出去）
  const long = 'x'.repeat(OUTLINE_INPUT_MAX_CHARS)
  const single = fitParagraphs([olPara('p1', long)])
  eq(single.used.length, 1)
  eq(single.truncated, true)
  ok(Array.from(single.used[0].text).length <= OUTLINE_PARA_MAX_CHARS + 1, '超长单段应被截断')

  // 多段累计超预算：后面的段落被丢掉并标记
  const many = Array.from({ length: 20 }, (_, i) => olPara(`p${i}`, 'x'.repeat(5000)))
  const fit = fitParagraphs(many)
  ok(fit.used.length < many.length, '累计超预算时应有段落被丢掉')
  eq(fit.truncated, true)

  // 正常长度：全部保留、不标截断
  const small = fitParagraphs([olPara('p1', '短'), olPara('p2', '也短')])
  eq(small.used.length, 2)
  eq(small.truncated, false)
})

test('outline-extract: 从带说明文字 / 代码块的返回里抠出 JSON', () => {
  eq(parseModelJson('{"nodes":[]}'), { nodes: [] })
  eq(parseModelJson('好的，结果如下：\n{"nodes":[{"title":"A"}]}\n以上。'), { nodes: [{ title: 'A' }] })
  eq(parseModelJson('```json\n{"nodes":[{"title":"B"}]}\n```'), { nodes: [{ title: 'B' }] })
  // 代码块 + 前后说明同时出现时，优先用代码块里的 JSON
  eq(parseModelJson('说明\n```json\n{"nodes":[{"title":"C"}]}\n```\n结尾'), { nodes: [{ title: 'C' }] })
  // 没有代码块但 JSON 前面有 `{` 以外的花括号干扰：仍能取到最外层对象
  eq(parseModelJson('前缀 {"nodes":[]} 后缀'), { nodes: [] })
  eq(parseModelJson('完全不是 JSON'), null)
  eq(parseModelJson(''), null)
  // 模型直接返回顶层数组时也要能解析（nodesFromModelJson 支持数组）
  eq(parseModelJson('[{"title":"A"}]'), [{ title: 'A' }])
  // 截断的 JSON 不能崩
  eq(parseModelJson('{"nodes":[{"title":'), null)
})

test('outline-extract: 段落序号转 id（越界 / 重复 / 非数字都丢掉）', () => {
  const paragraphs = [olPara('p1', 'a'), olPara('p2', 'b'), olPara('p3', 'c')]
  eq(mapParagraphIndexes([1, 3], paragraphs), ['p1', 'p3'])
  eq(mapParagraphIndexes([1, 1, 9, 0, -1, 'x'], paragraphs), ['p1'])
  // Number(true)===1、Number(['2'])===2：强转会把脏输入误当成合法序号
  eq(mapParagraphIndexes([true, ['2'], false, '2'], paragraphs), ['p2'])
  eq(mapParagraphIndexes('bad', paragraphs), [])
})

test('outline-extract: 模型 JSON → 节点（序号映射按实际发送的段落）', () => {
  const used = [olPara('p1', 'a'), olPara('p2', 'b')]
  const nodes = nodesFromModelJson(
    {
      nodes: [
        { title: '第一章', level: 1, paragraphs: [1, 2] },
        { title: '第二章', level: 1, paragraphs: [99] },
        { title: '', level: 1, paragraphs: [1] },
      ],
    },
    used,
  )
  eq(nodes.length, 2) // 空标题被丢掉
  eq(nodes[0].paragraphIds, ['p1', 'p2'])
  eq(nodes[1].paragraphIds, [])
  eq(nodes[1].title, '第二章')
  // 顶层就是数组也能吃
  eq(nodesFromModelJson([{ title: 'X', level: 1, paragraphs: [1] }], used).length, 1)
  // 完全不像的数据：空
  eq(nodesFromModelJson(null, used), [])
  eq(nodesFromModelJson({ nodes: 'bad' }, used), [])
})


test('outline-extract: 模型直接返回顶层数组时也能解析出节点', async () => {
  // 必须是**两个以上**对象的数组 + 带说明文字：
  // 只有一个对象时，{} 分支从第一个 { 切到最后一个 } 正好是合法对象，数组边界就不是唯一途径。
  const content =
    '结果如下：[{"title":"第一章","level":1,"paragraphs":[1]},{"title":"第二章","level":1,"paragraphs":[1]}] 以上。'
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content } }] }))
  try {
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      paragraphs: [olPara('p1', '正文')],
    })
    eq(calls.length, 1)
    eq(result.ok, true)
    eq(result.nodes?.map((n) => n.title), ['第一章', '第二章'])
    eq(result.nodes?.[0].paragraphIds, ['p1'])
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 超时给出「超时」提示，且与主动取消区分', async () => {
  // fetch 挂住直到被 abort：模拟服务端不响应
  stubFetch((_url, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })
  })
  try {
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      paragraphs: [olPara('p1', '正文')],
      timeoutMs: 30,
    })
    eq(result.ok, false)
    includes(result.error?.message ?? '', '超时')
    eq(result.error?.kind, 'network')
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 主动取消与超时的提示不同', async () => {
  // 超时：让 fetch 挂住，靠 AbortSignal 触发；这里直接把超时压到 0 太长，改为
  // 用「已 abort 的 signal」验证主动取消分支，并用 network 错误验证超时文案差异
  const controller = new AbortController()
  controller.abort()
  // 打桩要模拟真实 fetch 对已 abort signal 的行为：立即 reject AbortError
  stubFetch((_url, init) => {
    if (init?.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError')
    }
    return jsonResponse({ choices: [{ message: { content: '{"nodes":[]}' } }] })
  })
  try {
    const aborted = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      paragraphs: [olPara('p1', '正文')],
      signal: controller.signal,
    })
    eq(aborted.ok, false)
    // 主动取消的文案必须说「取消」，不能误报成超时/网络错误
    includes(aborted.error?.message ?? '', '取消')
    excludes(aborted.error?.message ?? '', '超时')
  } finally {
    restoreFetch()
  }
})

test('outline-extract: 提示词要求父级覆盖子级段落（否则章节映射为空、无法定位）', () => {
  const paragraphs = [olPara('p1', '甲'), olPara('p2', '乙')]
  const [system] = buildOutlineMessages(paragraphs)
  // 不写死这条，模型会给父级留空 paragraphs → 每个章显示「尚无正文 / 0 段」，
  // 「跳到正文」按钮消失，层级大纲等于没有定位能力
  includes(system.content, '父级必须覆盖它下面所有子级的段落')
  // 「不重叠」只约束同一层，别把父级也框进去
  includes(system.content, '同一层的条目之间不重叠')
  includes(system.content, '父级则重复列出子级的段落')
})

// ---------------- 大文章：上下文窗口与输出截断 ----------------

test('大文章：提取按 contextWindow 折算预算，小窗口不会硬塞 24k 字', () => {
  const mk = (n, len) => Array.from({ length: n }, (_, i) => olPara(`p${i}`, '字'.repeat(len)))
  const paras = mk(600, 65) // 约 3.9 万字

  // 小窗口：只装得下很少几段
  const small = outlineTokenBudget(settings({ contextWindow: 8000, maxTokens: 2000 }))
  const smallFit = fitParagraphs(paras, small)
  ok(small < 8000, '小窗口预算必须小于窗口本身')
  // 6000 可用 token / 每段约 70 token ≈ 78 段；关键是**明显少于** 24k 字符闸门能装的段数
  ok(smallFit.used.length <= 80, `8000 窗口不该塞 ${smallFit.used.length} 段`)
  eq(smallFit.truncated, true)

  // 大窗口：受 24k 字符闸门约束，但比小窗口多得多
  const big = outlineTokenBudget(settings({ contextWindow: 128000, maxTokens: 2000 }))
  const bigFit = fitParagraphs(paras, big)
  ok(bigFit.used.length > smallFit.used.length, '大窗口应该能带上更多段')

  // 送出去的正文 token 不能超过预算，否则就是这次要修的 400
  const sent = estimateTokensOfParagraphs(smallFit.used) + smallFit.used.length * 10
  ok(sent <= small, `送入 ${sent} tokens 超过预算 ${small}`)
})

test('大文章：extractOutline 真的按窗口预算裁剪（端到端，不是只测预算函数）', async () => {
  const calls = stubFetch(() =>
    jsonResponse({ choices: [{ message: { content: '{"nodes":[{"title":"A","level":1,"paragraphs":[1]}]}' }, finish_reason: 'stop' }] }),
  )
  try {
    const paras = Array.from({ length: 600 }, (_, i) => olPara(`p${i}`, `编号${i}` + '字'.repeat(65)))
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 8000, maxTokens: 2000 }),
      paragraphs: paras,
    })
    eq(result.ok, true)
    eq(result.truncated, false)
    eq(result.covered?.used, paras.length)
    // 只按 24k 字符切会发两批，8k 的窗口还会进一步限制每批段数。
    ok(calls.length > 2, `8000 窗口应拆成两批以上，实际 ${calls.length} 批`)
    const sent = []
    for (const [index, call] of calls.entries()) {
      const body = JSON.parse(call.init.body)
      const promptTokens = body.messages.reduce((n, m) => n + estimateTokens(m.content) + MESSAGE_OVERHEAD_TOKENS, 0)
      ok(promptTokens + body.max_tokens <= 8000, `第 ${index + 1} 批 ${promptTokens} + ${body.max_tokens} 超出 8000`)
      const matches = body.messages[1].content.matchAll(/^【第 (\d+) 段】(.+)$/gm)
      let number = 0
      for (const match of matches) {
        eq(Number(match[1]), ++number)
        sent.push(match[2])
      }
      ok(number > 0, `第 ${index + 1} 批没有正文`)
    }
    eq(sent, paras.map((p) => p.text))
  } finally {
    restoreFetch()
  }
})

test('大文章：检查与提取各用自己提示词的开销做预留', () => {
  // 检查的提示词比提取短一截；套用提取那份会每次白扣几百 token（少送几段正文）
  ok(CHECK_RESERVE_TOKENS > 0, '预留不能是 0')
  ok(
    CHECK_RESERVE_TOKENS < OUTLINE_RESERVE_TOKENS,
    `检查预留 ${CHECK_RESERVE_TOKENS} 应小于提取预留 ${OUTLINE_RESERVE_TOKENS}`,
  )
})

test('大文章：检查场景的预算要扣掉大纲本身占的 token', async () => {
  // 60 条中等长度节点 ≈ 上千 token：不扣掉的话小窗口下正文按满额发出去仍会超窗口
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    id: `n${i}`,
    title: `第${i}章：这是一个长度中等的条目标题用来占预算`,
    level: 1,
    paragraphIds: [],
  }))
  const calls = stubFetch(() =>
    jsonResponse({ choices: [{ message: { content: '{"summary":"ok","issues":[]}' }, finish_reason: 'stop' }] }),
  )
  try {
    await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 8000, maxTokens: 2000 }),
      nodes,
      paragraphs: Array.from({ length: 400 }, (_, i) => olPara(`p${i}`, '字'.repeat(65))),
    })
    const body = JSON.parse(calls[0].init.body)
    const promptTokens = body.messages.reduce((n, m) => n + estimateTokens(m.content), 0)
    ok(promptTokens + body.max_tokens <= 8000, `检查请求 prompt ${promptTokens} + max_tokens ${body.max_tokens} 超出 8000`)
  } finally {
    restoreFetch()
  }
})

test('大文章：大纲自己就把窗口吃满时，不再发一次必然 400 的请求', async () => {
  const nodes = Array.from({ length: 200 }, (_, i) => ({
    id: `n${i}`,
    title: `第${i}章：这是一个长度中等的条目标题，用来把预算占满`,
    level: 1,
    paragraphIds: [],
  }))
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: '{"summary":"ok","issues":[]}' } }] }))
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', contextWindow: 4000, maxTokens: 2000 }),
      nodes,
      paragraphs: [olPara('p1', '字'.repeat(200))],
    })
    eq(result.ok, false)
    eq(result.error?.kind, 'context')
    includes(result.error?.message ?? '', '大纲太长')
    // 关键：一个请求都不该发出去
    eq(calls.length, 0)
  } finally {
    restoreFetch()
  }
})

test('大文章：一段都放不下时仍带上第一段，不返回空提示词', () => {
  const paras = [olPara('p1', '字'.repeat(5000)), olPara('p2', '字'.repeat(5000))]
  const fit = fitParagraphs(paras, 300)
  eq(fit.used.length, 1)
  eq(fit.truncated, true)
  ok(estimateTokens(fit.used[0].text) <= 300 + 200, '兜底那一段要被裁到预算量级')
})

test('大文章：上下文超长被判成 context，而不是「模型名不对」', () => {
  // OpenAI 原文里带 model 字样，旧实现会误判成模型名错误
  const openai = classifyHttpError(
    400,
    JSON.stringify({
      error: {
        message:
          "This model's maximum context length is 8192 tokens. However, your messages resulted in 26000 tokens. Please reduce the length of the messages.",
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
      },
    }),
  )
  eq(openai.kind, 'context')
  includes(openai.message, '上下文窗口')

  for (const body of [
    '{"error":{"message":"maximum context length exceeded"}}',
    '{"error":{"message":"输入过长，请缩短后重试"}}',
    '{"error":{"message":"prompt is too long: 26000 tokens > 8192"}}',
  ]) {
    eq(classifyHttpError(400, body).kind, 'context')
  }
  // 真的模型名错误不能被抢走
  eq(classifyHttpError(400, '{"error":{"message":"model_not_found"}}').kind, 'model')
  // 输出长度超限是另一回事：提示用户去调 max_tokens，不能说成「输入超出上下文窗口」
  eq(
    classifyHttpError(400, '{"error":{"message":"max_tokens exceeds the maximum allowed value"}}').kind,
    'unknown',
  )
})

test('大文章：输出被截断（finish_reason=length）时报得出原因', async () => {
  stubFetch(() =>
    jsonResponse({
      choices: [
        {
          message: { content: '{"nodes":[{"title":"第一章","level":1,"paragraphs":[1,2' },
          finish_reason: 'length',
        },
      ],
    }),
  )
  try {
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      paragraphs: [olPara('p1', '正文一'), olPara('p2', '正文二')],
    })
    eq(result.ok, false)
    // 不能报「无法解析」：那会让用户以为是模型能力问题
    eq(result.error?.kind, 'context')
    includes(result.error?.message ?? '', '截断')
  } finally {
    restoreFetch()
  }
})

test('大文章：finish_reason=max_tokens（Anthropic 口径）同样算输出截断', async () => {
  stubFetch(() =>
    jsonResponse({
      choices: [{ message: { content: '{"nodes":[{"title":"A"' }, finish_reason: 'max_tokens' }],
    }),
  )
  try {
    const result = await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      paragraphs: [olPara('p1', '正文')],
    })
    eq(result.ok, false)
    eq(result.error?.kind, 'context')
  } finally {
    restoreFetch()
  }
})

test('大文章：请求里带上 max_tokens，不再由厂商默认值决定输出长度', async () => {
  const calls = stubFetch(() =>
    jsonResponse({ choices: [{ message: { content: '{"nodes":[{"title":"A","level":1,"paragraphs":[1]}]}' }, finish_reason: 'stop' }] }),
  )
  try {
    await extractOutline({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm', maxTokens: 3000 }),
      paragraphs: [olPara('p1', '正文')],
    })
    const body = JSON.parse(calls[0].init.body)
    eq(body.max_tokens, 3000)
  } finally {
    restoreFetch()
  }
})

// ---------------- 语义偏离检查 ----------------

test('outline-check: 提示词带条目编号与正文段号，并声明检查规则', () => {
  const nodes = [olNode('第一章 清晨', 1), olNode('豆浆摊', 2), olNode('第二章 归途', 1)]
  const paragraphs = [olPara('p1', '甲段'), olPara('p2', '乙段')]
  const [system, user] = buildOutlineCheckMessages(nodes, paragraphs)
  eq(system.role, 'system')
  eq(user.role, 'user')
  // 条目编号是模型回指「哪一条」的唯一坐标系，必须显式出现
  includes(user.content, '#1 第一章 清晨')
  includes(user.content, '  #2 豆浆摊')
  includes(user.content, '#3 第二章 归途')
  includes(user.content, '【第 1 段】甲段')
  includes(user.content, '【第 2 段】乙段')
  // 规则：只判内容一致性、不给改写稿、没偏离就别硬找
  includes(system.content, '不要评判文笔')
  includes(system.content, '空数组')
  includes(system.content, '不要给改写稿')
  includes(system.content, 'severity')
})

test('outline-check: 清洗模型返回（序号映射 / 越界丢弃 / severity 归一 / 截断）', () => {
  const nodes = [olNode('第一章', 1), olNode('第二章', 1)]
  const [firstId, secondId] = nodes.map((n) => n.id)
  const payload = normalizeCheckPayload(
    {
      summary: '总体还行',
      issues: [
        { node: 2, severity: 'major', detail: '第二节写成了心理活动' },
        { node: 0, severity: 'minor', detail: '一二章之间转折偏快' },
        // 越界 / 非整数 / 缺说明：都丢掉
        { node: 9, severity: 'major', detail: '不该出现' },
        { node: 1.5, severity: 'major', detail: '不该出现' },
        { node: 1, severity: 'major' },
        // severity 非法 → 按 minor
        { node: 1, severity: '严重', detail: '措辞偏书面' },
      ],
    },
    nodes,
  )
  eq(payload.summary, '总体还行')
  eq(payload.issues.map((i) => [i.nodeId, i.severity]), [
    [secondId, 'major'],
    [null, 'minor'],
    [firstId, 'minor'],
  ])
  eq(payload.issues[0].nodeTitle, '第二章')
  // 0 表示整体问题，没有关联节点
  eq(payload.issues[1].nodeTitle, '')
})

test('outline-check: 脏输入不崩，空结果也能识别', () => {
  const nodes = [olNode('第一章', 1)]
  eq(normalizeCheckPayload(null, nodes), { summary: '', issues: [] })
  eq(normalizeCheckPayload({ issues: 'nope' }, nodes), { summary: '', issues: [] })
  // 超长 summary / detail 截断
  const clipped = normalizeCheckPayload(
    { summary: 'x'.repeat(500), issues: [{ node: 1, detail: 'y'.repeat(500) }] },
    nodes,
  )
  ok(Array.from(clipped.summary).length <= 300, 'summary 应截断到 300 字')
  ok(Array.from(clipped.issues[0].detail).length <= 200, 'detail 应截断到 200 字')
  // 条数上限
  const many = normalizeCheckPayload(
    { issues: Array.from({ length: 40 }, () => ({ node: 1, detail: '偏了' })) },
    nodes,
  )
  eq(many.issues.length, 20)
})

test('outline-check: 没有大纲 / 正文为空 / 没配置时不发请求', async () => {
  const calls = stubFetch(() => jsonResponse({ choices: [{ message: { content: '{}' } }] }))
  try {
    const noNodes = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [],
      paragraphs: [olPara('p1', '正文')],
    })
    eq(noNodes.ok, false)
    includes(noNodes.error?.message ?? '', '还没有大纲')

    const emptyBody = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '   ')],
    })
    eq(emptyBody.ok, false)
    includes(emptyBody.error?.message ?? '', '正文还是空的')

    const noConfig = await checkOutlineDeviation({
      settings: settings({ baseUrl: '', apiKey: '', model: '' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '正文')],
    })
    eq(noConfig.ok, false)
    includes(noConfig.error?.message ?? '', '还没有配置')
    // 三条守卫都必须在发请求之前返回
    eq(calls.length, 0)
  } finally {
    restoreFetch()
  }
})

test('outline-check: 正常返回解析出结论与问题', async () => {
  const calls = stubFetch(() =>
    jsonResponse({
      choices: [
        {
          message: {
            content: '检查完毕：\n```json\n{"summary":"第二节偏了","issues":[{"node":2,"severity":"major","detail":"写成了心理活动"}]}\n```',
          },
        },
      ],
    }),
  )
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1), olNode('豆浆摊', 2)],
      paragraphs: [olPara('p1', '正文一'), olPara('p2', '正文二')],
    })
    eq(calls.length, 1)
    eq(result.ok, true)
    eq(result.summary, '第二节偏了')
    eq(result.issues?.[0].nodeTitle, '豆浆摊')
    eq(result.issues?.[0].severity, 'major')
    eq(result.truncated, false)
    // 非流式：请求体里 stream 必须是 false，否则拿到的是 SSE
    const body = JSON.parse(calls[0].init.body)
    eq(body.stream, false)
    eq(body.model, 'm')
  } finally {
    restoreFetch()
  }
})

test('outline-check: 长文按段落截断并如实报告覆盖范围', async () => {
  const calls = stubFetch(() =>
    jsonResponse({ choices: [{ message: { content: '{"summary":"ok","issues":[]}' } }] }),
  )
  try {
    const many = Array.from({ length: 30 }, (_, i) => olPara(`p${i}`, 'x'.repeat(2000)))
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: many,
    })
    eq(result.ok, true)
    eq(result.truncated, true)
    ok(result.covered.used < result.covered.total, '应只覆盖前面若干段')
    eq(result.covered.total, 30)
    // 发出去的请求里不能出现没覆盖到的段落
    const sent = JSON.parse(calls[0].init.body).messages[1].content
    ok(!sent.includes(`【第 ${result.covered.used + 1} 段】`), '未覆盖的段落不该出现在请求里')
  } finally {
    restoreFetch()
  }
})

test('outline-check: 返回不可解析时给出 parse 错误，不假装通过', async () => {
  stubFetch(() => jsonResponse({ choices: [{ message: { content: '我觉得还行' } }] }))
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '正文')],
    })
    eq(result.ok, false)
    eq(result.error?.kind, 'parse')
  } finally {
    restoreFetch()
  }
  // 空对象（既没 summary 也没 issues）不能当成「一切正常」
  stubFetch(() => jsonResponse({ choices: [{ message: { content: '{}' } }] }))
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '正文')],
    })
    eq(result.ok, false)
    eq(result.error?.kind, 'parse')
  } finally {
    restoreFetch()
  }
})

test('outline-check: 超时与主动取消的提示不同', async () => {
  stubFetch((_url, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })
  })
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '正文')],
      timeoutMs: 30,
    })
    eq(result.ok, false)
    includes(result.error?.message ?? '', '超时')
  } finally {
    restoreFetch()
  }

  const controller = new AbortController()
  controller.abort()
  stubFetch((_url, init) => {
    if (init?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    return jsonResponse({ choices: [{ message: { content: '{}' } }] })
  })
  try {
    const result = await checkOutlineDeviation({
      settings: settings({ baseUrl: 'https://x.test/v1', apiKey: 'k', model: 'm' }),
      nodes: [olNode('第一章', 1)],
      paragraphs: [olPara('p1', '正文')],
      signal: controller.signal,
    })
    eq(result.ok, false)
    includes(result.error?.message ?? '', '取消')
  } finally {
    restoreFetch()
  }
})

test('outline-check: 被忽略的问题不再让节点显示「跑偏」', () => {
  const issues = [
    { id: 'i-0', nodeId: 'o-第一章', nodeTitle: '第一章', severity: 'major', detail: '偏了' },
    { id: 'i-1', nodeId: null, nodeTitle: '', severity: 'minor', detail: '整体略快' },
  ]
  eq([...deviatingNodeIds(issues, [])], ['o-第一章'])
  eq([...deviatingNodeIds(issues, ['i-0'])], [])
})

// ---------------- diff（修订对比） ----------------

test('diff: 中英文混排切词汉字逐字、英文整词保留', () => {
  eq(tokenizeForDiff('润色 AI editor 工具'), ['润', '色', ' ', 'AI', ' ', 'editor', ' ', '工', '具'])
  eq(tokenizeForDiff("don't break"), ["don't", ' ', 'break'])
})

test('diff: 中文逐字增删与拼接不变量严格成立', () => {
  const before = '今天的天气非常非常好，适合出门散步。'
  const after = '今天的天气格外好，非常适合出门散步！'
  const parts = diffText(before, after)

  const reconstructedBefore = parts
    .filter((p) => p.op !== 'insert')
    .map((p) => p.text)
    .join('')
  const reconstructedAfter = parts
    .filter((p) => p.op !== 'delete')
    .map((p) => p.text)
    .join('')

  eq(reconstructedBefore, before)
  eq(reconstructedAfter, after)
  ok(parts.some((p) => p.op === 'delete' && p.text.includes('非常非常')))
  ok(parts.some((p) => p.op === 'insert' && p.text.includes('格外')))
})

test('diff: 相同文本与空文本边界', () => {
  eq(diffText('', ''), [])
  eq(diffText('一样', '一样'), [{ op: 'equal', text: '一样' }])
  eq(diffText('', '新增'), [{ op: 'insert', text: '新增' }])
  eq(diffText('删除', ''), [{ op: 'delete', text: '删除' }])
})

test('diff: 超长段落自动降级到句级 diff，仍保持拼接不变量且不卡顿', () => {
  const unitA = '第一句内容保持不变。第二句需要改写一下。第三句收尾。'
  const unitB = '第一句内容保持不变。第二句换成了全新表达！第三句收尾。'
  // 构造超过 MAX_LCS_CELLS（约 500x500）的中间差异段，触发句级降级
  const before = Array.from({ length: 40 }, (_, i) => `段${i}：${unitA}`).join('')
  const after = Array.from({ length: 40 }, (_, i) => `段${i}：${unitB}`).join('')
  const parts = diffText(before, after)

  const reconstructedBefore = parts
    .filter((p) => p.op !== 'insert')
    .map((p) => p.text)
    .join('')
  const reconstructedAfter = parts
    .filter((p) => p.op !== 'delete')
    .map((p) => p.text)
    .join('')

  eq(reconstructedBefore, before)
  eq(reconstructedAfter, after)
  ok(parts.some((p) => p.op === 'equal'))
  ok(parts.some((p) => p.op === 'delete'))
  ok(parts.some((p) => p.op === 'insert'))
})

test('diff: diffStats 计算字数与增减差值', () => {
  eq(diffStats('  原文四字  ', '改写后六个字'), {
    beforeChars: 4,
    afterChars: 6,
    deltaChars: 2,
    hasChanges: true,
  })
  eq(diffStats('未改动', '未改动'), {
    beforeChars: 3,
    afterChars: 3,
    deltaChars: 0,
    hasChanges: false,
  })
})

// ---------------- export（文档导出） ----------------

test('export: exportFileName 清洗非法路径字符、首尾点号并按码点截断', () => {
  eq(exportFileName('第一章：风起/云涌*?', 'md'), '第一章：风起 云涌.md')
  eq(exportFileName('   ', 'txt'), '未命名文档.txt')
  eq(exportFileName('...', 'txt'), '未命名文档.txt')
  eq(exportFileName('..草稿..', 'md'), '草稿.md')
  // 79 个字符 + 1 个非 BMP emoji（占 2 UTF-16 码元）：按码点截断应保留完整字符（无孤立代理项）
  const withEmoji = `${'a'.repeat(79)}🖋`
  const name = exportFileName(withEmoji, 'md')
  const hasLoneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(name)
  ok(!hasLoneSurrogate, '按字符截断不应产生孤立 UTF-16 代理项')
  eq(name, `${'a'.repeat(79)}🖋.md`)
})

test('export: formatDocExport 区分 txt 与 md 格式', () => {
  const sample = {
    title: '夜行记',
    paragraphs: [
      { id: 'p1', text: '第一段。' },
      { id: 'p2', text: '第二段。' },
    ],
  }
  eq(formatDocExport(sample, 'txt'), '第一段。\n\n第二段。')
  eq(formatDocExport(sample, 'md'), '# 夜行记\n\n第一段。\n\n第二段。')
  eq(formatDocExport({ title: '   ', paragraphs: sample.paragraphs }, 'md'), '第一段。\n\n第二段。')
})

// ---------------- backup（整库导出与导入） ----------------

function sampleBackupEntries() {
  return [
    {
      doc: {
        id: 'd-1',
        title: '山海经笔记',
        paragraphs: [
          { id: 'p-1', text: '第一段正文。' },
          { id: 'p-2', text: '第二段正文。' },
        ],
        createdAt: 1700000000000,
        updatedAt: 1700000010000,
      },
      context: {
        version: 1,
        cards: [
          { id: 'c-1', kind: 'note', label: '风格提示', text: '保持克制', source: 'user', enabled: true },
          { id: 'c-2', kind: 'paragraphs', label: '首段', paragraphIds: ['p-1'], source: 'user', enabled: true },
        ],
        autoExcluded: ['p-2'],
      },
      outline: {
        version: 1,
        nodes: [{ id: 'o-1', title: '开篇', level: 1, paragraphIds: ['p-1', 'p-2'], note: '交代背景' }],
        sourceSig: '2:6,6:第一段正文。',
        extractedAt: 1700000005000,
        adopted: true,
      },
    },
  ]
}

test('backup: buildLibraryBackup 默认剥离 API Key，显式开启才保留', () => {
  const settings = { ...DEFAULT_SETTINGS, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret', model: 'm1' }
  const stripped = buildLibraryBackup({ docs: sampleBackupEntries(), settings, now: 1700000000000 })
  eq(stripped.app, BACKUP_APP)
  eq(stripped.version, BACKUP_VERSION)
  eq(stripped.includesApiKey, false)
  eq(stripped.settings.apiKey, '')
  eq(stripped.settings.baseUrl, 'https://api.example.com/v1')

  const withKey = buildLibraryBackup({
    docs: sampleBackupEntries(),
    settings,
    includeApiKey: true,
    now: 1700000000000,
  })
  eq(withKey.includesApiKey, true)
  eq(withKey.settings.apiKey, 'sk-secret')
})

function sampleVersion() {
  return {
    id: 'v-1',
    name: '原稿',
    savedAt: 1700000000000,
    title: '旧标题',
    paragraphs: [{ id: 'old', text: '已从当前稿删掉的一段' }],
    activeParagraphId: 'old',
    automatic: false,
  }
}

test('versions: 整库备份保留旧稿独有的段落、光标和自动版本，且不保留额外字段', () => {
  const docs = sampleBackupEntries()
  const original = sampleVersion()
  docs[0].versions = [
    { ...sampleVersion(), id: 'v-2', automatic: true, activeParagraphId: 'gone' },
    { ...sampleVersion(), apiKey: 'secret' },
  ]
  const backup = buildLibraryBackup({ docs, settings: DEFAULT_SETTINGS })
  docs[0].versions[1].paragraphs[0].text = '修改输入不能污染已导出的快照'
  const text = serializeLibraryBackup(backup)
  excludes(text, 'secret')
  const parsed = parseLibraryBackup(text)
  ok(parsed.ok)
  eq(summarizeLibraryBackup(parsed.backup).versionCount, 2)
  const { entries } = resolveBackupImportEntries(parsed.backup.docs, new Set(['d-1']), 'merge', () => 'copy')
  eq(entries[0].versions, [{ ...original, id: 'v-2', automatic: true, activeParagraphId: null }, original])
})

test('versions: 旧备份没有版本，损坏、空白或标识重复的历史必须拒绝导入', () => {
  const [entry] = sampleBackupEntries()
  const parse = (versions) => parseLibraryBackup(JSON.stringify({
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    docs: [{ ...entry, versions }],
  }))
  const legacy = parse(undefined)
  eq(legacy.ok, true, legacy.error)
  eq(legacy.backup.docs[0].versions, [])
  const v = sampleVersion()
  for (const invalid of [
    null, {}, [null], [v, v], [{ ...v, id: '' }], [{ ...v, name: ' ' }],
    [{ ...v, name: '长'.repeat(VERSION_NAME_MAX + 1) }], [{ ...v, savedAt: 0 }],
    [{ ...v, paragraphs: [] }], [{ ...v, paragraphs: [...v.paragraphs, ...v.paragraphs] }],
    [{ ...v, paragraphs: [...v.paragraphs, { id: 'bad', text: 1 }] }],
  ]) {
    const result = parse(invalid)
    eq(result.ok, false)
    includes(result.error, '历史版本')
  }
})

test('versions: 旧稿段数超过普通导入上限时也保留末段', () => {
  const paragraphs = Array.from({ length: BACKUP_MAX_PARAS_PER_DOC + 1 }, (_, i) => ({ id: `id-${i}`, text: `${i}` }))
  const docs = sampleBackupEntries()
  docs[0].versions = [{ ...sampleVersion(), paragraphs }]
  const parsed = parseLibraryBackup(JSON.stringify({ app: BACKUP_APP, version: BACKUP_VERSION, docs }))
  ok(parsed.ok)
  eq(parsed.backup.docs[0].versions[0].paragraphs.at(-1), paragraphs.at(-1))
})

test('versions: 备份导出和导入在复制旧稿前检查篇内版本数、单版本段数和跨文档总段数', () => {
  const [entry] = sampleBackupEntries()
  const checkRejected = (docs, hint) => {
    const parsed = parseLibraryBackup(JSON.stringify({ app: BACKUP_APP, version: BACKUP_VERSION, docs }))
    eq(parsed.ok, false)
    includes(parsed.error, hint)
    let failure
    try {
      buildLibraryBackup({ docs, settings: DEFAULT_SETTINGS })
    } catch (error) {
      failure = error
    }
    ok(failure instanceof VersionBackupError)
    includes(failure.message, hint)
  }

  const versions = Array.from({ length: BACKUP_MAX_VERSIONS_PER_DOC }, (_, i) => ({ ...sampleVersion(), id: `${i}` }))
  const atLimit = buildLibraryBackup({ docs: [{ ...entry, versions }], settings: DEFAULT_SETTINGS })
  const parsed = parseLibraryBackup(serializeLibraryBackup(atLimit))
  ok(parsed.ok, parsed.error)
  eq(parsed.backup.docs[0].versions.length, BACKUP_MAX_VERSIONS_PER_DOC)
  checkRejected([{ ...entry, versions: [...versions, sampleVersion()] }], '每篇文档')

  // 用空槽模拟超大数组，若先逐段清洗，会误报“数据损坏”。
  const manuscript = (count) => ({ ...entry, versions: [{ ...sampleVersion(), paragraphs: Array(count) }] })
  checkRejected([manuscript(BACKUP_MAX_PARAS_PER_VERSION + 1)], '单个历史版本')
  const full = Math.floor(BACKUP_MAX_VERSION_PARAS / BACKUP_MAX_PARAS_PER_VERSION)
  const docs = Array(full).fill(manuscript(BACKUP_MAX_PARAS_PER_VERSION))
  checkRejected([...docs, manuscript(BACKUP_MAX_VERSION_PARAS % BACKUP_MAX_PARAS_PER_VERSION + 1)], '整库历史版本')
})

test('backup: parseLibraryBackup 拒绝非法格式、非 runbi、高版本与空备份', () => {
  eq(parseLibraryBackup('   ').ok, false)
  eq(parseLibraryBackup('{not-json').ok, false)
  eq(parseLibraryBackup('[]').ok, false)
  const wrongApp = parseLibraryBackup(JSON.stringify({ app: 'other', version: 1, docs: sampleBackupEntries() }))
  eq(wrongApp.ok, false)
  ok(wrongApp.error.includes('润笔'))
  const newer = parseLibraryBackup(JSON.stringify({ app: BACKUP_APP, version: 99, docs: sampleBackupEntries() }))
  eq(newer.ok, false)
  ok(newer.error.includes('升级'))
  eq(parseLibraryBackup(JSON.stringify({ app: BACKUP_APP, version: 1, docs: 'bad' })).ok, false)
  eq(parseLibraryBackup(JSON.stringify({ app: BACKUP_APP, version: 1, docs: [] })).ok, false)
})

test('backup: parseLibraryBackup 清洗脏数据、裁剪悬空段落引用并跳过坏文档', () => {
  const dirty = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: -5,
    includesApiKey: true, // 故意与真实空 Key 不符，解析应按实际设置派生
    settings: {
      baseUrl: null,
      apiKey: '   ',
      model: 'custom-model',
      temperature: 99,
      maxTokens: -1,
      contextWindow: 12000,
    },
    docs: [
      null,
      { doc: { id: 'bad', paragraphs: 'not-array' } },
      {
        doc: {
          id: 'd-dup',
          title: '  ',
          paragraphs: [{ id: 'p-a', text: '有效段落' }, { id: 'p-bad', text: 123 }],
        },
        context: {
          version: 1,
          cards: [
            { id: 'c-keep', kind: 'paragraphs', label: '在', paragraphIds: ['p-a', 'p-ghost'], source: 'user', enabled: true },
            { id: 'c-drop', kind: 'paragraphs', label: '全空', paragraphIds: ['p-ghost'], source: 'user', enabled: true },
          ],
          autoExcluded: ['p-a', 'p-ghost'],
        },
        outline: {
          version: 1,
          nodes: [{ id: 'n-1', title: '章节一', level: 3, paragraphIds: ['p-a', 'p-ghost'] }],
          adopted: true,
        },
      },
      {
        // 同文件重复 id + 空段落数组：应重分配不同 id 并补回 1 个空段
        doc: { id: 'd-dup', title: '第二篇', paragraphs: [] },
      },
    ],
  }
  const parsed = parseLibraryBackup(JSON.stringify(dirty))
  eq(parsed.ok, true)
  eq(parsed.skippedDocs, 2)
  eq(parsed.backup.docs.length, 2)
  eq(parsed.backup.includesApiKey, false)
  eq(parsed.backup.settings.baseUrl, '')
  eq(parsed.backup.settings.temperature, 2)
  eq(parsed.backup.docs[0].doc.title, '未命名文档')
  eq(parsed.backup.docs[0].doc.paragraphs.length, 1)
  eq(parsed.backup.docs[0].context.cards.length, 1)
  eq(parsed.backup.docs[0].context.cards[0].paragraphIds, ['p-a'])
  eq(parsed.backup.docs[0].context.autoExcluded, ['p-a'])
  eq(parsed.backup.docs[0].outline.nodes[0].level, 1)
  eq(parsed.backup.docs[0].outline.nodes[0].paragraphIds, ['p-a'])
  ok(parsed.backup.docs[1].doc.id !== parsed.backup.docs[0].doc.id, '同备份内重复 doc.id 应重分配')
  eq(parsed.backup.docs[1].doc.paragraphs.length, 1)
})

test('backup: resolveBackupImportEntries 合并模式另存同 ID 副本，覆盖模式保留原 ID', () => {
  const entries = sampleBackupEntries()
  let seq = 0
  const merged = resolveBackupImportEntries(entries, new Set(['d-1']), 'merge', () => `gen-${++seq}`)
  eq(merged.renamedCount, 1)
  eq(merged.entries[0].doc.id, 'gen-1')
  eq(merged.entries[0].doc.title, '山海经笔记（导入）')
  eq(merged.entries[0].outline.nodes.length, 1)

  const replaced = resolveBackupImportEntries(entries, new Set(['d-1']), 'replace', () => `gen-${++seq}`)
  eq(replaced.renamedCount, 0)
  eq(replaced.entries[0].doc.id, 'd-1')
  eq(replaced.entries[0].doc.title, '山海经笔记')
})

test('backup: mergeImportedSettings 导入脱敏备份时保留本机 API Key', () => {
  const current = { ...DEFAULT_SETTINGS, baseUrl: 'https://old.example/v1', apiKey: 'sk-local', model: 'old' }
  const importedWithoutKey = { ...DEFAULT_SETTINGS, baseUrl: 'https://new.example/v1', apiKey: '', model: 'new' }
  const merged = mergeImportedSettings(current, importedWithoutKey)
  eq(merged.baseUrl, 'https://new.example/v1')
  eq(merged.model, 'new')
  eq(merged.apiKey, 'sk-local')

  const importedWithKey = { ...importedWithoutKey, apiKey: 'sk-backup' }
  eq(mergeImportedSettings(current, importedWithKey).apiKey, 'sk-backup')
})

test('backup: backupFileName 与 summarizeLibraryBackup 摘要', () => {
  const ts = new Date(2026, 4, 8, 9, 5, 0).getTime()
  eq(backupFileName(ts), 'runbi-backup-20260508-0905.json')
  const backup = buildLibraryBackup({
    docs: sampleBackupEntries(),
    settings: { ...DEFAULT_SETTINGS, apiKey: 'sk-1' },
    includeApiKey: true,
    now: ts,
  })
  const roundTrip = parseLibraryBackup(serializeLibraryBackup(backup))
  eq(roundTrip.ok, true)
  const summary = summarizeLibraryBackup(roundTrip.backup)
  eq(summary.docCount, 1)
  eq(summary.totalChars, 12)
  eq(summary.withOutlineCount, 1)
  eq(summary.withContextCount, 1)
  eq(summary.hasSettings, true)
  eq(summary.includesApiKey, true)
})

// ---------------- find（正文内查找与替换） ----------------

test('find: escapeRegExp 与 findMatches 区分大小写和跨段偏移', () => {
  eq(escapeRegExp('a+b(c)?[1].*'), 'a\\+b\\(c\\)\\?\\[1\\]\\.\\*')
  const paras = [
    { id: 'p1', text: 'Hello world, hello [runbi].' },
    { id: 'p2', text: '第二段 [runbi] 出现两次 [runbi]。' },
  ]
  const insensitive = findMatches(paras, 'hello')
  eq(insensitive.capped, false)
  eq(insensitive.matches.length, 2)
  eq(insensitive.matches[0], { paragraphId: 'p1', paragraphIndex: 0, start: 0, end: 5 })
  eq(insensitive.matches[1], { paragraphId: 'p1', paragraphIndex: 0, start: 13, end: 18 })

  const sensitive = findMatches(paras, 'Hello', { caseSensitive: true })
  eq(sensitive.matches.length, 1)

  // 正则元字符按字面匹配，[runbi] 不会变成字符集匹配 r/u/n/b/i
  const literal = findMatches(paras, '[runbi]')
  eq(literal.matches.length, 3)
  eq(literal.matches[1].paragraphId, 'p2')
})

test('find: replaceSingleMatch 精准替换并忽略同文本空操作', () => {
  const paras = [
    { id: 'p1', text: '甲乙甲乙' },
    { id: 'p2', text: '丙丁' },
  ]
  const noop = replaceSingleMatch(paras, { paragraphId: 'p1', paragraphIndex: 0, start: 0, end: 1 }, '甲')
  eq(noop.replaced, false)
  eq(noop.paragraphs, paras)

  const okRes = replaceSingleMatch(
    paras,
    { paragraphId: 'p1', paragraphIndex: 0, start: 2, end: 3 },
    '戊\r\n己',
  )
  eq(okRes.replaced, true)
  eq(okRes.paragraphs[0].text, '甲乙戊\n己乙')
  eq(okRes.paragraphs[1].text, '丙丁')
})

test('find: replaceAllInParagraphs 字面写入 $& / $1 / $$ 不触发正则模板展开', () => {
  const paras = [
    { id: 'p1', text: '原词1 原词1' },
    { id: 'p2', text: '无匹配段落' },
  ]
  const res = replaceAllInParagraphs(paras, '原词1', '$&-$1-$$')
  eq(res.count, 2)
  eq(res.paragraphs[0].text, '$&-$1-$$ $&-$1-$$')
  eq(res.paragraphs[1], paras[1])

  const unchanged = replaceAllInParagraphs(paras, '原词1', '原词1', { caseSensitive: true })
  eq(unchanged.count, 0)
  eq(unchanged.paragraphs, paras)
})

test('find: stepMatchIndex 与 nearestMatchIndex 循环与锚点选择', () => {
  eq(stepMatchIndex(0, 0, 1), -1)
  eq(stepMatchIndex(0, 3, -1), 2)
  eq(stepMatchIndex(2, 3, 1), 0)
  eq(stepMatchIndex(-1, 3, 1), 0)

  const matches = [
    { paragraphId: 'p1', paragraphIndex: 0, start: 0, end: 2 },
    { paragraphId: 'p2', paragraphIndex: 1, start: 1, end: 3 },
  ]
  eq(nearestMatchIndex([], 'p1', 0), -1)
  eq(nearestMatchIndex(matches, 'p1', 1), 1)
  eq(nearestMatchIndex(matches, 'p2', -1), 1)
  eq(nearestMatchIndex(matches, 'p3', -1), 0)
})

test('find: nextMatchIndexAfterReplace 跳过包含查询词的新替换内容', () => {
  // 把第一个 "A" 换成 "AB" 后，新结果在位置 0 和 4 各有一个 "A"，应跳到 4 而不是停在 0
  const after = findMatches([{ id: 'p1', text: 'AB--A' }], 'A').matches
  eq(nextMatchIndexAfterReplace(after, 0, 2), 1)
  eq(nextMatchIndexAfterReplace(after, 0, 5), 0)
  eq(nextMatchIndexAfterReplace([], 0, 1), -1)
})

// ---------------- paragraphs 移动 / 插段 / 跨段边界 ----------------

test('paragraphs: moveParagraph 上下移动与越界保护（越界返回原引用）', () => {
  const list = [
    { id: 'p1', text: '一' },
    { id: 'p2', text: '二' },
    { id: 'p3', text: '三' },
  ]
  const upBound = moveParagraph(list, 'p1', -1)
  ok(upBound === list, '首段上移应原样返回原引用')
  const downBound = moveParagraph(list, 'p3', 1)
  ok(downBound === list, '末段下移应原样返回原引用')
  const missing = moveParagraph(list, 'ghost', 1)
  ok(missing === list)

  const movedDown = moveParagraph(list, 'p1', 1)
  eq(movedDown.map((p) => p.id), ['p2', 'p1', 'p3'])
  const movedUp = moveParagraph(movedDown, 'p3', -1)
  eq(movedUp.map((p) => p.id), ['p2', 'p3', 'p1'])
})

test('paragraphs: insertParagraphAfter 在指定位置之后插入新段', () => {
  const list = [
    { id: 'p1', text: '一' },
    { id: 'p2', text: '二' },
  ]
  eq(insertParagraphAfter(list, 'ghost', { id: 'p3', text: '' }), null)
  const res = insertParagraphAfter(list, 'p1', { id: 'p-new', text: '' })
  ok(res !== null)
  eq(res.index, 1)
  eq(res.paragraphs.map((p) => p.id), ['p1', 'p-new', 'p2'])
})

test('paragraphs: isCaretAtBoundary 区分单行/多行、选区折叠与首尾边界', () => {
  // 非折叠选区（拖选）绝不跨段
  eq(isCaretAtBoundary('abc', 0, 2, 'left', true), false)
  eq(isCaretAtBoundary('abc', 0, 3, 'right', true), false)
  eq(isCaretAtBoundary('abc', 0, 1, 'up', true), false)

  // 左右只在 0 / length 边界触发
  eq(isCaretAtBoundary('abc', 0, 0, 'left'), true)
  eq(isCaretAtBoundary('abc', 1, 1, 'left'), false)
  eq(isCaretAtBoundary('abc', 3, 3, 'right'), true)
  eq(isCaretAtBoundary('abc', 2, 2, 'right'), false)

  // 多行折行（visualSingleLine=false）：只在段首 0 / 段尾 length 触发，文本中间不误跳
  eq(isCaretAtBoundary('abcdef', 2, 2, 'up', false), false)
  eq(isCaretAtBoundary('abcdef', 0, 0, 'up', false), true)
  eq(isCaretAtBoundary('abcdef', 4, 4, 'down', false), false)
  eq(isCaretAtBoundary('abcdef', 6, 6, 'down', false), true)

  // 单行视觉段落（visualSingleLine=true）：无硬换行的光标可上/下跨段；有硬换行的只在首/末行跨段
  eq(isCaretAtBoundary('abcdef', 2, 2, 'up', true), true)
  eq(isCaretAtBoundary('abcdef', 2, 2, 'down', true), true)
  eq(isCaretAtBoundary('line1\nline2', 7, 7, 'up', true), false)
  eq(isCaretAtBoundary('line1\nline2', 2, 2, 'down', true), false)
})

test('find: shouldDebounceFind 按段落数与总字数阈值判定', () => {
  eq(shouldDebounceFind(FIND_DEBOUNCE_PARAS - 1, FIND_DEBOUNCE_CHARS - 1), false)
  eq(shouldDebounceFind(FIND_DEBOUNCE_PARAS, 100), true)
  eq(shouldDebounceFind(5, FIND_DEBOUNCE_CHARS), true)
})

test('outline: sourceSignature 在长首段与非 BMP 字符下保持安全截断与指纹语义', () => {
  const longHead = `${'甲'.repeat(19)}🖋${'乙'.repeat(5000)}`
  const sig = sourceSignature([{ id: 'p1', text: longHead }, { id: 'p2', text: '第二段' }])
  const headPart = sig.split(':')[2]
  eq(Array.from(headPart).length, 20)
  const hasLoneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(headPart)
  ok(!hasLoneSurrogate, '首段截断不应产生孤立 UTF-16 代理项')
  ok(sig.startsWith(`2:${longHead.length},3:`))
})

test('outline: canReuseOutlineMarks 在纯文本编辑时复用缓存，仅在跨空/结构变化时失效', () => {
  const mapped = new Set(['p1'])
  const base = [
    { id: 'p1', text: '已挂载段落' },
    { id: 'p2', text: '未挂载非空段' },
    { id: 'p3', text: '   ' },
  ]
  eq(canReuseOutlineMarks(base, base, mapped), true)
  eq(
    canReuseOutlineMarks(base, [{ id: 'p1', text: '改写后内容' }, base[1], base[2]], mapped),
    true,
  )
  eq(canReuseOutlineMarks(base, [{ id: 'p1', text: '' }, base[1], base[2]], mapped), true)
  eq(
    canReuseOutlineMarks(base, [base[0], { id: 'p2', text: '另一句未挂载正文' }, base[2]], mapped),
    true,
  )
  eq(canReuseOutlineMarks(base, [base[0], { id: 'p2', text: '  ' }, base[2]], mapped), false)
  eq(canReuseOutlineMarks(base, [base[0], base[1], { id: 'p3', text: '新写内容' }], mapped), false)
  eq(canReuseOutlineMarks(base, base.slice(0, 2), mapped), false)
  eq(canReuseOutlineMarks(base, [base[0], { id: 'p2x', text: '未挂载非空段' }, base[2]], mapped), false)
})

// ---------------- styles.css 视觉与可访问性契约 ----------------

const STYLES_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../src/styles.css')
const readStyles = () => readFileSync(STYLES_PATH, 'utf8')

test('styles.css: 暗色实心按钮前景使用 --on-accent，不写死 #fff', () => {
  const css = readStyles()
  ok(/--on-accent:\s*#fff;/.test(css), '亮色应采用 --on-accent: #fff')
  const darkStart = css.indexOf('@media (prefers-color-scheme: dark)')
  ok(
    darkStart > -1 && /--on-accent:\s*oklch\(18%\s+0\.02\s+255\);/.test(css.slice(darkStart)),
    '暗色应把 --on-accent 覆写为深墨色',
  )
  ok(!/(?:^|[;{\s])color:\s*#fff/i.test(css), '实心控件前景应统一走 --on-accent，不再写死 #fff')
})

test('styles.css: 标签栏保留 --tab-h / --tap 热区契约且 hover 不覆盖激活态', () => {
  const css = readStyles()
  ok(/--tab-h:\s*36px;/.test(css), '--tab-h 应为 36px')
  ok(/--tap:\s*44px;/.test(css), '--tap 应为 44px')
  ok(/\.tab\s*\{[^}]*height:\s*var\(--tab-h\)/s.test(css))
  ok(/\.tab-close\s*\{[^}]*width:\s*var\(--tab-h\);\s*height:\s*var\(--tab-h\)/s.test(css))
  ok(/\.tab-add\s*\{[^}]*width:\s*var\(--tap\);\s*height:\s*var\(--tap\)/s.test(css))
  ok(css.includes('.tab:not(.tab--active):hover'))
  ok(!/^\s*\.tab:hover\s*\{/m.test(css))
})

test('styles.css: doc-title-input 不屏蔽 focus-visible，且包含减弱动效降级与 44px 删除热区', () => {
  const css = readStyles()
  const titleMatch = css.match(/\.doc-title-input\s*\{([^}]*)\}/s)
  ok(Boolean(titleMatch), '应存在 .doc-title-input 规则')
  ok(!/outline\s*:\s*none/.test(titleMatch[1]), 'doc-title-input 不应写 outline: none 掩盖键盘焦点')
  ok(/text-overflow:\s*ellipsis;/.test(titleMatch[1]), 'doc-title-input 应加 text-overflow: ellipsis 提示长标题截断')
  ok(/\.doc-row-delete\s*\{[^}]*min-height:\s*44px/s.test(css))
  ok(css.includes('@media (prefers-reduced-motion: reduce)'))
})

test('styles.css: 原生滚动条跟随明暗模式且禁用态图标保持可读对比度', () => {
  const css = readStyles()
  const rootMatch = css.match(/:root\s*\{([^}]*)\}/s)
  ok(Boolean(rootMatch), '应存在 :root 令牌块')
  const rootBody = rootMatch[1]
  ok(/color-scheme:\s*light dark;/s.test(rootBody), ':root 应声明 color-scheme: light dark')
  const lightThumb = rootBody.match(/--scrollbar-thumb:\s*oklch\(([0-9.]+)%/)
  ok(Boolean(lightThumb) && Number(lightThumb[1]) <= 64, '亮色滚动条滑块应 ≤64% 以保证对比度')

  const darkBlock = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/s)
  ok(Boolean(darkBlock), '应存在暗色 :root 令牌块')
  const darkThumb = darkBlock[1].match(/--scrollbar-thumb:\s*oklch\(([0-9.]+)%/)
  ok(Boolean(darkThumb) && Number(darkThumb[1]) >= 54, '暗色应覆写 --scrollbar-thumb（≥54% 以达 3:1）')
  ok(
    /\.editor-scroll[\s\S]*?\.sheet-body[\s\S]*?\.prompt-preview\s*\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+transparent;/s.test(
      css,
    ),
    '三处滚动容器应共用细滚动条与 --scrollbar-thumb',
  )
  const opacityMatch = rootBody.match(/--opacity-disabled:\s*([0-9.]+);/)
  ok(Boolean(opacityMatch), '应定义统一的 --opacity-disabled 令牌')
  ok(Number(opacityMatch[1]) >= 0.45, '--opacity-disabled 应 ≥0.45，避免暗色背景看不清')
  for (const sel of ['icon-btn', 'dock-btn', 'btn', 'chip', 'card-tool', 'dock-link']) {
    ok(
      new RegExp(`\\.${sel}:disabled\\s*\\{[^}]*opacity:[^;]*var\\(--opacity-disabled\\)`, 's').test(css),
      `.${sel}:disabled 应使用 --opacity-disabled 令牌`,
    )
  }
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
