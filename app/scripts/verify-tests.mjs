#!/usr/bin/env node
// ============================================================
// 变异测试：验证「测试真的能挡住它声称保护的那个 bug」。
//
// 做法：对每个已修 bug 做一次最小回退（把修复删掉/改回去），跑对应测试，
// 断言测试**变红**；然后立刻恢复文件。全部跑完再跑一次全量测试确认收尾干净。
//
// 为什么需要这个：能通过的测试不一定是有效的测试。曾经的「超长提示词被截断」
// 用例就是同义反复——把修复删掉它照样绿，反而制造虚假信心。
//
// 用法：npm run verify:tests
// ============================================================

import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 每个变异 = 一个「把修复改回 bug」的最小文本替换。
 * search 必须在文件里恰好出现一次，否则视为脚本失效（代码重构后要同步更新这里）。
 */
const MUTATIONS = [
  {
    name: '分批估算保留额度与配置错误', file: 'src/lib/outline-extract.ts',
    search: "if (plan.error) return { count: 0, issue: plan.error.message }", replace: "if (plan.error) return { count: 0, issue: '' }",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '提取前区分配置缺失'] },
  },
  {
    name: '章节额度已占满时不显示负数', file: 'src/lib/outline-extract.ts',
    search: "if (retained >= OUTLINE_MAX_NODES) {", replace: "if (false) {",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '缺少启用标志的旧卡仍标记正文', file: 'src/components/Editor.tsx',
    search: "if (c.enabled === false || c.kind !== 'paragraphs') continue", replace: "if (!c.enabled || c.kind !== 'paragraphs') continue",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx', '-t', '正文给缺少启用标志'] },
  },
  {
    name: '发送前保留没有 enabled 字段的旧卡', file: 'src/store.ts',
    search: "contextCards: contextCards.filter((c) => c.enabled !== false),", replace: "contextCards: contextCards.filter((c) => c.enabled),",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx', '-t', '缺少启用标志的旧卡片'] },
  },
  {
    name: '固定模式移除手动卡不排除相邻段落', file: 'src/lib/context-cards.ts',
    search: "(card.source === 'auto' || smartEnabled)", replace: "true",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx', '-t', '固定模式移除手动卡'] },
  },
  {
    name: '预设提供可见说明与无障碍描述', file: 'src/components/ActionEditorSheet.tsx',
    search: "{preset.hint}</div>", replace: "</div>",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx', '-t', '六个小说预设'] },
  },
  {
    name: '发送前显示实际的章节分批估算', file: 'src/components/OutlineSheet.tsx',
    search: "return outlineRequestEstimate(chapter.paragraphs, aiSettings, nodes.length - (chapter.end - chapter.start))", replace: "return { count: 1, issue: '' }",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '发送前说明全文'] },
  },
  {
    name: '提取前预留其他章占用的额度', file: 'src/store.ts',
    search: "retainedNodes: chapter ? outline.nodes.length - (chapter.end - chapter.start) : 0,", replace: "",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '预留其他章的条目'] },
  },
  {
    name: '智能窗口拒绝失效的目标下标', file: 'src/lib/smart-window.ts',
    search: "if (!Number.isInteger(target) || target < 0 || target >= paragraphs.length) return []", replace: "",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '旧卡片缺少启用标志仍按智能窗口摘录', file: 'src/lib/context.ts',
    search: "id && card.enabled !== false && card.source", replace: "id && card.enabled && card.source",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '旧卡片发送状态与正文一致', file: 'src/lib/context.ts',
    search: "if (card.enabled === false) status", replace: "if (!card.enabled) status",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取跳过缺失正文的段落', file: 'src/lib/outline-extract.ts',
    search: "input.filter((p) => (p.text ?? '').trim())", replace: "input.filter((p) => p.text.trim())",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲覆盖统计跳过缺失正文的段落', file: 'src/lib/outline.ts',
    search: "paragraphs.filter((p) => (p.text ?? '').trim())", replace: "paragraphs.filter((p) => p.text.trim())",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '移除手动段落时提示文档排除和恢复方式', file: 'src/components/ContextSheet.tsx',
    search: 'excludeOnRemove(card, smart.enabled)', replace: 'excludeOnRemove(card, false)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx', '-t', '移除手动段落前说明排除范围'] },
  },
  {
    name: '移除手动段落后智能窗口不会重新发送', file: 'src/store.ts',
    search: 'excludeOnRemove(card, get().settings.smartWindow?.enabled)', replace: 'excludeOnRemove(card, false)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx', '-t', '智能窗口移除手动段落'] },
  },
  {
    name: '折叠章下方的落点跳过隐藏条目', file: 'src/components/OutlineSheet.tsx',
    search: 'while (slot < nodes.length && hiddenIds.has(nodes[slot].id)) slot++', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '拖到折叠章下方'] },
  },
  {
    name: '分批提取按每批本地段号映射', file: 'src/lib/outline-extract.ts',
    search: 'await extractBatch(opts, batch)', replace: 'await extractBatch(opts, paragraphs)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取预检拒绝超过条目上限的任务', file: 'src/lib/outline-extract.ts',
    search: 'if (batches.length + retained >= OUTLINE_MAX_NODES) return tooManyNodes(retained)', replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '单批节点超限不静默丢弃', file: 'src/lib/outline-extract.ts',
    search: 'if (Array.isArray(raw) && raw.length > OUTLINE_MAX_NODES) return tooManyNodes()', replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '窗口不足不发提取请求', file: 'src/lib/outline-extract.ts',
    search: 'if (budget < 128) {', replace: 'if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '超长段保留截断提示', file: 'src/lib/outline-extract.ts',
    search: 'if (p !== paragraphs[start + i]) clippedParagraphIds.push(p.id)', replace: 'if (false) clippedParagraphIds.push(p.id)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '覆盖范围重叠的章节不可单独重提', file: 'src/lib/outline.ts',
    search: 'if (body.some((p) => outside.has(p.id))) return null', replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '覆盖检查标出子条目越界', file: 'src/lib/outline.ts',
    search: 'missingParents: missingParents.size', replace: 'missingParents: 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '不连续范围定位跳过未关联的中间段', file: 'src/components/Editor.tsx',
    search: 'locatedRange.ids?.has(p.id) ?? ', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx', '-t', '不连续'] },
  },
  {
    name: '大纲面板折叠隐藏子树', file: 'src/components/OutlineSheet.tsx',
    search: 'if (hiddenIds.has(node.id)) return null', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '折叠章节'] },
  },
  {
    name: '大纲面板方向键移动同级子树', file: 'src/components/OutlineSheet.tsx',
    search: "moveByKey(index, event.key === 'ArrowUp' ? -1 : 1)", replace: 'event.preventDefault()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '折叠章节'] },
  },
  {
    name: '大纲条包含层级编号', file: 'src/components/OutlineBar.tsx',
    search: '{numbers[index]}', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '面板预览标注原名', file: 'src/lib/outline.ts',
    search: 'if (node.title !== previous.title) changes.push(`原名「${previous.title}」`)', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '当前条目定位'] },
  },
  {
    name: '取消大纲提取中止网络请求', file: 'src/store.ts',
    search: '    extractionRequest?.abort()', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx', '-t', '取消提取'] },
  },
  {
    name: '重提先预览再应用', file: 'src/store.ts',
    search: 'if (outline.nodes.length > 0) return true', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '重新提取先生成预览'] },
  },
  {
    name: '陈旧的提取不可覆盖在途编辑', file: 'src/store.ts',
    search: 'if (get().doc?.paragraphs !== doc.paragraphs || get().outline !== outline)', replace: 'if (get().doc?.paragraphs !== doc.paragraphs)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '在途改动'] },
  },
  {
    name: '预览接受前检查正文版本', file: 'src/store.ts',
    search: 'if (doc?.paragraphs !== preview.paragraphs || outline !== preview.base)', replace: 'if (outline !== preview.base)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '在途改动'] },
  },
  {
    name: '只发送当前章节段落', file: 'src/store.ts',
    search: 'paragraphs: chapter?.paragraphs ?? doc.paragraphs,', replace: 'paragraphs: doc.paragraphs,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '只重提当前章'] },
  },
  {
    name: '局部替换保留其他章节', file: 'src/store.ts',
    search: '...nodes, ...outline.nodes.slice(chapter.end)', replace: '...nodes',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '只重提当前章'] },
  },
  {
    name: '分批失败不应用前几批', file: 'src/lib/outline-extract.ts',
    search: 'if (!result.ok || !result.nodes) {', replace: 'if (!result.ok || !result.nodes) {\n      if (nodes.length) break',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '后续批次失败'] },
  },
  {
    name: '大纲快照恢复超长段提示', file: 'src/store.ts',
    search: 'clippedParagraphIds: prev.clippedParagraphIds,', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts', '-t', '后续批次失败'] },
  },
  {
    name: '关闭当前标签后自动卡跟随最新设置', file: 'src/store.ts',
    search: '      refreshActiveWindow()\n      persistTabsSnapshot()', replace: '      persistTabsSnapshot()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx'] },
  },
  {
    name: 'FIM 目标段按最终预算报告', file: 'src/lib/context.ts',
    search: 'if (!chat && targetText) beforeIds.unshift(target)', replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '智能窗口遇到章节停止', file: 'src/lib/smart-window.ts',
    search: 'config.stopAtChapter && boundary(', replace: 'false && boundary(',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '智能窗口不拆远处整段', file: 'src/lib/smart-window.ts',
    search: 'if (!result.length) result.push', replace: 'result.push',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '智能模式保留连续后文', file: 'src/lib/context.ts',
    search: 'follow && !input.settings.smartWindow?.enabled', replace: 'follow',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '摘录前文按末尾截取', file: 'src/lib/context.ts',
    search: 'chars.slice(-limit)', replace: 'chars.slice(0, limit)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '发送字数不含省略号', file: 'src/lib/context.ts',
    search: "allocate(neighbors.afterIds, size(sentSuffix) - (suffixClipped ? ELLIPSIS.length : 0), 'head')",
    replace: "allocate(neighbors.afterIds, size(sentSuffix), 'head')",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '优先保留写作要求', file: 'src/lib/context.ts',
    search: 'prepared.notes.slice().reverse()', replace: 'prepared.notes.slice()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '预设改名后仍防重', file: 'src/components/ActionEditorSheet.tsx',
    search: 'a.id === preset.id || ', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx'] },
  },
  {
    name: '只改笔记分类也能保存', file: 'src/store.ts',
    search: ' && category === card.category', replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx'] },
  },
  {
    name: '笔记分类导入保留', file: 'src/lib/context-cards.ts',
    search: 'category: noteCategory(r.category)', replace: "category: 'reference'",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx'] },
  },
  {
    name: '收起预览时同步卡片状态', file: 'src/components/ContextSheet.tsx',
    search: 'const status = builtPreview?.delivery.get(card.id)', replace: 'const status = undefined',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/writing.test.tsx'] },
  },
  {
    name: '只剩空白的卡片与目标段提示一致',
    file: 'src/lib/context.ts',
    search: 'id !== target && original.get(id)',
    replace: 'id !== target',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '无效小数窗口回退到默认窗口而非最小预算',
    file: 'src/lib/context.ts',
    search: '      : CONTEXT_WINDOW_DEFAULT',
    replace: '      : MIN_USABLE_TOKENS',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '相邻正文足够长时充分使用两侧可用预算',
    file: 'src/lib/context.ts',
    search: 'fitNeighbors(before, after, usable - base)',
    replace: 'fitNeighbors(before, after, usable - base - 20)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '预览初始动作按用户顺序选择',
    file: 'src/components/ContextSheet.tsx',
    search: 'setPreviewId] = useState<string>()',
    replace: "setPreviewId] = useState<string>('polish')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '多段卡片的统计跳过独立发送的目标段',
    file: 'src/components/ContextSheet.tsx',
    search: 'p.id !== targetId && ids.includes(p.id)',
    replace: 'ids.includes(p.id)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '动作编辑器与后文长度上限一致',
    file: 'src/components/ActionEditorSheet.tsx',
    search: '{FOLLOW_MAX_CHARS} 个字符',
    replace: '{FOLLOW_MAX_CHARS + 1} 个字符',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionEditorSheet.test.tsx'] },
  },
  {
    name: '非衔接动作也保留后文只读说明',
    file: 'src/lib/context.ts',
    search: '（仅供参考，不要重写或重复后文）',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '自动资料按摘录后的预算裁剪',
    file: 'src/lib/context.ts',
    search: '        if (cost(prepared) <= usable) break',
    replace: '        if (cost({ ...prepared, previousText, followingText }) <= usable) break',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '小数窗口不会把可用预算清零',
    file: 'src/lib/context.ts',
    search: 'Number.isFinite(rawTotal) && rawTotal >= 1',
    replace: 'Number.isFinite(rawTotal) && rawTotal > 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '前文裁空时预算按对话回退',
    file: 'src/lib/context.ts',
    search: 'if (prompt.trim()) {',
    replace: 'if (prefix) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '预览会随卡片停用重新计算连续段落',
    file: 'src/components/ContextSheet.tsx',
    search: '[sheet, doc, target, targetIndex, cards, outlineNodes, settings, action]',
    replace: '[sheet, doc, target, targetIndex, outlineNodes, settings, action]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '改写可关闭后文衔接',
    file: 'src/components/ActionEditorSheet.tsx',
    search: 'useFollowing: !draft.useFollowing',
    replace: 'useFollowing: draft.useFollowing',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionEditorSheet.test.tsx'] },
  },
  {
    name: '对话按原文顺序合并前文，保留自然段落',
    file: 'src/lib/context.ts',
    search: "previousText: previous.texts.join(PARAGRAPH_SEPARATOR),",
    replace: "previousText: previous.texts.join(''),",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '普通对话未开启衔接选项也将已选后文放在目标之后',
    file: 'src/lib/context.ts',
    search: "prepareFollowing(input, targetIndex, selected, 'chat')",
    replace: "prepareFollowing(input, targetIndex, selected, 'fim')",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '非连续参考资料保留用户选择的顺序',
    file: 'src/lib/context.ts',
    search: 'cardBlocks(references)',
    replace: 'cardBlocks(references.slice().reverse())',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '两侧同时过长也要留出后文预算',
    file: 'src/lib/context.ts',
    search: 'Math.ceil(available / 2)',
    replace: 'available',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '一级大纲过长不能挤掉备注和相邻正文',
    file: 'src/lib/context.ts',
    search: "      prepared.outline = ''",
    replace: '      // 变异：不省略超长一级大纲',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '移除的后文不会在续写时从文档补回',
    file: 'src/lib/context.ts',
    search: 'if (!selected.has(p.id)) break',
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '后文不能跨过被停用的段落',
    file: 'src/lib/context.ts',
    search: 'if (!selected.has(p.id)) break',
    replace: 'if (!selected.has(p.id)) continue',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '多段卡不重复发送目标和后文',
    file: 'src/lib/context.ts',
    search: 'const included = new Set<ID>([input.target.id, ...previous.usedIds, ...following.followingIds])',
    replace: 'const included = new Set<ID>()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '不同引用之间逐段去重',
    file: 'src/lib/context.ts',
    search: '    included.add(id)',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '自动上下文不能绕过手动卡片停用',
    file: 'src/store.ts',
    search: 'for (const id of card.paragraphIds ?? []) excluded.add(id)',
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '长前文保留末尾，后文保留开头',
    file: 'src/lib/context.ts',
    search: 'clipToBudget(previousText, beforeBudget, true)',
    replace: 'clipToBudget(previousText, beforeBudget, false)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '续写保留后文接缝和手动笔记',
    file: 'src/lib/context.ts',
    search: 'clipToBudget(followingText, available - beforeBudget, false)',
    replace: 'clipToBudget(followingText, available - beforeBudget, true)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 后文不能挤掉目标段',
    file: 'src/lib/context.ts',
    search: 'if (suffixText && (tokens > usable || lostTarget)) {',
    replace: 'if (suffixText && (tokens > usable || !promptText)) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 预算只计算发送的连续正文',
    file: 'src/lib/context.ts',
    search: 'const used = estimateTokens(prefix) + estimateTokens(suffix)',
    replace: 'const used = estimateTokens(prefix)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 前文为空时按对话预留',
    file: 'src/lib/context.ts',
    search: '    if (prompt.trim()) {',
    replace: '    if (true) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '上下文预览随动作切换',
    file: 'src/components/ContextSheet.tsx',
    search: 'actionId: action.id,',
    replace: "actionId: 'polish',",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '预览和发送选择相同的请求类型',
    file: 'src/components/ContextSheet.tsx',
    search: 'return buildPromptPlan(promptInput)',
    replace: "return buildPromptPlan({ ...promptInput, actionId: 'polish' })",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '已配置接口的首次生成也显示中转探测状态',
    file: 'src/components/ResultCard.tsx',
    search: "{proxyHint || '正在生成…'}",
    replace: "{'正在生成…'}",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ResultCard.test.tsx'] },
  },
  {
    name: '慢中转不能阻塞首屏',
    file: 'src/store.ts',
    search: 'set({ ready: true, checkingProxy: check })',
    replace: 'await probe\n    set({ ready: true, checkingProxy: check })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '首个 AI 请求等待探测结束',
    file: 'src/lib/ai-request.ts',
    search: '    await waitForProbe(pendingProbe, signal)',
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '探测不能覆盖用户手动直连',
    file: 'src/store.ts',
    search: 'if (available && current.useProxy === undefined)',
    replace: 'if (available)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '等待中的请求尊重手动直连',
    file: 'src/lib/ai-request.ts',
    search: 'detectedProxy = currentChoice() ?? ready',
    replace: 'detectedProxy = ready',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '首次探测等待慢网响应',
    file: 'src/lib/ai-request.ts',
    search: 'const PROXY_PROBE_TIMEOUT_MS = 1500',
    replace: 'const PROXY_PROBE_TIMEOUT_MS = 800',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '探测失败不持久化为手动直连',
    file: 'src/lib/storage.ts',
    search: 'if (raw?.useProxy === undefined) settings.useProxy = undefined',
    replace: 'if (raw?.useProxy === undefined) settings.useProxy = false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '空白中转超时配置回退到默认值',
    file: 'scripts/ai-proxy.mjs',
    search: 'env.RUNBI_PROXY_IDLE_MS?.trim() || 180_000',
    replace: 'env.RUNBI_PROXY_IDLE_MS ?? 180_000',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '保留中转网络错误详情并隐藏令牌',
    file: 'src/lib/ai-request.ts',
    search: "detail: detail.replace(/Bearer\\s+\\S+/gi, 'Bearer ***').slice(0, 400),",
    replace: 'detail,',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '无 AbortSignal.timeout 时仍探测中转',
    file: 'src/lib/ai-request.ts',
    search: 'signal: controller.signal,',
    replace: 'signal: AbortSignal.timeout(PROXY_PROBE_TIMEOUT_MS),',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '成功探测在标签页内复用',
    file: 'src/lib/ai-request.ts',
    search: 'if (ready) cacheProxyReady(true)',
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '错误响应流清理失败保留原始提示',
    file: 'src/lib/ai-request.ts',
    search: 'void res.body?.cancel().catch(() => {})',
    replace: 'await res.body?.cancel()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲请求保留中转网络故障提示',
    file: 'src/lib/chat-once.ts',
    search: 'if (usesAiProxy(settings)) return { ok: false, error: proxyError(e) }',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '中转拒绝过大的声明长度',
    file: 'scripts/ai-proxy.mjs',
    search: "if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return tooLarge()",
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '分块上传累计字节数也有限制',
    file: 'scripts/ai-proxy.mjs',
    search: 'if (size > MAX_BODY_BYTES) return tooLarge()',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '解析结果不是有效 IP 时按拒绝处理',
    file: 'scripts/ai-proxy.mjs',
    search: 'if (!ipaddr.isValid(address)) return false',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '中转空闲超时可按环境设置',
    file: 'scripts/ai-proxy.mjs',
    search: 'Number(env.RUNBI_PROXY_IDLE_MS?.trim() || 180_000)',
    replace: '180_000',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲提取温度必须传到模型',
    file: 'src/lib/chat-once.ts',
    search: '      temperature,',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '异常响应不能绕开中转',
    file: 'src/lib/ai-request.ts',
    search: 'const res = await fetch(AI_PROXY_PATH, {\n    ...init,',
    replace: 'const res = await fetch(url, {\n    ...init,',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '开启中转后聊天、FIM 与大纲都走同源路径',
    file: 'src/lib/ai-request.ts',
    search: 'if (!usesAiProxy(settings)) return fetch(url, init)',
    replace: 'return fetch(url, init)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '中转缺失时不能把静态首页误判为连接成功',
    file: 'src/lib/ai-request.ts',
    search: "if (status === PROXY_STATUS.upstream) return res",
    replace: "if (!status || status === PROXY_STATUS.upstream) return res",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '公网 HTTPS 端点免配置',
    file: 'scripts/ai-proxy.mjs',
    search: "if (url.protocol !== 'https:') return finish(403, PROXY_STATUS.denied)",
    replace: 'return finish(403, PROXY_STATUS.denied)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '中转拒绝含内网地址的 DNS 结果',
    file: 'scripts/ai-proxy.mjs',
    search: 'addresses.every(isPublic)',
    replace: 'addresses.some(isPublic)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '站点有中转时默认启用，保留手动直连',
    file: 'src/lib/storage.ts',
    search: 'if (raw?.useProxy === undefined) settings.useProxy = undefined',
    replace: 'settings.useProxy = undefined',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '纯静态站点的成功响应不能识别成中转',
    file: 'src/lib/ai-request.ts',
    search: 'const ready = res.ok && res.headers.get(PROXY_HEADER) === PROXY_STATUS.ready',
    replace: 'const ready = res.ok',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '备份不能替本机开启中转',
    file: 'src/lib/backup.ts',
    search: 'useProxy: current.useProxy',
    replace: 'useProxy: imported.useProxy',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '中转开关写回设置',
    file: 'src/components/SettingsSheet.tsx',
    search: 'updateSettings({ useProxy: e.target.checked })',
    replace: 'updateSettings({ useProxy: false })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '编辑态删除动作后退出编辑态',
    file: 'src/components/ActionEditorSheet.tsx',
    search: '    if (draft?.id === action.id) setDraft(null)',
    replace: '    // 变异：故意不退出编辑态',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionEditorSheet.test.tsx'] },
  },
  {
    name: '结果卡标题不露内部 id',
    file: 'src/components/ResultCard.tsx',
    search: '  const actionLabel = run.actionLabel || meta.label',
    replace: '  const actionLabel = meta.label',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ResultCard.test.tsx'] },
  },
  {
    name: '动作列表为空时 dock 回退默认动作',
    file: 'src/components/Dock.tsx',
    search: '  const dockActions = (actions.length > 0 ? actions : DEFAULT_ACTIONS).slice(0, DOCK_ACTION_COUNT)',
    replace: '  const dockActions = actions.slice(0, DOCK_ACTION_COUNT)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/Dock.test.tsx'] },
  },
  {
    name: 'saveAction 走 normalizeActions 清洗',
    file: 'src/store.ts',
    search: '    get().updateSettings({ actions: normalizeActions(merged) })',
    replace: '    get().updateSettings({ actions: merged })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/store.test.ts'] },
  },
  {
    name: '测试连接把 body 读取放进超时 try',
    file: 'src/lib/ai.ts',
    search: '    text = await res.text()',
    replace: '    text = await safeText(res)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '删除文档时同步关掉它的标签',
    file: 'src/store.ts',
    search: '    get().closeTab(id)\n  },\n\n  importText:',
    replace: '    // 变异：故意不关标签\n  },\n\n  importText:',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '切换标签时还原各自的段落光标',
    file: 'src/store.ts',
    search: '    activeParagraphId: tab.activeParagraphId,',
    replace: '    activeParagraphId: tab.doc.paragraphs[0]?.id ?? null,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '标签上的按键不吞掉内部 × 的 Enter',
    file: 'src/components/TabBar.tsx',
    search: '                if (e.target !== e.currentTarget) return\n',
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/TabBar.test.tsx'] },
  },
  {
    name: '文档行元信息对可访问名隐藏（避免重复朗读）',
    file: 'src/components/DocList.tsx',
    search: 'id={metaId} aria-hidden="true"',
    replace: 'id={metaId}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/DocList.test.tsx'] },
  },
  {
    name: '「已打开」徽标与可省略的标题分开',
    file: 'src/components/DocList.tsx',
    search: `                          <span className="doc-row-title">{meta.title}</span>
                          {/* 描述节点对名称计算隐藏：aria-describedby 仍会读它，但不会重复进标题 */}
                          <span className="doc-row-meta" id={metaId} aria-hidden="true">
                            {meta.chars.toLocaleString()} 字 · {relTime(meta.updatedAt)}
                          </span>
                        </button>
                        {openIds.includes(meta.id) && <span className="doc-row-tag">已打开</span>}`,
    replace: `                          <span className="doc-row-title">
                            {meta.title}
                            {openIds.includes(meta.id) && <span className="doc-row-tag">已打开</span>}
                          </span>
                          <span className="doc-row-meta" id={metaId} aria-hidden="true">
                            {meta.chars.toLocaleString()} 字 · {relTime(meta.updatedAt)}
                          </span>
                        </button>`,
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/DocList.test.tsx'] },
  },
  {
    name: '关闭标签后更新会话快照',
    file: 'src/store.ts',
    search: '      set({ tabIds, parkedTabs })\n      persistTabsSnapshot()\n      return',
    replace: '      set({ tabIds, parkedTabs })\n      return',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '恢复标签时校验激活项是否还存在',
    file: 'src/store.ts',
    search: '  const activeId = saved.activeId && loaded.has(saved.activeId) ? saved.activeId : tabIds[0]',
    replace: '  const activeId = tabIds[0]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '恢复标签时对持久化 id 去重',
    file: 'src/lib/storage.ts',
    search: `    const tabIds = [
      ...new Set(saved.tabIds.filter((id): id is ID => typeof id === 'string' && id.length > 0)),
    ]`,
    replace: `    const tabIds = saved.tabIds.filter((id): id is ID => typeof id === 'string' && id.length > 0)`,
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '删除动作前先确认它存在',
    file: 'src/store.ts',
    search: `    // 动作不存在就别谎报成功，也别把「至少保留一个」的提示打到无关 id 上
    if (!list.some((a) => a.id === id)) return
`,
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/store.test.ts'] },
  },
  {
    name: '切到恢复的标签时补自动上下文',
    file: 'src/store.ts',
    search: '\n  refreshActiveWindow()\n  persistTabsSnapshot()',
    replace: '\n  persistTabsSnapshot()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/tabs.test.ts'] },
  },
  {
    name: '流内错误优先于已生成正文',
    file: 'src/lib/ai.ts',
    search: `  if (result.error) {
    fail({
      kind: 'unknown',
      message: \`生成中途被中断：\${result.error}\`,
      detail: result.raw.slice(0, 800),
    })
    return
  }

`,
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'param=model 时优先按模型名错误处理',
    file: 'src/lib/ai.ts',
    search: '    if (/param"\\s*:\\s*"model"/.test(structured)) return true',
    replace: '    // 变异：忽略 param=model',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '老数据缺 defaultMode 时继承内置动作的默认模式',
    file: 'src/lib/actions.ts',
    search:
      "      a.defaultMode === 'append' || (a.defaultMode === undefined && builtin?.defaultMode === 'append')",
    replace: "      a.defaultMode === 'append'",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '内置动作的 useFim 默认值能迁移到老数据',
    file: 'src/lib/actions.ts',
    search:
      "      useFim: defaultMode === 'append' && (typeof a.useFim === 'boolean' ? a.useFim : builtin?.useFim === true),",
    replace:
      "      useFim: defaultMode === 'append' && typeof a.useFim === 'boolean' && a.useFim,",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'temperature 只接受真正的 number（null 不能变 0）',
    file: 'src/lib/storage.ts',
    search:
      '  if (typeof v !== \'number\' || !Number.isFinite(v)) return fallback\n  return Math.min(max, Math.max(min, v))',
    replace:
      '  const n = Number(v)\n  if (!Number.isFinite(n)) return fallback\n  return Math.min(max, Math.max(min, n))',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '结构化参数错误（unsupported_value）不误判模型名',
    file: 'src/lib/ai.ts',
    search:
      '    if (/unsupported_parameter|unsupported_value|invalid_value|suffix|prompt/.test(structured)) return false',
    replace: '    if (/unsupported_parameter|suffix|prompt/.test(structured)) return false',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '脏设置逐字段校验（baseUrl 为 null 时回退默认）',
    file: 'src/lib/storage.ts',
    search: '    baseUrl: pickString(r.baseUrl, d.baseUrl),',
    replace: '    baseUrl: r.baseUrl as string,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '测试异常时 toast 带上具体原因',
    file: 'src/components/SettingsSheet.tsx',
    search: '      toast(`${opts.failPrefix}：${message}`, \'error\')',
    replace: '      toast(`${opts.failPrefix}`, \'error\')',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '丢掉后文、前文恢复全长时不误报「前文过长」',
    file: 'src/lib/context.ts',
    search: "  if (prefixTruncated) trimmed.push('前文过长，已省略开头部分（超出模型上下文预算）')",
    replace: "  trimmed.push('前文过长，已省略开头部分（超出模型上下文预算）')",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '后文 id 用真正拼进去的段落（不是窗口切片）',
    file: 'src/lib/context.ts',
    search: '    followingIds: usedFollowingIds,',
    replace: '    followingIds: paragraphs.slice(targetIndex + 1, end).map((p) => p.id),',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 配置截断按字符而不是 UTF-16 码元',
    file: 'src/lib/fim.ts',
    search: "  return chars.length <= max ? text : chars.slice(0, max).join('')",
    replace: '  return text.slice(0, max)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 402 额度不足给出充值提示',
    file: 'src/lib/ai.ts',
    search:
      "  if (status === 402) {\n    return {\n      kind: 'unknown',\n      message: 'FIM 账户额度不足（402）。",
    replace:
      "  if (status === 999) {\n    return {\n      kind: 'unknown',\n      message: 'FIM 账户额度不足（402）。",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 400 先看结构化字段，不误报模型名',
    file: 'src/lib/ai.ts',
    search:
      "    if (isModelNameError(detail)) {\n      return {\n        kind: 'model',\n        message: 'FIM 模型名不对（400）。",
    replace:
      "    if (/model/i.test(detail)) {\n      return {\n        kind: 'model',\n        message: 'FIM 模型名不对（400）。",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '替换类动作的 useFim 在数据清洗时归零',
    file: 'src/lib/actions.ts',
    search:
      "      useFim: defaultMode === 'append' && (typeof a.useFim === 'boolean' ? a.useFim : builtin?.useFim === true),",
    replace: "      useFim: typeof a.useFim === 'boolean' ? a.useFim : builtin?.useFim === true,",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 端点地址去掉误粘贴的 /chat/completions',
    file: 'src/lib/ai.ts',
    search: "    const path = url.pathname.replace(/\\/+$/, '').replace(/\\/chat\\/completions$/i, '')",
    replace: "    const path = url.pathname.replace(/\\/+$/, '')",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '丢掉后文后前文按完整预算重裁',
    file: 'src/lib/context.ts',
    search: '    promptText = clipToBudget(prefix, usable, true)',
    replace: '    // 变异：不重裁前文',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '只覆盖目标段落的卡片不报「已省略」',
    file: 'src/lib/context.ts',
    search: '    if (ownIds.length > 0 && ids.length === 0) continue',
    replace: '    // 变异：目标段落卡片也当成被省略',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 结果强制插入新段',
    file: 'src/store.ts',
    search: "      mode: plan.kind === 'fim' ? 'append' : (opts?.mode ?? meta.defaultMode),",
    replace: '      mode: opts?.mode ?? meta.defaultMode,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '按实际走的接口校验配置（FIM 缺 Key 时拦下）',
    file: 'src/store.ts',
    search: "    const configIssue = plan.kind === 'fim' ? fimConfigError(settings) : chatConfigError(settings)",
    replace: '    const configIssue = null',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: 'FIM 路径用 FIM 的配置校验（只配 FIM 端点也能续写）',
    file: 'src/store.ts',
    search: "    const configIssue = plan.kind === 'fim' ? fimConfigError(settings) : chatConfigError(settings)",
    replace: '    const configIssue = chatConfigError(settings)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: 'FIM 只用于「插入新段」的动作',
    file: 'src/lib/fim.ts',
    search: "  if (meta.defaultMode !== 'append') return false",
    replace: '  // 变异：替换类动作也走 FIM',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 开关打开但没填地址不算启用',
    file: 'src/lib/fim.ts',
    search: "  return Boolean(fim && fim.enabled && (fim.endpoint ?? '').trim())",
    replace: '  return Boolean(fim && fim.enabled)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 请求省略空 suffix 字段',
    file: 'src/lib/ai.ts',
    search: '  if (suffix) body.suffix = suffix',
    replace: '  body.suffix = suffix',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 流式响应能解析 choices[0].text',
    file: 'src/lib/ai.ts',
    search: "    else if (typeof choice?.text === 'string') piece = choice.text",
    replace: '    // 变异：不认 legacy completions 的 text 字段',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 端点已带 /completions 时不重复拼接',
    file: 'src/lib/ai.ts',
    search: "    url.pathname = /\\/completions$/i.test(path) ? path : `${path}/completions`",
    replace: '    url.pathname = `${path}/completions`',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 的后文来自「后文段落」而不是空串',
    file: 'src/lib/context.ts',
    search: '  const suffix = prepared.followingText',
    replace: "  const suffix = ''",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '连续前文遇到缺口就停，不隔空拼接',
    file: 'src/lib/context.ts',
    search: '    if (!covered.has(p.id)) break',
    replace: '    if (!covered.has(p.id)) continue',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '启用 FIM 时 store 真的改走 FIM 请求',
    file: 'src/lib/context.ts',
    search: '  const candidate = shouldUseFim(metaOf(input), input.settings) ? buildFimPrompt(input) : null',
    replace: '  const candidate = null',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '老版本设置没有 fim 字段时补默认值',
    file: 'src/lib/storage.ts',
    search: '    fim: normalizeFim(r.fim),',
    replace: "    fim: r.fim as AiSettings['fim'],",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/fim.test.ts'] },
  },
  {
    name: '结果卡只给 FIM 运行标 FIM',
    file: 'src/components/ResultCard.tsx',
    search: '        {run.fim === true && (',
    replace: '        {true && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ResultCard.test.tsx'] },
  },
  {
    name: '撤销时重做栈裁剪方向不能反',
    file: 'src/lib/history.ts',
    search: '  const future = capFuture([current, ...history.future])',
    replace: '  const future = capPast([current, ...history.future])',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '重做时撤销栈裁剪方向不能反',
    file: 'src/lib/history.ts',
    search:
      '  return { applied, history: { past: capPast([...history.past, current]), future: rest } }',
    replace:
      '  return { applied, history: { past: capFuture([...history.past, current]), future: rest } }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '切分结果没变化时不记历史',
    file: 'src/store.ts',
    search: '    if (parts.length === 1 && doc.paragraphs[idx].text === parts[0]) return pid',
    replace: '    // 变异：无论如何都记一步历史',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '合并的历史快照带上 DOM 实时文本（撤销不吞字）',
    file: 'src/store.ts',
    search:
      '    const snapshotDoc =\n      curText === cur.text\n        ? doc\n        : { ...doc, paragraphs: doc.paragraphs.map((p) => (p.id === cur.id ? { ...p, text: curText } : p)) }',
    replace: '    const snapshotDoc = doc',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '段首合并带上 DOM 里未同步的实时文本',
    file: 'src/store.ts',
    search: '    paragraphs[idx - 1] = { ...prev, text: prev.text + curText }',
    replace: '    paragraphs[idx - 1] = { ...prev, text: prev.text + cur.text }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '旧结构 ParkedTab 缺 history 时兜底',
    file: 'src/store.ts',
    search: '    history: tab.history ?? emptyHistory(),',
    replace: '    history: tab.history,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '快捷键按语义属性识别段落正文',
    file: 'src/components/Editor.tsx',
    search: "      if (tag === 'TEXTAREA' && !target?.hasAttribute('data-para-editor')) return",
    replace: "      if (tag === 'TEXTAREA') return",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '连续输入合并要求时间差非负（时钟回拨保护）',
    file: 'src/lib/history.ts',
    search: '  return next.at >= prev.at && next.at - prev.at < HISTORY_COALESCE_MS',
    replace: '  return next.at - prev.at < HISTORY_COALESCE_MS',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '合并段落时清理上下文里的悬空引用',
    file: 'src/store.ts',
    search: '    pruneContextRefs((id) => id === cur.id)',
    replace: '    // 变异：不清理悬空引用',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '撤销时停掉进行中的流式生成',
    file: 'src/store.ts',
    search:
      '    if (!step) return\n    stopStreamingRunForHistory()\n    applySnapshot(step.applied)\n    // 撤销之后必须断开合并窗口',
    replace:
      '    if (!step) return\n    applySnapshot(step.applied)\n    // 撤销之后必须断开合并窗口',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '目标段落不存在时接受结果要提示用户',
    file: 'src/store.ts',
    search: "      get().toast('目标段落已被删除或合并，这次结果没有应用', 'error')",
    replace: '      // 变异：静默丢弃结果',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '撤销/重做刷新 updatedAt（列表排序不倒退）',
    file: 'src/store.ts',
    search: '  const doc = savedMetas ? { ...snap.doc, paragraphs } : touch({ ...snap.doc, paragraphs })',
    replace: '  const doc = { ...snap.doc, paragraphs }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '文本编辑记入撤销历史',
    file: 'src/store.ts',
    search: "    captureHistory('text', `para:${pid}`)",
    replace: '    // 变异：不记录文本编辑历史',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '新操作清空重做栈',
    file: 'src/lib/history.ts',
    search: '  return { past: capPast([...history.past, snap]), future: [] }',
    replace: '  return { past: capPast([...history.past, snap]), future: history.future }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '连续输入合并窗口是严格小于',
    file: 'src/lib/history.ts',
    search: '  return next.at >= prev.at && next.at - prev.at < HISTORY_COALESCE_MS',
    replace: '  return next.at >= prev.at && next.at - prev.at <= HISTORY_COALESCE_MS',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '历史超过上限丢最老的一条',
    file: 'src/lib/history.ts',
    search: '  return { past: capPast([...history.past, snap]), future: [] }',
    replace: '  return { past: [...history.past, snap], future: [] }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '回车切段是一步撤销（原子操作）',
    file: 'src/store.ts',
    search:
      "    captureHistory('structural', 'structure')\n    const paragraphs = doc.paragraphs.slice()\n    paragraphs[idx] = { ...paragraphs[idx], text: parts[0] }",
    replace: '    const paragraphs = doc.paragraphs.slice()\n    paragraphs[idx] = { ...paragraphs[idx], text: parts[0] }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '段首退格合并是一步撤销（原子操作）',
    file: 'src/store.ts',
    search:
      "    captureHistory('structural', 'structure', snapshotDoc)\n    const paragraphs = doc.paragraphs.slice()\n    paragraphs[idx - 1] = { ...prev, text: prev.text + curText }",
    replace: '    const paragraphs = doc.paragraphs.slice()\n    paragraphs[idx - 1] = { ...prev, text: prev.text + curText }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '接受 AI 结果记入撤销历史',
    file: 'src/store.ts',
    search:
      "    captureHistory('structural', 'structure')\n    const paragraphs = doc.paragraphs.slice()\n    if (run.mode === 'replace') {",
    replace:
      "    const paragraphs = doc.paragraphs.slice()\n    if (run.mode === 'replace') {",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '焦点离开菜单后不抢方向键',
    file: 'src/components/Editor.tsx',
    search: '      if (!menuRef.current?.contains(document.activeElement)) return',
    replace: '      // 变异：无条件抢方向键',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '标签溢出时当前标签滚进视区',
    file: 'src/components/TabBar.tsx',
    search: "    activeTabRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })",
    replace: '    // 变异：不滚动当前标签',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/TabBar.test.tsx'] },
  },
  {
    name: '⋯ 菜单打开后聚焦第一项',
    file: 'src/components/Editor.tsx',
    search: '    menuItemRefs.current.find((el): el is HTMLButtonElement => Boolean(el))?.focus()',
    replace: '    // 变异：不聚焦第一项',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '⋯ 菜单方向键在项间移动',
    file: 'src/components/Editor.tsx',
    search:
      '      const next = index < 0 ? items[0] : items[(index + step + items.length) % items.length]',
    replace: '      const next = items[0]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '⋯ 菜单点外部收起',
    file: 'src/components/Editor.tsx',
    search: '    document.addEventListener(\'pointerdown\', onDocPointer)',
    replace: '    // 变异：不监听外部点击',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '⋯ 菜单关闭后焦点回到触发器',
    file: 'src/components/Editor.tsx',
    search: '    setMenuOpen(false)\n    menuTriggerRef.current?.focus()',
    replace: '    setMenuOpen(false)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '⋯ 菜单选中后收起并执行对应动作',
    file: 'src/components/Editor.tsx',
    search:
      "                  onClick={() => {\n                    closeMenu()\n                    toggleReadOnly()\n                  }}",
    replace:
      "                  onClick={() => {\n                    toggleReadOnly()\n                  }}",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '切标签时还原各自的撤销历史',
    file: 'src/store.ts',
    search: '    history: tab.history ?? emptyHistory(),',
    replace: '    history: emptyHistory(),',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: '没有历史时撤销按钮禁用',
    file: 'src/components/Editor.tsx',
    search: 'disabled={!action.enabled || readOnly}',
    replace: 'disabled={readOnly}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '只读模式下撤销不生效',
    file: 'src/store.ts',
    search: '    if (!doc || readOnly) return\n    const step = undoStep(',
    replace: '    if (!doc) return\n    const step = undoStep(',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/history.test.ts'] },
  },
  {
    name: 'Ctrl+Shift+Z / Ctrl+Y 走重做',
    file: 'src/components/Editor.tsx',
    search: "      if (key === 'y' || e.shiftKey) state.redo()\n      else state.undo()",
    replace: '      state.undo()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '上下文只持久化手动卡片',
    file: 'src/store.ts',
    search: '  const stored: StoredContext = { version: 1, cards: userCardsOf(contextCards), autoExcluded }',
    replace: '  const stored: StoredContext = { version: 1, cards: contextCards, autoExcluded }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '打开文档时清理上下文的悬空段落引用',
    file: 'src/store.ts',
    search: '  const ctx = stored ? pruneStoredContext(stored, (id) => exists.has(id)) : undefined',
    replace: '  const ctx = stored',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '停用手动卡片后写盘',
    file: 'src/store.ts',
    search:
      "    set({\n      contextCards: get().contextCards.map((c) => (c.id === id ? { ...c, enabled: c.enabled === false } : c)),\n    })\n    persistUserContext()",
    replace:
      "    set({\n      contextCards: get().contextCards.map((c) => (c.id === id ? { ...c, enabled: c.enabled === false } : c)),\n    })",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '手动卡片排序后写盘',
    file: 'src/store.ts',
    search: '    set({ contextCards: next })\n    persistUserContext()',
    replace: '    set({ contextCards: next })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '备注正文不能保存为空',
    file: 'src/store.ts',
    search:
      "      if (!trimmed) {\n        get().toast('备注内容不能为空', 'error')\n        return\n      }",
    replace: '',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '删除文档时删掉持久化的上下文',
    file: 'src/lib/storage.ts',
    search: '  await delMany([docKey(id), ctxKey(id), outlineKey(id), versionsKey(id)])',
    replace: '  await delMany([docKey(id), outlineKey(id), versionsKey(id)])',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '刷新恢复标签时恢复持久化上下文',
    file: 'src/store.ts',
    search: '    ...tabRestorePatch(parkedEntryOf(active, storedById.get(activeId), outlineById.get(activeId))),',
    replace: '    ...tabRestorePatch(parkedEntryOf(active, undefined, outlineById.get(activeId))),',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '自动上下文窗口使用设置值（前文）',
    file: 'src/store.ts',
    search:
      '    const prevCount = Number.isInteger(settings.autoPrev)\n      ? Math.min(AUTO_PREV_MAX, Math.max(AUTO_PREV_MIN, settings.autoPrev))\n      : AUTO_PREV_DEFAULT',
    replace: '    const prevCount = AUTO_PREV_DEFAULT',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '备注加入时就按上限截断',
    file: 'src/store.ts',
    search: '    const t = raw.slice(0, CARD_TEXT_MAX)',
    replace: '    const t = raw',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '清空备注标题回退到默认标题',
    file: 'src/store.ts',
    search: '      label = patch.label.trim().slice(0, CARD_LABEL_MAX) || defaultLabelOf(card.kind)',
    replace: '      label = patch.label.trim().slice(0, CARD_LABEL_MAX) || card.label',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '排除列表用独立上限（不复用单卡 50 段上限）',
    file: 'src/lib/context-cards.ts',
    search: '  return { version: 1, cards, autoExcluded: cleanExcludedIds(r.autoExcluded) }',
    replace: '  return { version: 1, cards, autoExcluded: cleanIds(r.autoExcluded, CARD_PARAGRAPHS_MAX) }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '排除列表去重也保留最近一次（倒序去重）',
    file: 'src/lib/context-cards.ts',
    search: '  return cleanIds(raw.slice().reverse(), AUTO_EXCLUDED_MAX).reverse()',
    replace: '  return cleanIds(raw, AUTO_EXCLUDED_MAX)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '重建自动上下文时也夹住窗口上界（后文）',
    file: 'src/store.ts',
    search: '      ? Math.min(AUTO_NEXT_MAX, Math.max(AUTO_NEXT_MIN, settings.autoNext))',
    replace: '      ? Math.max(AUTO_NEXT_MIN, settings.autoNext)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '读回设置时夹住 contextWindow 边界',
    file: 'src/lib/storage.ts',
    search:
      '    contextWindow: pickBoundedInt(r.contextWindow, d.contextWindow, CONTEXT_WINDOW_MIN, CONTEXT_WINDOW_MAX),',
    replace: '    contextWindow: r.contextWindow as number,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '请求体 temperature 用共享边界夹取',
    file: 'src/lib/ai.ts',
    search:
      '  return Math.min(TEMPERATURE_MAX, Math.max(TEMPERATURE_MIN, rawTemp))',
    replace: '  return rawTemp',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '预算预留的 maxTokens 与请求体使用同一套边界',
    file: 'src/lib/context.ts',
    search: '  const reserve = reserveOverride ?? effectiveMaxTokens(settings?.maxTokens)',
    replace: '  const reserve = Number(settings?.maxTokens) || 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '请求体 max_tokens 用共享边界夹取',
    file: 'src/lib/limits.ts',
    search: '  return Math.min(MAX_TOKENS_MAX, Math.max(MAX_TOKENS_MIN, Math.floor(n)))',
    replace: '  return Math.floor(n)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '无效 maxTokens 回退默认值（请求与预算同口径）',
    file: 'src/lib/limits.ts',
    search: '  if (!Number.isFinite(n) || n <= 0) return MAX_TOKENS_DEFAULT',
    replace: '  if (!Number.isFinite(n) || n <= 0) return 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 输出上限沉到 fim.ts（请求体与预算共用）',
    file: 'src/lib/fim.ts',
    search: '  return Math.min(effectiveMaxTokens(settings?.maxTokens), FIM_MAX_TOKENS)',
    replace: '  return effectiveMaxTokens(settings?.maxTokens)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 请求体 max_tokens 用 fimReserveOf',
    file: 'src/lib/ai.ts',
    search: '    max_tokens: fimReserveOf(settings),',
    replace: '    max_tokens: maxTokensOf(settings),',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'estimateBudget 看用户改过的动作配置（metaOf）',
    file: 'src/lib/context.ts',
    search: '  const fim = shouldUseFim(metaOf(input), input.settings)',
    replace: '  const fim = shouldUseFim(actionMeta(input.actionId), input.settings)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'estimateBudget 对 FIM 动作按 FIM 预留口径',
    file: 'src/lib/context.ts',
    search:
      '  const { usable: total } = budgetOf(input.settings, fimReserveOf(input.settings))',
    replace: '  const { usable: total } = budgetOf(input.settings)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'FIM 预算预留按 FIM 的 4096 上限算',
    file: 'src/lib/context.ts',
    search: '  const { usable } = budgetOf(input.settings, fimReserveOf(input.settings))',
    replace: '  const { usable } = budgetOf(input.settings)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '读回设置时夹住 maxTokens 边界',
    file: 'src/lib/storage.ts',
    search: '    maxTokens: pickBoundedInt(r.maxTokens, d.maxTokens, MAX_TOKENS_MIN, MAX_TOKENS_MAX),',
    replace: '    maxTokens: r.maxTokens as number,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '卡片默认标题按类型区分',
    file: 'src/lib/context-cards.ts',
    search: "  if (kind === 'note') return '备注'",
    replace: '  if (false) return \'备注\'',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '重建自动上下文时也夹住窗口上界',
    file: 'src/store.ts',
    search: '      ? Math.min(AUTO_PREV_MAX, Math.max(AUTO_PREV_MIN, settings.autoPrev))',
    replace: '      ? Math.max(AUTO_PREV_MIN, settings.autoPrev)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '超长备注被截断时提示用户',
    file: 'src/store.ts',
    search:
      "    if (raw.length > CARD_TEXT_MAX) get().toast(`备注太长，已截断到 ${CARD_TEXT_MAX} 字`, 'info')",
    replace: '    // 变异：截断但不提示',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '温度按精度提交（不当成整数取整）',
    file: 'src/components/SettingsSheet.tsx',
    search: '    const rounded = precision === undefined ? Math.round(n) : Number(n.toFixed(precision))',
    replace: '    const rounded = Math.round(n)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '自动窗口数字框失焦时夹取范围',
    file: 'src/components/SettingsSheet.tsx',
    search: '    const clamped = Math.min(max, Math.max(min, rounded))',
    replace: '    const clamped = rounded',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/SettingsSheet.test.tsx'] },
  },
  {
    name: '卡片内按钮的键盘事件不冒泡成切换',
    file: 'src/components/ContextSheet.tsx',
    search: '                          if (e.target !== e.currentTarget) return',
    replace: '                          // 变异：不区分事件来源',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '改自动窗口后立即重建当前段落的自动卡',
    file: 'src/store.ts',
    search: '    if (patch.autoPrev !== undefined || patch.autoNext !== undefined || patch.smartWindow !== undefined) {',
    replace: '    if (false) {',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '自动上下文窗口使用设置值（后文）',
    file: 'src/store.ts',
    search:
      '    const nextCount = Number.isInteger(settings.autoNext)\n      ? Math.min(AUTO_NEXT_MAX, Math.max(AUTO_NEXT_MIN, settings.autoNext))\n      : AUTO_NEXT_DEFAULT',
    replace: '    const nextCount = AUTO_NEXT_DEFAULT',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '自动窗口设置越界时夹到范围内',
    file: 'src/lib/storage.ts',
    search: '    autoPrev: pickRange(r.autoPrev, d.autoPrev, AUTO_PREV_MIN, AUTO_PREV_MAX),',
    replace: '    autoPrev: r.autoPrev as number,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/context.test.ts'] },
  },
  {
    name: '持久化只取手动卡片（纯函数）',
    file: 'src/lib/context-cards.ts',
    search: "  return cards.filter((c) => c.source === 'user')",
    replace: '  return cards',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '段落卡没有段落引用时被丢弃',
    file: 'src/lib/context-cards.ts',
    search: '  if (paragraphIds.length === 0) return null',
    replace: '  // 变异：保留没有段落引用的空卡',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '悬空引用裁剪后全失效的段落卡整张丢弃',
    file: 'src/lib/context-cards.ts',
    search: '    if (ids.length === 0) continue',
    replace: '    // 变异：保留空段落卡',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '手动卡片排序到边界时不动',
    file: 'src/lib/context-cards.ts',
    search: '  if (target < 0 || target >= users.length) return cards',
    replace: '  // 变异：越界也交换',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '自动卡片点卡片不切换（防误删）',
    file: 'src/components/ContextSheet.tsx',
    search: '              const interactive = isUser && !editing',
    replace: '              const interactive = !editing',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '备注编辑保存写回 store',
    file: 'src/components/ContextSheet.tsx',
    search: '    updateContextCard(card.id, { label: editLabel, text: editText, category: editCategory })',
    replace: '    // 变异：保存不写回',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '拖动落点换算修正「移走造成的位移」',
    file: 'src/lib/actions.ts',
    search: '  return fromIndex < slot ? slot - 1 : slot',
    replace: '  return slot',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '位置没变化时返回同一引用（store 靠它跳过写盘）',
    file: 'src/lib/actions.ts',
    search: '  if (from === target) return actions',
    replace: '  // 变异：位置相同也返回新数组',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '键盘单步移动方向不能写反',
    file: 'src/lib/actions.ts',
    search: '  const target = from + dir',
    replace: '  const target = from - dir',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '「恢复默认排序」按真实顺序判断是否已是默认',
    file: 'src/lib/actions.ts',
    search: '  return mine.every((id, i) => id === expected[i])',
    replace: '  return true',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '恢复默认排序只调顺序、不动提示词',
    file: 'src/lib/actions.ts',
    search: '    if (ranked.has(action.id)) builtins.push(action)',
    replace: '    if (ranked.has(action.id)) builtins.push({ ...action, instruction: "" })',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '自定义动作在恢复默认排序后仍保留',
    file: 'src/lib/actions.ts',
    search: '  return [...builtins, ...customs]',
    replace: '  return builtins',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '排序位置没变化时不写盘',
    file: 'src/store.ts',
    search:
      '    const next = moveActionOrder(list, id, toIndex)\n    // 没变化（找不到 / 位置相同）就别写盘，避免白写一次 IndexedDB\n    if (next === list) return',
    replace:
      '    const next = moveActionOrder(list, id, toIndex)\n    // 变异：无论有没有变化都写盘\n    void 0',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/actionOrder.test.ts'] },
  },
  {
    name: '新增动作追加到末尾，不打乱已有顺序',
    file: 'src/store.ts',
    search: '    const merged = exists ? list.map((a) => (a.id === action.id ? action : a)) : [...list, action]',
    replace: '    const merged = exists ? list.map((a) => (a.id === action.id ? action : a)) : [action, ...list]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/actionOrder.test.ts'] },
  },
  {
    name: '排序模式下收起编辑与删除入口',
    file: 'src/components/ActionEditorSheet.tsx',
    search: '                  {!sorting && (\n                    <>\n                      <button',
    replace: '                  {true && (\n                    <>\n                      <button',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionSort.test.tsx'] },
  },
  {
    name: '只有一个动作时排序按钮禁用',
    file: 'src/components/ActionEditorSheet.tsx',
    search: '              disabled={!sorting && actions.length < 2}',
    replace: '              disabled={false}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionSort.test.tsx'] },
  },
  {
    name: '退出排序模式时取消进行中的拖动',
    file: 'src/components/useDragSort.ts',
    search: '  }, [count, enabled, cancel])',
    replace: '  }, [count, cancel])',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: '拖动中忽略其它触点的按下（多指不误提交排序）',
    file: 'src/components/useDragSort.ts',
    search:
      "      if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return\n      e.preventDefault()",
    replace: '      e.preventDefault()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },

  {
    name: '元素级 pointercancel 也按 pointerId 过滤',
    file: 'src/components/useDragSort.ts',
    search:
      '      if (activePointerRef.current !== null && activePointerRef.current !== e.pointerId) return\n      cancel()',
    replace: '      cancel()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: 'Esc 取消拖动时不再冒泡给 Sheet（面板不被关掉）',
    file: 'src/components/useDragSort.ts',
    search:
      "      e.preventDefault()\n      e.stopImmediatePropagation()\n      cancel()",
    replace: '      cancel()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionSort.test.tsx'] },
  },
  {
    name: 'Esc 监听挂在捕获阶段（同目标监听器之间才能拦住）',
    file: 'src/components/useDragSort.ts',
    search: "    window.addEventListener('keydown', onKey, true)",
    replace: "    window.addEventListener('keydown', onKey)",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ActionSort.test.tsx'] },
  },
  {
    name: 'window 兜底只收尾本次触碰点（多指不误伤）',
    file: 'src/components/useDragSort.ts',
    search: '        if (ev.pointerId !== pointerId) return',
    replace: '        // 变异：不按 pointerId 过滤',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: '指针捕获失败时 window 兜底收尾',
    file: 'src/components/useDragSort.ts',
    search: "      window.addEventListener('pointerup', finish)",
    replace: '      // 变异：不补 window 兜底监听',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: '拖动落点按下半区插到目标之后（含位移修正）',
    file: 'src/components/useDragSort.ts',
    search: '      const to = dropIndex(from, hit.index, position)',
    replace: '      const to = hit.index',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: '拖动松手在列表外视为取消',
    file: 'src/components/useDragSort.ts',
    search: '      if (!hit) return // 松手在列表外：当作取消',
    replace: '      // 变异：松手在列表外也提交到第一行',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/dragSort.test.tsx'] },
  },
  {
    name: '大纲层级夹到 1–3（脏数据不越界）',
    file: 'src/lib/outline.ts',
    search: '  return Math.min(OUTLINE_MAX_LEVEL, Math.max(1, level))',
    replace: '  return level',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲层级跳跃被压平（不出现没有父级的节点）',
    file: 'src/lib/outline.ts',
    search: '    const level = Math.min(node.level, maxAllowed)',
    replace: '    const level = node.level',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '空标题的节点被丢弃（标题是大纲的唯一必需内容）',
    file: 'src/lib/outline.ts',
    search: '    if (!title) continue',
    replace: '    // 变异：保留空标题节点',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '没有节点的大纲不算已采纳',
    file: 'src/lib/outline.ts',
    search: '    adopted: nodes.length > 0 && r.adopted === true,',
    replace: '    adopted: r.adopted === true,',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '正文指纹包含段落数（增删段能发现）',
    file: 'src/lib/outline.ts',
    search: '  return `${paragraphs.length}:${lengths}:${head}`',
    replace: '  return `${lengths}:${head}`',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '空大纲永远不算过期',
    file: 'src/lib/outline.ts',
    search: '  if (!outline.nodes.length) return false\n  return outline.sourceSig !== sourceSignature(paragraphs)',
    replace: '  return outline.sourceSig !== sourceSignature(paragraphs)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '追加节点继承最后一条的层级',
    file: 'src/lib/outline.ts',
    search: '  const anchor = anchorIndex === null ? fallback : nodes[anchorIndex]',
    replace: '  const anchor = anchorIndex === null ? null : nodes[anchorIndex]',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '升一级时子树跟着一起动',
    file: 'src/lib/outline.ts',
    search: '      return { ...n, level: n.level + shift }',
    replace: '      return n',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '降级要求前面有可当父级的同级节点',
    file: 'src/lib/outline.ts',
    search: '  for (let i = 0; i < index; i++) {\n    if (nodes[i].level === targetLevel - 1) return true\n  }\n  return false',
    replace: '  return true',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '空标题的编辑被拒绝（返回同一引用）',
    file: 'src/lib/outline.ts',
    search: '    if (!trimmed) return nodes',
    replace: '    if (!trimmed) return nodes.map((n) => (n.id === id ? { ...n, title: "", editedAt: now } : n))',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '内容没变时不刷新 editedAt',
    file: 'src/lib/outline.ts',
    search: '  if (title === node.title && note === node.note) return nodes',
    replace: '  // 变异：无论如何都刷新 editedAt',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '移动节点到原位置不返回新数组',
    file: 'src/lib/outline.ts',
    search: '  if (from === target) return nodes\n  const out = [...rest.slice(0, target), ...block, ...rest.slice(target)]',
    replace: '  const out = [...rest.slice(0, target), ...block, ...rest.slice(target)]',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '草稿态不标 stale（避免一提取就满屏标记）',
    file: 'src/lib/outline.ts',
    search: "  if (!outline.adopted) return 'ok'",
    replace: '  // 变异：草稿态也标注',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '没有映射的节点算未写',
    file: 'src/lib/outline.ts',
    search: "  if (node.paragraphIds.length === 0) return 'unwritten'",
    replace: '  // 变异：不区分未写',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '游离段落 = 不在任何节点映射里的段落',
    file: 'src/lib/outline.ts',
    search: '  return paragraph.text.trim() !== \'\' && !mapped.has(paragraph.id)',
    replace: '  return !mapped.has(paragraph.id)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '注入文本只含标题层级，不含正文',
    file: 'src/lib/outline.ts',
    search: "  const indent = '  '.repeat(indentOf(node.level))",
    replace: "  const indent = ''",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '解析模型返回时跳过 JSON 前后的说明文字',
    file: 'src/lib/model-json.ts',
    search: '      const start = trimmed.indexOf(open)\n      const end = trimmed.lastIndexOf(close)',
    replace: '      const start = 0\n      const end = trimmed.length',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '段落序号越界/重复被丢掉',
    file: 'src/lib/outline-extract.ts',
    search: '    if (!Number.isInteger(n) || n < 1 || n > paragraphs.length || seen.has(n)) continue',
    replace: '    if (!Number.isInteger(n) || n < 1 || n > paragraphs.length) continue',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取时超长正文按段落截断',
    file: 'src/lib/outline-extract.ts',
    search: '    if (totalChars + cost > OUTLINE_INPUT_MAX_CHARS || totalTokens + tokens > budgetTokens) {',
    replace: '    if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '没有配置时不发请求（提取与检查共用的请求层）',
    file: 'src/lib/chat-once.ts',
    search: '  return Boolean(normalizeBaseUrl(settings.baseUrl) && settings.apiKey.trim() && settings.model.trim())',
    replace: '  return true',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '生成中不允许并发提取大纲',
    file: 'src/store.ts',
    search: [
      "    if (run?.status === 'streaming') {",
      "      get().toast('等当前生成结束再提取大纲', 'error')",
      '      return false',
      '    }',
    ].join('\n'),
    replace: '    // 变异：允许并发提取',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '删除节点不删除正文',
    file: 'src/store.ts',
    search: [
      '    const next = removeNode(outline.nodes, id)',
      '    if (next.length === outline.nodes.length) return',
      '    // 只删节点，绝不连带删正文：正文保留，由用户决定怎么处理',
    ].join('\n'),
    replace: [
      '    const doomed = new Set(outline.nodes.find((n) => n.id === id)?.paragraphIds ?? [])',
      '    const next = removeNode(outline.nodes, id)',
      '    if (next.length === outline.nodes.length) return',
      '    // 变异：顺手把映射到的正文一起删掉（错误做法）',
      '    const doc = get().doc',
      '    if (doc) {',
      '      const paragraphs = doc.paragraphs.filter((p) => !doomed.has(p.id))',
      '      if (paragraphs.length > 0) set({ doc: { ...doc, paragraphs } })',
      '    }',
    ].join('\n'),
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '编辑节点自动采纳大纲',
    file: 'src/store.ts',
    search:
      '    const next = updateNode(outline.nodes, id, patch, Date.now())\n    if (next === outline.nodes) return\n    // 编辑即采纳：用户投入了精力，草稿态到此结束\n    set({ outline: { ...outline, nodes: next, adopted: true } })',
    replace:
      '    const next = updateNode(outline.nodes, id, patch, Date.now())\n    if (next === outline.nodes) return\n    // 变异：编辑后不采纳\n    set({ outline: { ...outline, nodes: next } })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '大纲按文档持久化（切标签不串）',
    file: 'src/store.ts',
    search: '    outline: tab.outline ?? emptyOutline(),',
    replace: '    outline: emptyOutline(),',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '提取结果不写进切换后的文档（跨文档污染）',
    file: 'src/store.ts',
    search: '    if (switchedAway || controller.signal.aborted || get().readOnly) return false',
    replace: '    if (get().readOnly) return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '提取进行中重复点击被挡住',
    file: 'src/store.ts',
    search: '    if (get().outlineLoading || get().outlineCheckLoading) return false',
    replace: '    // 变异：允许并发提取',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '只读模式锁住大纲编辑（updateOutlineNode）',
    file: 'src/store.ts',
    search: '  updateOutlineNode: (id, patch) => {\n    const { outline, readOnly } = get()\n    if (readOnly) return',
    replace: '  updateOutlineNode: (id, patch) => {\n    const { outline } = get()\n    if (false) return',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '只读模式锁住采纳与恢复上一版',
    file: 'src/store.ts',
    search: '  adoptOutline: () => {\n    const { outline, readOnly } = get()\n    if (readOnly) return',
    replace: '  adoptOutline: () => {\n    const { outline } = get()\n    if (false) return',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'removeNodeKeepChildren 把所有子节点都升一级',
    file: 'src/lib/outline.ts',
    search: '  for (let i = index; i < end - 1; i++) {',
    replace: '  for (let i = index; i < index + 1; i++) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '点当前标签不会误杀进行中的提取',
    file: 'src/store.ts',
    search: [
      '    // 守卫要在 abort 之前：点「当前标签」或点一个不存在的标签什么都不会发生，',
      '    // 不该顺手把正在进行的提取杀掉（那还会多弹一句「提取被取消了」）',
      '    if (state.doc?.id === id) return',
      '    if (!state.parkedTabs[id]) return',
      '    abortOutlineRequests()',
    ].join('\n'),
    replace: '    abortOutlineRequests()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '返回列表也取消提取',
    file: 'src/store.ts',
    search: '  backToList: () => {\n    abortOutlineRequests()',
    replace: '  backToList: () => {',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '关闭后台标签不误杀当前文档的提取',
    file: 'src/store.ts',
    search: '    if (isActive) abortOutlineRequests()',
    replace: '    abortOutlineRequests()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '关闭当前标签也取消提取',
    file: 'src/store.ts',
    search: '    if (isActive) abortOutlineRequests()',
    replace: '    // 变异：不取消提取',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '只读模式锁住恢复上一版（restoreOutlinePrevious）',
    file: 'src/store.ts',
    search: '  restoreOutlinePrevious: () => {\n    const { outline, readOnly } = get()\n    if (readOnly) return',
    replace: '  restoreOutlinePrevious: () => {\n    const { outline } = get()\n    if (false) return',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '切文档时取消进行中的大纲提取',
    file: 'src/store.ts',
    search: '  // 切文档就取消进行中的大纲提取：结果已注定被丢弃，继续读流只是白烧 token\n  abortOutlineRequests()',
    replace: '  // 变异：不取消提取',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '打开文档时读回持久化的大纲',
    file: 'src/store.ts',
    search: '    const [stored, outline] = await Promise.all([loadDocContext(id), loadDocOutline(id)])',
    replace: '    const stored = await loadDocContext(id)\n    const outline = undefined',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '删除父节点连同子树一起删（不留孤儿）',
    file: 'src/lib/outline.ts',
    search: '  while (end < nodes.length && nodes[end].level > level) end += 1\n  return normalizeLevels([...nodes.slice(0, index), ...nodes.slice(end)])',
    replace: '  return nodes.filter((n) => n.id !== id)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '移动节点连同子树一起搬',
    file: 'src/lib/outline.ts',
    search: '  const out = [...rest.slice(0, target), ...block, ...rest.slice(target)]',
    replace: '  const out = [...rest.slice(0, target), block[0], ...rest.slice(target)]',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },

  {
    name: '单段超长时截断（不会整段发出去）',
    file: 'src/lib/outline-extract.ts',
    search: '    if (chars.length > OUTLINE_PARA_MAX_CHARS) {',
    replace: '    if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '段落序号不接受布尔/数组等脏输入',
    file: 'src/lib/outline-extract.ts',
    search: [
      "    } else if (typeof item === 'string' && /^\\d+$/.test(item.trim())) {",
      '      n = Number(item.trim())',
      '    } else {',
      '      continue',
      '    }',
    ].join('\n'),
    replace: '    } else {\n      n = Number(item)\n    }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '模型直接返回顶层数组时也能解析',
    file: 'src/lib/model-json.ts',
    search: "    for (const [open, close] of [\n      ['{', '}'],\n      ['[', ']'],\n    ]) {",
    replace: "    for (const [open, close] of [\n      ['{', '}'],\n    ]) {",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },

  {
    name: '大纲面板：正文改过后过期提示会实时更新',
    file: 'src/components/OutlineSheet.tsx',
    search: '    [open, doc, outline],',
    replace: '    [],',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：改名按 Esc 取消（不写入）',
    file: 'src/components/OutlineSheet.tsx',
    search: [
      '                            e.stopPropagation()',
      '                            setEditingId(null)',
    ].join('\n'),
    replace: [
      '                            e.stopPropagation()',
      '                            commitTitle(node)',
    ].join('\n'),
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：删除确认文案带上子条目数',
    file: 'src/components/OutlineSheet.tsx',
    search: '    const tip = count > 1 ? `删除「${node.title}」连同 ${count - 1} 个子条目？\\n正文不会被改动。` : `删除「${node.title}」？\\n正文不会被改动。`',
    replace: '    const tip = `删除「${node.title}」？\\n正文不会被改动。`',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：新增条目自动进入编辑态',
    file: 'src/components/OutlineSheet.tsx',
    search: '                        if (id) setJustAdded(id)',
    replace: '                        // 变异：不自动进入编辑',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：草稿态显示采纳入口',
    file: 'src/components/OutlineSheet.tsx',
    search: '        {nodes.length > 0 && !outline.adopted && (',
    replace: '        {nodes.length > 0 && outline.adopted && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：层级缩进按 level 递增',
    file: 'src/components/OutlineSheet.tsx',
    search: "style={{ '--outline-indent': `${(node.level - 1) * OUTLINE_INDENT_PX}px` } as CSSProperties}",
    replace: "style={{ '--outline-indent': '0px' } as CSSProperties}",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：只读时禁用改名',
    file: 'src/components/OutlineSheet.tsx',
    search: '                        onClick={() => startEdit(node)}\n                        disabled={readOnly}',
    replace: '                        onClick={() => startEdit(node)}\n                        disabled={false}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：空正文时提取按钮禁用',
    file: 'src/components/OutlineSheet.tsx',
    search: '            disabled={!canExtract || emptyDoc}',
    replace: '            disabled={!canExtract}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '⋯ 菜单包含大纲入口',
    file: 'src/components/Editor.tsx',
    search: "                    openSheet('outline')",
    replace: "                    openSheet('context')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorHistory.test.tsx'] },
  },
  {
    name: '大纲面板：清空后仍渲染工具行（恢复上一版可达）',
    file: 'src/components/OutlineSheet.tsx',
    search: '        {(nodes.length > 0 || outline.previous || !readOnly) && (',
    replace: '        {nodes.length > 0 && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：行内编辑 Esc 阻断传播（不连带关面板）',
    file: 'src/components/OutlineSheet.tsx',
    search: '                            e.stopPropagation()\n                            setEditingId(null)',
    replace: '                            setEditingId(null)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：底部添加条目也自动进入编辑态',
    file: 'src/components/OutlineSheet.tsx',
    search: '              onClick={() => {\n                const id = addNode()\n                if (id) setJustAdded(id)\n              }}',
    replace: '              onClick={() => {\n                addNode()\n              }}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：空大纲也能手动加条目',
    file: 'src/components/OutlineSheet.tsx',
    search: '        {(nodes.length > 0 || outline.previous || !readOnly) && (',
    replace: '        {(nodes.length > 0 || outline.previous) && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：要点输入 Esc 阻断传播',
    file: 'src/components/OutlineSheet.tsx',
    search: '                              e.stopPropagation()\n                              setNoteId(null)',
    replace: '                              setNoteId(null)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：空大纲时「清空」禁用',
    file: 'src/components/OutlineSheet.tsx',
    search: '              disabled={readOnly || nodes.length === 0}',
    replace: '              disabled={readOnly}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：清空后空态文案指向恢复上一版',
    file: 'src/components/OutlineSheet.tsx',
    search: "            <div className=\"empty-title\">{outline.previous ? '大纲已清空' : '还没有大纲'}</div>",
    replace: "            <div className=\"empty-title\">还没有大纲</div>",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：只读 + 已清空时不指引禁用按钮',
    file: 'src/components/OutlineSheet.tsx',
    search: "  const previousHint = readOnly\n    ? '内容还在；退出只读后可以用「恢复上一版」找回来。'",
    replace: "  const previousHint = readOnly\n    ? '内容还在，点下面的「恢复上一版」就能找回来；也可以重新从正文提取。'",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '同级拖拽等距时按拖动方向取锚点',
    file: 'src/lib/outline.ts',
    search: '  const preferLater = anchor > index',
    replace: '  const preferLater = false',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '同级拖拽取最近的锚点（不是恒取第一个）',
    file: 'src/lib/outline.ts',
    search: [
      '  let best = anchors[0]',
      '  for (const candidate of anchors) {',
      '    const distance = Math.abs(candidate - anchor)',
      '    const bestDistance = Math.abs(best - anchor)',
      '    if (distance < bestDistance || (preferLater && distance === bestDistance)) best = candidate',
      '  }',
    ].join('\n'),
    replace: '  const best = anchors[0]',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '同级只有一个条目时不许拖',
    file: 'src/lib/outline.ts',
    search: '  if (anchors.length <= 2) return null',
    replace: '  if (anchors.length === 0) return null',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '拖回原位不产生新数组',
    file: 'src/lib/outline.ts',
    search: '  if (best === index) return null\n  return best < index ? best : best - blockLen',
    replace: '  return best < index ? best : best - blockLen',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '同级区间从父级边界开始（不把叔叔节点算进兄弟）',
    file: 'src/lib/outline.ts',
    search: '  let start = index\n  while (start > 0 && nodes[start - 1].level >= level) start -= 1',
    replace: '  const start = 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'subtreeRange 覆盖整棵子树',
    file: 'src/lib/outline.ts',
    search: '  let end = index + 1\n  while (end < nodes.length && nodes[end].level > level) end += 1\n  return { start: index, end }',
    replace: '  return { start: index, end: index + 1 }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '拖拽排序只读时被拒绝（走 moveOutlineNode 的守卫）',
    file: 'src/store.ts',
    search: '  moveOutlineNode: (id, toIndex) => {\n    const { outline, readOnly } = get()\n    if (readOnly) return',
    replace: '  moveOutlineNode: (id, toIndex) => {\n    const { outline } = get()\n    if (false) return',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '拖拽排序走吸附（不直接用落点）',
    file: 'src/store.ts',
    search: '    const target = siblingDropTarget(outline.nodes, id, dropTo)',
    replace: '    const target = dropTo',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '大纲面板：升降级按钮接上 changeLevel',
    file: 'src/components/OutlineSheet.tsx',
    search: '                      onClick={() => changeLevel(node.id, -1)}',
    replace: '                      onClick={() => undefined}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：升降级按钮的边界禁用',
    file: 'src/components/OutlineSheet.tsx',
    search: '                      disabled={!limitsOf(node.id).up}',
    replace: '                      disabled={false}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲面板：同级无兄弟时拖拽手柄禁用',
    file: 'src/components/OutlineSheet.tsx',
    search: '                    disabled={!limitsOf(node.id).drag}',
    replace: '                    disabled={false}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '升降级按钮与 changeLevel 共用一份判定（子树超上限要置灰）',
    file: 'src/components/OutlineSheet.tsx',
    search: '        down: !readOnly && canChangeLevel(nodes, node.id, 1),',
    replace: '        down: !readOnly && node.level < OUTLINE_MAX_LEVEL,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: 'canChangeLevel 拦住「子树会超出层级上限」',
    file: 'src/lib/outline.ts',
    search: '    if (nodes[i].level + shift > OUTLINE_MAX_LEVEL) return false',
    replace: '    if (false) return false',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'canReorder 需要第二个同级兄弟',
    file: 'src/lib/outline.ts',
    search: '  return siblingAnchors(nodes, id).length > 2',
    replace: '  return siblingAnchors(nodes, id).length > 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '只读时拖拽提示说的是只读而非「无需排序」',
    file: 'src/components/OutlineSheet.tsx',
    search: "    if (readOnly) return '只读状态下不能调整顺序'",
    replace: "    if (readOnly) return '同级没有其他条目，无需排序'",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '大纲注入：空大纲自动跳过（不发空的【大纲】段）',
    file: 'src/lib/context.ts',
    search: 'if (outline) parts.push',
    replace: 'if (true) parts.push',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲注入：超预算时逐层往下砍',
    file: 'src/lib/context.ts',
    search: '    outlineLevel -= 1',
    replace: '    outlineLevel = 1',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲注入：省略层数如实写进 trimmed',
    file: 'src/lib/context.ts',
    search: '    trimmed.push(`大纲较长，已省略第 ${outlineLevel + 1} 层条目（超出模型上下文预算）`)',
    replace: '    // 变异：不提示省略了哪一层',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲注入：FIM 下明确提示不发送大纲',
    file: 'src/lib/context.ts',
    search: '      else if (card.kind === \'outline\') outlineLabels.push(label)',
    replace: '      else if (card.kind === \'outline\') looseLabels.push(label)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲注入文本带层级编号',
    file: 'src/lib/outline.ts',
    search: '    const path = numbers[index]',
    replace: '    const path = String(node.level)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲覆盖检查发现游离段落与重复映射',
    file: 'src/lib/outline.ts',
    search: '      if (peers.has(id)) overlaps.add(id)',
    replace: '      if (false) overlaps.add(id)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲注入按最大层截断',
    file: 'src/lib/outline.ts',
    search: '    if (node.level > maxLevel) {\n      dropped.add(node.level)\n      continue\n    }',
    replace: '    if (false) {\n      dropped.add(node.level)\n      continue\n    }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '上下文卡片：大纲卡只存引用（清洗不放行空引用卡）',
    file: 'src/lib/context-cards.ts',
    search: "  if (kind === 'outline') {",
    replace: "  if (false) {",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '上下文面板：没有大纲时「加入大纲」禁用',
    file: 'src/components/ContextSheet.tsx',
    search: '                disabled={readOnly || outlineNodes.length === 0}',
    replace: '                disabled={readOnly}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '上下文面板：大纲卡预览读实时大纲（不存快照）',
    file: 'src/components/ContextSheet.tsx',
    search: "  if (card.kind === 'outline') return outlineToContextText(outlineNodes).text",
    replace: "  if (card.kind === 'outline') return card.text ?? ''",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '大纲卡不会重复添加',
    file: 'src/store.ts',
    search: "    if (contextCards.some((c) => c.kind === 'outline')) return false",
    replace: '    if (false) return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '导入上下文：prune 保留大纲卡（刷新后不消失）',
    file: 'src/lib/context-cards.ts',
    search: "    if (card.kind === 'note' || card.kind === 'outline') {",
    replace: "    if (card.kind === 'note') {",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '卡片默认标题：大纲卡叫「大纲」',
    file: 'src/lib/context-cards.ts',
    search: "  if (kind === 'outline') return '大纲'",
    replace: "  if (false) return '大纲'",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '估算预算时把大纲 token 计入上下文段',
    file: 'src/lib/context.ts',
    search: '  const context = used - target',
    replace: '  const context = used - target - estimateTokens(prepared.outline)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '上下文面板：预算估算带上大纲',
    file: 'src/components/ContextSheet.tsx',
    search: '      outlineNodes,\n      settings,',
    replace: '      settings,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: '草稿态不标注正文（避免满屏标记）',
    file: 'src/lib/outline.ts',
    search: '  if (!outline.adopted || nodes.length === 0) return marks',
    replace: '  if (nodes.length === 0) return marks',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '不在任何节点里的段落标成「大纲外」',
    file: 'src/lib/outline.ts',
    search: "      if (isOrphanParagraph(paragraph, mapped)) marks.set(paragraph.id, 'orphan')",
    replace: "      if (false) marks.set(paragraph.id, 'orphan')",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '节点被改过的段落标「待同步」',
    file: 'src/lib/outline.ts',
    search: '    if (owners.some((id) => staleNodeIds.has(id))) marks.set(paragraph.id, \'stale\')',
    replace: '    // 变异：不标待同步',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '标记已同步会清掉 editedAt',
    file: 'src/lib/outline.ts',
    search: '  const { editedAt: _drop, ...rest } = node',
    replace: '  const rest = node',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '已同步的节点不重复产生新数组',
    file: 'src/lib/outline.ts',
    search: '  if (node.editedAt === undefined) return nodes',
    replace: '  if (false) return nodes',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '正文侧渲染待同步标注',
    file: 'src/components/ParagraphBlock.tsx',
    search: "            {outlineMark === 'stale' && <span className=\"para-badge para-badge--stale\">大纲待同步</span>}",
    replace: '            {false && <span className="para-badge para-badge--stale">大纲待同步</span>}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '正文侧渲染大纲外标注',
    file: 'src/components/ParagraphBlock.tsx',
    search: "            {outlineMark === 'orphan' && <span className=\"para-badge para-badge--orphan\">大纲外内容</span>}",
    replace: '            {false && <span className="para-badge para-badge--orphan">大纲外内容</span>}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '面板的「已同步」清掉待同步标记',
    file: 'src/store.ts',
    search: '    const next = markNodeSynced(outline.nodes, id)',
    replace: '    const next = outline.nodes',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '同一段被多个节点映射时按 last-wins 取 owner（回归：先出现的节点 stale 也要标）',
    file: 'src/lib/outline.ts',
    search: '    if (owners.some((id) => staleNodeIds.has(id))) marks.set(paragraph.id, \'stale\')',
    replace: '    if (staleNodeIds.has(owners[owners.length - 1])) marks.set(paragraph.id, \'stale\')',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '「已同步」不顺手把草稿变成已采纳',
    file: 'src/store.ts',
    search: '    set({ outline: { ...outline, nodes: next } })\n    persistOutline()\n    get().toast(\'已标记为同步\', \'success\')',
    replace: '    set({ outline: { ...outline, nodes: next, adopted: true } })\n    persistOutline()\n    get().toast(\'已标记为同步\', \'success\')',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '语义检查：没有大纲时不发请求',
    file: 'src/lib/outline-check.ts',
    search: '  if (!nodes.length) {',
    replace: '  if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：空正文时不发请求',
    file: 'src/lib/outline-check.ts',
    search: "  if (!paragraphs.length || paragraphs.every((p) => !(p.text ?? '').trim())) {",
    replace: '  if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：条目编号要写进提示词（模型才能回指）',
    file: 'src/lib/outline-check.ts',
    search: '      return `${indent}#${index + 1} ${node.title}`',
    replace: '      return `${indent}${node.title}`',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：序号越界/非整数的问题被丢弃',
    file: 'src/lib/outline-check.ts',
    search: '    else if (typeof r.node === \'number\' && Number.isInteger(r.node) && r.node >= 0) index = r.node\n    else continue',
    replace: '    else index = 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：severity 只认 major，其余归 minor',
    file: 'src/lib/outline-check.ts',
    search: "      severity: r.severity === 'major' ? 'major' : 'minor',",
    replace: "      severity: 'minor',",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：没有说明的问题被丢弃（不可操作）',
    file: 'src/lib/outline-check.ts',
    search: '    if (!detail) continue',
    replace: '    if (false) continue',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：问题条数设上限',
    file: 'src/lib/outline-check.ts',
    search: '    if (issues.length >= OUTLINE_CHECK_MAX_ISSUES) break',
    replace: '    if (false) break',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：空对象不能当成「一切正常」',
    file: 'src/lib/outline-check.ts',
    search: '  if (!payload.summary && !payload.issues.length) {',
    replace: '  if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：长文截断后请求里不含未覆盖段落',
    file: 'src/lib/outline-check.ts',
    search: '  const { used, truncated } = fitParagraphs(paragraphs, budgetTokens)',
    replace: '  const { used, truncated } = { used: paragraphs, truncated: false }',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '共享请求层：超时与取消区分',
    file: 'src/lib/chat-once.ts',
    search: '      if (timedOut) {',
    replace: '      if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '语义检查：被忽略的问题不再让节点显示跑偏',
    file: 'src/lib/outline-check.ts',
    search: '    if (skip.has(issue.id)) continue',
    replace: '    if (false) continue',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'store：检查要已采纳的大纲',
    file: 'src/store.ts',
    search: '    if (!outline.adopted) {\n      get().toast(\'先采纳这份大纲再检查\', \'error\')\n      return false\n    }',
    replace: '    // 变异：草稿也允许检查',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    // 与上一条同锚点但方向不同：上一条退化为「只看自己」，这条只看「检查在途」，
    // 用来单独归因「提取在途时不允许并发检查」这条需求
    name: 'store：提取在途时也不允许检查',
    file: 'src/store.ts',
    search: '    if (get().outlineCheckLoading || get().outlineLoading) return false',
    replace: '    // 变异：允许并发检查',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：检查期间切文档则丢弃结果',
    file: 'src/store.ts',
    search: '    // await 期间切了文档：结果属于上一篇，整体丢弃（不 toast、不写入）\n    if (get().doc?.id !== startedDocId) return false',
    replace: '    // 变异：不校验文档',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：检查失败保留上一次结果',
    file: 'src/store.ts',
    search: '    if (!result.ok) {\n      get().toast(result.error?.message ?? \'检查失败\', \'error\')\n      return false\n    }',
    replace: '    if (!result.ok) {\n      set({ outlineCheck: null })\n      get().toast(result.error?.message ?? \'检查失败\', \'error\')\n      return false\n    }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：新一轮结果清空上一轮的忽略列表',
    file: 'src/store.ts',
    search: '      // 新一轮结果 → 上一轮的「忽略」作废\n      outlineCheckDismissed: [],',
    replace: '      outlineCheckDismissed: get().outlineCheckDismissed,',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：换版大纲时检查结论作废',
    file: 'src/store.ts',
    search: '    set({ outline: preview.next, outlinePreview: null, outlineCheck: null, outlineCheckDismissed: [] })',
    replace: '    set({ outline: preview.next, outlinePreview: null, outlineCheckDismissed: [] })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：写进要点要截断到上限',
    file: 'src/store.ts',
    search: '    const clipped = Array.from(merged).slice(0, OUTLINE_NOTE_MAX).join(\'\')',
    replace: '    const clipped = merged',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：过期判定看正文指纹',
    file: 'src/store.ts',
    search: '    if (outlineCheck.docSig !== sourceSignature(doc.paragraphs)) return true',
    replace: '    if (false) return true',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'store：过期判定看大纲指纹',
    file: 'src/store.ts',
    search: '    return outlineCheck.outlineSig !== outlineSignature(outline.nodes)',
    replace: '    return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: 'UI：草稿态不显示检查入口',
    file: 'src/components/OutlineSheet.tsx',
    search: '        {nodes.length > 0 && outline.adopted && (',
    replace: '        {nodes.length > 0 && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: 'UI：节点行显示「跑偏」徽标',
    file: 'src/components/OutlineSheet.tsx',
    search: '                      {deviateIds.has(node.id) && <span className="outline-tag outline-tag--deviate">跑偏</span>}',
    replace: '                      {false && <span className="outline-tag outline-tag--deviate">跑偏</span>}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: 'UI：整体性问题不显示「写进要点」',
    file: 'src/components/OutlineSheet.tsx',
    search: '                          {issue.nodeId && (',
    replace: '                          {true && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: '恢复上一版大纲时检查结论作废',
    file: 'src/store.ts',
    search: '      // 换回旧版大纲：检查结论的节点对应关系已失效\n      outlineCheck: null,',
    replace: '      // 变异：保留旧结论',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '清空大纲时检查结论作废',
    file: 'src/store.ts',
    search: "    set({ outline: { ...emptyOutline(), previous }, outlineCheck: null, outlineCheckDismissed: [] })",
    replace: '    set({ outline: { ...emptyOutline(), previous } })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '切标签时检查结论作废',
    file: 'src/store.ts',
    search: '    // 检查结果是「当次大纲 + 当次正文」的结论，跨标签切换一律丢弃，不随 parked 带走\n    outlineCheck: null,',
    replace: '    // 变异：结论跟着 parked 带走',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '提取在途时不允许检查（避免基于旧大纲）',
    file: 'src/store.ts',
    search: '    if (get().outlineCheckLoading || get().outlineLoading) return false',
    replace: '    if (get().outlineCheckLoading) return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '重新检查后「已写入」复位（id 每轮重编号）',
    file: 'src/components/OutlineSheet.tsx',
    search: '  if (appliedFor !== check) {\n    setAppliedFor(check)\n    setAppliedIssues([])\n  }',
    replace: '  // 变异：不重置已写入',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: '问题都被忽略时文案不说成「没发现偏离」',
    file: 'src/components/OutlineSheet.tsx',
    search: "  if (check.issues.length > 0) return '本轮发现的问题都已忽略。'",
    replace: "  if (check.issues.length > 0) return '没有发现明显偏离。'",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: '写进要点后按钮变成「已写入」',
    file: 'src/components/OutlineSheet.tsx',
    search: "                              disabled={readOnly || appliedIssues.includes(issue.id)}",
    replace: '                              disabled={readOnly}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineCheck.test.tsx'] },
  },
  {
    name: '段落范围从映射 id 折算成第几段',
    file: 'src/lib/outline.ts',
    search: '    if (idx < from) from = idx\n    if (idx > to) to = idx',
    replace: '    from = 0\n    to = paragraphs.length - 1',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '不连续覆盖的标签要说明「几处」',
    file: 'src/lib/outline.ts',
    search: '  if (range.count === range.to - range.from + 1) return `第 ${range.from}–${range.to} 段`',
    replace: '  if (true) return `第 ${range.from}–${range.to} 段`',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '定位会收起面板（否则手机上看不到正文）',
    file: 'src/store.ts',
    search: '    set({ locatedRange, sheet: null })',
    replace: '    set({ locatedRange })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '条目显示可点的段落范围（不是「N 段」）',
    file: 'src/components/OutlineSheet.tsx',
    search: '                      {rangeLabels.has(node.id) ? (',
    replace: '                      {false ? (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineSheet.test.tsx'] },
  },
  {
    name: '高亮只覆盖被定位的那几段',
    file: 'src/components/ParagraphBlock.tsx',
    search: "  if (located) paraClasses.push('para--located')",
    replace: "  if (false && located) paraClasses.push('para--located')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '提示词要求父级覆盖子级段落',
    file: 'src/lib/outline-extract.ts',
    search: "    '- 父级必须覆盖它下面所有子级的段落（父级与子级允许重叠），子级只覆盖自己那几段。',",
    replace: '    // 变异：不声明父级映射约定',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '回列表要清掉定位高亮',
    file: 'src/store.ts',
    search: '    set({ listOpen: true, sheet: null, run: null, locatedRange: null })',
    replace: '    set({ listOpen: true, sheet: null, run: null })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '关掉最后一个标签要清掉定位高亮',
    file: 'src/store.ts',
    search: '      // 关掉最后一个标签也是「离开正文」：定位高亮不能留到下次打开\n      locatedRange: null,',
    replace: '      // 变异：保留定位高亮',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '再次打开同一篇要清掉定位高亮',
    file: 'src/store.ts',
    search: '      set({ listOpen: false, sheet: null, locatedRange: null })',
    replace: '      set({ listOpen: false, sheet: null })',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/outline.test.ts'] },
  },
  {
    name: '大纲条：草稿态不显示',
    file: 'src/components/OutlineBar.tsx',
    search: '  const visible = Boolean(doc && outline.nodes.length && outline.adopted && sheet === null)',
    replace: '  const visible = Boolean(doc && outline.nodes.length && sheet === null)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：面板打开时不显示（会被盖住）',
    file: 'src/components/OutlineBar.tsx',
    search: '  const visible = Boolean(doc && outline.nodes.length && outline.adopted && sheet === null)',
    replace: '  const visible = Boolean(doc && outline.nodes.length && outline.adopted)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：当前条目取层级最深的一个',
    file: 'src/lib/outline.ts',
    search: '    if (!best || node.level > best.level) best = node',
    replace: '    if (!best) best = node',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：点条目会定位并高亮对应段落',
    file: 'src/components/OutlineBar.tsx',
    search: '              onClick={() => locateNode(node.id)}',
    replace: '              onClick={() => undefined}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：「编辑」能打开面板',
    file: 'src/components/OutlineBar.tsx',
    search: "          onClick={() => openSheet('outline')}",
    replace: '          onClick={() => undefined}',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：收起后不渲染条目',
    file: 'src/components/OutlineBar.tsx',
    search: '  if (!open) {',
    replace: '  if (false) {',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：展开后要把当前条目滚进可视区（callback ref）',
    file: 'src/components/OutlineBar.tsx',
    search: "    if (!el) return\n    el.scrollIntoView({ inline: 'nearest', block: 'nearest' })",
    replace: "    if (!el) return",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条：按钮不能放进会横向滚动的条目区',
    file: 'src/components/OutlineBar.tsx',
    search: '      <div className="outline-bar-actions">',
    replace: '      <div className="outline-bar-scroll">',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineBar.test.tsx'] },
  },
  {
    name: '大纲条可见时根节点要带 app--bar（CSS 高度靠它）',
    file: 'src/components/Editor.tsx',
    search: "  const appClass = outlineBar.visible\n    ? `app app--bar${outlineBar.open ? '' : ' app--bar-collapsed'}`\n    : 'app'",
    replace: "  const appClass = 'app'",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '大纲条收起时根节点要带 app--bar-collapsed',
    file: 'src/components/Editor.tsx',
    search: "    ? `app app--bar${outlineBar.open ? '' : ' app--bar-collapsed'}`",
    replace: '    ? `app app--bar`',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    // 与上一条区分：这条只去掉 visible 判断、保留 collapsed 分支，
    // 这样「草稿态两者都不含」那半段断言才有独立的保护（否则两个变异行为等价）
    name: '不可见时不能带 app--bar（草稿态不留白）',
    file: 'src/components/Editor.tsx',
    search: "  const appClass = outlineBar.visible\n    ? `app app--bar${outlineBar.open ? '' : ' app--bar-collapsed'}`\n    : 'app'",
    replace: "  const appClass = `app app--bar${outlineBar.open ? '' : ' app--bar-collapsed'}`",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '段落带要跟着光标换节',
    file: 'src/components/Editor.tsx',
    search: '    const current = nodeForParagraph(nodes, activeId)',
    replace: '    const current = nodes[0] ?? null',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '段落带只覆盖当前条目的段落',
    file: 'src/components/Editor.tsx',
    search: '    return new Set(current?.paragraphIds ?? [])',
    replace: '    return new Set(nodes.flatMap((n) => n.paragraphIds))',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '上下文段落同样要带段落带（两维度不互斥）',
    file: 'src/components/ParagraphBlock.tsx',
    search: "  if (inSection) paraClasses.push('para--section')",
    replace: "  if (inSection && !inContext) paraClasses.push('para--section')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '草稿态不铺段落带',
    file: 'src/components/Editor.tsx',
    search: "    if (!nodes.length || !outline.adopted) return new Set<string>()",
    replace: '    if (!nodes.length) return new Set<string>()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '段落带要落到 DOM 类上',
    file: 'src/components/ParagraphBlock.tsx',
    search: "  if (inSection) paraClasses.push('para--section')",
    replace: "  if (false) paraClasses.push('para--section')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/OutlineMarks.test.tsx'] },
  },
  {
    name: '上下文超长要判成 context（不能被「模型名」启发式抢走）',
    file: 'src/lib/ai.ts',
    search: 'function isContextOverflowError(bodyText: string): boolean {\n  const t = (bodyText || \'\').toLowerCase()',
    replace: 'function isContextOverflowError(bodyText: string): boolean {\n  return false\n  const t = (bodyText || \'\').toLowerCase()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取按 contextWindow 折算预算（小窗口不硬塞 24k 字）',
    file: 'src/lib/outline-extract.ts',
    search: '  return Math.max(0, total - output - (reserveTokens ?? OUTLINE_RESERVE_TOKENS))',
    replace: '  return OUTLINE_INPUT_MAX_TOKENS_FALLBACK',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'token 闸门要真的生效（字符闸门过得了也会被 token 拦住）',
    file: 'src/lib/outline-extract.ts',
    search: '    if (totalChars + cost > OUTLINE_INPUT_MAX_CHARS || totalTokens + tokens > budgetTokens) {',
    replace: '    if (totalChars + cost > OUTLINE_INPUT_MAX_CHARS) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '输出被截断要单独报原因，不能报「解析失败」',
    file: 'src/lib/chat-once.ts',
    search: "          error: { kind: 'context', message: opts.truncationHint, detail: `finish_reason=${finishReason}` },",
    replace: "          error: { kind: 'parse', message: opts.truncationHint, detail: `finish_reason=${finishReason}` },",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取请求要带 max_tokens',
    file: 'src/lib/outline-extract.ts',
    search: '    maxTokens: effectiveMaxTokens(settings.maxTokens),',
    replace: '    maxTokens: undefined,',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '提取真的把窗口预算传给 fitParagraphs（接线，不只是函数本身）',
    file: 'src/lib/outline-extract.ts',
    search: '    const { used } = fitParagraphs(paragraphs, budget, start)',
    replace: '    const { used } = fitParagraphs(paragraphs, undefined, start)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '检查场景的预算要扣掉大纲占的 token',
    file: 'src/lib/outline-check.ts',
    search: '  const { used, truncated } = fitParagraphs(paragraphs, budgetTokens)',
    replace: '  const { used, truncated } = fitParagraphs(paragraphs)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '「max_tokens exceeds the maximum」不能被判成上下文超长',
    file: 'src/lib/ai.ts',
    search: '    /exceeds? (?:the )?(?:maximum|model)[^.]{0,24}(?:context|length|tokens?)/.test(t) ||',
    replace: '    /exceeds? (?:the )?(?:maximum|model)/.test(t) ||',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'finish_reason=max_tokens 也算输出截断',
    file: 'src/lib/chat-once.ts',
    search: "      if ((finishReason === 'length' || finishReason === 'max_tokens') && opts.truncationHint) {",
    replace: "      if (finishReason === 'length' && opts.truncationHint) {",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '大纲吃光预算时要直接给结论，别发必然 400 的请求',
    file: 'src/lib/outline-check.ts',
    search: '  if (budgetTokens < MIN_CHECK_BODY_TOKENS) {',
    replace: '  if (false) {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: '检查别拿提取的提示词长度做预留',
    file: 'src/lib/outline-check.ts',
    // 不能替换成引用本文件没导入的标识符：那会 ReferenceError、模块加载失败，
    // 于是「无论契约测试有没有效都算捕获」—— 假阳性（第一版就是这么写的，被 ocr 抓到）
    search: 'export const CHECK_RESERVE_TOKENS = buildOutlineCheckMessages([], []).reduce(',
    replace: 'export const CHECK_RESERVE_TOKENS = 4000 + 0 * buildOutlineCheckMessages([], []).reduce(',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'diff 超长段落降级到句级对比，不直接退化成整段替换',
    file: 'src/lib/diff.ts',
    search: '  const coarse = diffTokenLists(tokenizeSentences(original), tokenizeSentences(revised))',
    replace: '  const coarse = null',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'Markdown 导出带一级标题，不退化成纯文本',
    file: 'src/lib/export.ts',
    search: '  return body ? `# ${title}\\n\\n${body}` : `# ${title}`',
    replace: '  return body',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'ResultCard 切到插入新段后不再显示对比修订',
    file: 'src/components/ResultCard.tsx',
    search: "  const canDiff = Boolean(run && run.status === 'done' && run.mode === 'replace' && run.fim !== true)",
    replace: "  const canDiff = Boolean(run && run.status === 'done' && run.fim !== true)",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ResultCard.test.tsx'] },
  },
  {
    name: 'ContextSheet 发送前预览收起态不渲染预览正文',
    file: 'src/components/ContextSheet.tsx',
    search: '{previewOpen && builtPreview && (',
    replace: '{builtPreview && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: 'DocList 标题筛选大小写不敏感',
    file: 'src/components/DocList.tsx',
    search: '    return docMetas.filter((m) => m.title.toLowerCase().includes(normalizedQuery))',
    replace: '    return docMetas.filter((m) => m.title.includes(query.trim()))',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/DocList.test.tsx'] },
  },
  {
    name: 'styles.css: 暗色实心按钮前景用 --on-accent，不写死 #fff',
    file: 'src/styles.css',
    search: `.btn--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);`,
    replace: `.btn--primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;`,
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: 标签栏激活态不被普通 hover 覆盖',
    file: 'src/styles.css',
    search: '  .tab:not(.tab--active):hover {',
    replace: '  .tab:hover {',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: doc-title-input 不屏蔽 focus-visible 焦点环',
    file: 'src/styles.css',
    search: `  letter-spacing: -0.02em;
  padding: 18px 6px 6px;
}`,
    replace: `  letter-spacing: -0.02em;
  padding: 18px 6px 6px;
  outline: none;
}`,
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: 删除文档按钮保留 44px 触控热区',
    file: 'src/styles.css',
    search: `.doc-row-delete {
  flex: none;
  min-height: 44px;`,
    replace: `.doc-row-delete {
  flex: none;
  min-height: 36px;`,
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: --tab-h 标签高度令牌值保持 36px',
    file: 'src/styles.css',
    search: '  --tab-h: 36px;',
    replace: '  --tab-h: 28px;',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: --tap 令牌值保持 44px，触控热区不缩小',
    file: 'src/styles.css',
    search: '  --tap: 44px;',
    replace: '  --tap: 36px;',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: :root 声明 color-scheme 避免暗色模式亮白滚动条',
    file: 'src/styles.css',
    search: '  color-scheme: light dark;',
    replace: '  /* 变异：未声明 color-scheme */',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: doc-title-input 保留 text-overflow: ellipsis',
    file: 'src/styles.css',
    search: '  line-height: 1.25;\n  text-overflow: ellipsis;',
    replace: '  line-height: 1.25;',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: --opacity-disabled 保持 ≥0.45 可读透明度',
    file: 'src/styles.css',
    search: '  --opacity-disabled: 0.5;',
    replace: '  --opacity-disabled: 0.25;',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: 滚动容器保留 scrollbar-width: thin 与 --scrollbar-thumb',
    file: 'src/styles.css',
    search: '  scrollbar-width: thin;\n  scrollbar-color: var(--scrollbar-thumb) transparent;',
    replace: '  /* 变异：去掉细滚动条声明 */',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: 亮色滚动条滑块保持足够对比度（≤64%），不退回 84%',
    file: 'src/styles.css',
    search: '  --scrollbar-thumb: oklch(62% 0.014 250);',
    replace: '  --scrollbar-thumb: oklch(84% 0.014 250);',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'styles.css: 暗色滚动条滑块保持足够对比度（≥54%），不退回 53%',
    file: 'src/styles.css',
    search: '    --scrollbar-thumb: oklch(54% 0.016 255);',
    replace: '    --scrollbar-thumb: oklch(53% 0.016 255);',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  ...[
    ['icon-btn', 'opacity: var(--opacity-disabled);', 'opacity: 0.35;', ''],
    ['dock-btn', 'opacity: var(--opacity-disabled);', 'opacity: 0.4;', ''],
    ['btn', 'opacity: var(--opacity-disabled);', 'opacity: 0.42;', ''],
    ['chip', 'opacity: var(--opacity-disabled);', 'opacity: 0.45;', ''],
    [
      'card-tool',
      'opacity: clamp(0.45, calc(0.9 * var(--opacity-disabled)), 1);',
      'opacity: 0.2;',
      '  /* 基础态是 opacity: 0.6，用 0.9 倍乘算落到 0.45，clamp 守住暗色可读下限 */\n',
    ],
    ['dock-link', 'opacity: var(--opacity-disabled);', 'opacity: 0.35;', ''],
  ].map(([sel, cur, old, note]) => ({
    name: `styles.css: .${sel}:disabled 复用 --opacity-disabled 令牌`,
    file: 'src/styles.css',
    search: `.${sel}:disabled {\n${note}  ${cur}`,
    replace: `.${sel}:disabled {\n  ${old}`,
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  })),
  {
    name: 'export: exportFileName 按码点截断，不劈开非 BMP 字符',
    file: 'src/lib/export.ts',
    search: "  const cleaned = Array.from(sanitized).slice(0, 80).join('').replace(/\\.+$/g, '').trim()",
    replace: "  const cleaned = sanitized.slice(0, 80).replace(/\\.+$/g, '').trim()",
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'export: downloadDocFile 异常时仍清理临时 <a> 节点',
    file: 'src/lib/export.ts',
    search: '  } finally {\n    if (a && a.parentNode) a.parentNode.removeChild(a)',
    replace: '  } finally {\n    // 变异：未在 finally 清理 a',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorExport.test.tsx'] },
  },
  {
    name: 'ContextSheet: 关闭面板后重置提示词预览折叠态',
    file: 'src/components/ContextSheet.tsx',
    search: "  useEffect(() => {\n    if (sheet !== 'context') setPreviewOpen(false)\n  }, [sheet])",
    replace: '  useEffect(() => {}, [sheet])',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ContextSheet.test.tsx'] },
  },
  {
    name: 'backup: buildLibraryBackup 默认导出剥离 apiKey',
    file: 'src/lib/backup.ts',
    search: "    apiKey: keepKey ? cleanSettings.apiKey : '',",
    replace: '    apiKey: cleanSettings.apiKey,',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'backup: parseLibraryBackup 校验 app 标识',
    file: 'src/lib/backup.ts',
    search: "  if (parsed.app !== BACKUP_APP) {\n    return { ok: false, error: '不是润笔导出的整库备份文件' }\n  }",
    replace: '  // 变异：跳过 app 标识校验',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'backup: resolveBackupImportEntries 合并模式对同 ID 分配新 ID',
    file: 'src/lib/backup.ts',
    search: "  const usedIds = mode === 'merge' ? new Set<ID>(existingIds) : new Set<ID>()",
    replace: '  const usedIds = new Set<ID>()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'backup: mergeImportedSettings 恢复脱敏设置时保留本机 apiKey',
    file: 'src/lib/backup.ts',
    search: '  if (!next.apiKey.trim() && current.apiKey.trim()) {\n    return { ...next, apiKey: current.apiKey }\n  }',
    replace: '  // 变异：直接用导入设置覆盖本机 Key',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'backup: exportLibraryBackup 导出前先 flushSave 防抖编辑',
    file: 'src/store.ts',
    search: '      // 先把防抖计时器里的最新编辑落盘，再进写队列读整库，保证导出快照最新且一致\n      await flushSave()',
    replace: '      // 变异：导出前不 flushSave',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/BackupSheet.test.tsx'] },
  },
  {
    name: 'backup: importLibraryBackup 清除同 ID 删除墓碑',
    file: 'src/store.ts',
    search:
      '    // 同会话里曾删除过的文档 id 若被备份导回，必须摘掉墓碑，否则后续编辑会被 persistDoc 跳过\n    for (const entry of result.entries) {\n      deletedDocs.delete(entry.doc.id)\n    }',
    replace: '    // 变异：恢复同 ID 文档时不清除 deletedDocs 墓碑',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/BackupSheet.test.tsx'] },
  },
  {
    name: 'backup: importLibraryEntries 覆盖整库时清理被移除的旧文档',
    file: 'src/lib/storage.ts',
    search:
      "  if (opts.mode === 'replace') {\n    await saveOpenTabs({ tabIds: [], activeId: null, listOpen: true })\n    const obsoleteIds = oldMetas.map((m) => m.id).filter((id) => !newIds.has(id))",
    replace:
      "  if (opts.mode === 'replace') {\n    await saveOpenTabs({ tabIds: [], activeId: null, listOpen: true })\n    const obsoleteIds: string[] = []",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/BackupSheet.test.tsx'] },
  },
  {
    name: 'backup: BackupSheet 关闭后重置敏感勾选与预览态',
    file: 'src/components/BackupSheet.tsx',
    search: "  useEffect(() => {\n    if (sheet !== 'backup') {\n      setIncludeApiKey(false)\n      setPending(null)",
    replace: "  useEffect(() => {\n    if (false && sheet !== 'backup') {\n      setIncludeApiKey(false)\n      setPending(null)",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/BackupSheet.test.tsx'] },
  },
  {
    name: 'find: escapeRegExp 转义正则元字符',
    file: 'src/lib/find.ts',
    search: "  return str.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')",
    replace: '  return str',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'find: replaceAllInParagraphs 使用回调防止 $& 模板展开',
    file: 'src/lib/find.ts',
    search:
      '    const updated = para.text.replace(re, (matched) => {\n      if (matched === cleanReplacement) return matched\n      paraChanged = true\n      count += 1\n      return cleanReplacement\n    })',
    replace:
      '    const updated = para.text.replace(re, cleanReplacement)\n    paraChanged = updated !== para.text\n    if (paraChanged) count += 1',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'find: nextMatchIndexAfterReplace 跳过刚替换后的片段防死循环',
    file: 'src/lib/find.ts',
    search:
      '  const next = nextMatches.findIndex(\n    (m) =>\n      m.paragraphIndex > paragraphIndex ||\n      (m.paragraphIndex === paragraphIndex && m.start >= offsetAfterReplace),\n  )\n  return next >= 0 ? next : 0',
    replace: '  return 0',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'find: store.replaceMatch 只读守卫生效',
    file: 'src/store.ts',
    search: '  replaceMatch: (match, replacement) => {\n    const { doc, readOnly } = get()\n    if (!doc || readOnly) return false',
    replace: '  replaceMatch: (match, replacement) => {\n    const { doc } = get()\n    if (!doc) return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorFind.test.tsx'] },
  },
  {
    name: 'find: store.replaceAllMatches 写入撤销历史',
    file: 'src/store.ts',
    search: "    if (res.count === 0) return 0\n    captureHistory('structural', 'find-replace-all')",
    replace: '    if (res.count === 0) return 0',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorFind.test.tsx'] },
  },
  {
    name: 'find: Editor Ctrl+F 打开查找条',
    file: 'src/components/Editor.tsx',
    search:
      "      if (key === 'f') {\n        e.preventDefault()\n        commitActiveParagraph()\n        setFindOpen(true)\n        setFindFocusSignal((n) => n + 1)\n        return\n      }",
    replace: "      if (key === 'f') return",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/EditorFind.test.tsx'] },
  },
  {
    name: 'paragraphs: moveParagraph 越界时原样返回原数组引用',
    file: 'src/lib/paragraphs.ts',
    search: '  if (idx < 0 || target < 0 || target >= paragraphs.length) return paragraphs',
    replace: '  if (idx < 0 || target < 0 || target >= paragraphs.length) return paragraphs.slice()',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'paragraphs: isCaretAtBoundary 非折叠选区不跨段',
    file: 'src/lib/paragraphs.ts',
    search: '  if (start !== end) return false',
    replace: '  // 变异：非折叠选区也允许跨段',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'paragraphs: store.moveParagraphBy 移动后重建自动上下文',
    file: 'src/store.ts',
    search: '    const newIdx = paragraphs.findIndex((p) => p.id === pid)\n    if (newIdx >= 0) get().rebuildAutoContext(newIdx)',
    replace: '    // 变异：移动后不重建自动上下文',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'paragraphs: store.moveParagraphBy 只读守卫生效',
    file: 'src/store.ts',
    search: '  moveParagraphBy: (pid, delta) => {\n    const { doc, readOnly } = get()\n    if (!doc || readOnly) return false',
    replace: '  moveParagraphBy: (pid, delta) => {\n    const { doc } = get()\n    if (!doc) return false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'paragraphs: store.insertParagraphBelow 写入撤销历史',
    file: 'src/store.ts',
    search: "    if (!res) return null\n    captureHistory('structural', 'insert-paragraph')",
    replace: '    if (!res) return null',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'paragraphs: Alt+ArrowUp/Down 移动段落生效',
    file: 'src/components/ParagraphBlock.tsx',
    search:
      "    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {\n      e.preventDefault()\n      syncFrom(el)\n      const caret = el.selectionStart ?? el.value.length\n      const delta = e.key === 'ArrowUp' ? -1 : 1\n      scheduleFocus(para.id, caret)\n      if (!useApp.getState().moveParagraphBy(para.id, delta)) {\n        clearPending(para.id)\n      }\n      return\n    }",
    replace: "    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) return",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'paragraphs: splitByNewline 切段后显式同步 DOM，防止失焦写回残留换行',
    file: 'src/components/ParagraphBlock.tsx',
    search:
      '    if (el.value !== parts[0]) {\n      el.value = parts[0]\n      autosize(el)\n    }',
    replace: '    // 变异：未显式对齐 el.value 与 parts[0]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'paragraphs: 回车切段后吞掉短窗内紧随的孤立换行余震',
    file: 'src/components/ParagraphBlock.tsx',
    search:
      '    if (\n      recentEnterSplit &&\n      recentEnterSplit.id === para.id &&\n      Date.now() - recentEnterSplit.at <= ENTER_ECHO_WINDOW_MS &&\n      el.value === `\\n${para.text}`\n    ) {',
    replace: '    if (false && recentEnterSplit) {',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/ParagraphEditing.test.tsx'] },
  },
  {
    name: 'perf: ParagraphBlock 使用 React.memo 包裹避免兄弟段落冗余重渲染',
    file: 'src/components/ParagraphBlock.tsx',
    search: 'export const ParagraphBlock = memo(function ParagraphBlock({',
    replace: 'const identityMemo = <T,>(c: T): T => c\nexport const ParagraphBlock = identityMemo(function ParagraphBlock({',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: handleViewportResize 忽略软键盘导致的纯高度变化',
    file: 'src/components/ParagraphBlock.tsx',
    search: '  if (width === lastViewportWidth) return',
    replace: '  // 变异：未过滤宽度未变的 resize（软键盘触发整篇重排）',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: 最后一段卸载时移除共享 resize 监听',
    file: 'src/components/ParagraphBlock.tsx',
    search: "      window.removeEventListener('resize', handleViewportResize)",
    replace: '      // 变异：卸载未移除全局 resize 监听',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: shouldDebounceFind 对大文档启用防抖判定',
    file: 'src/lib/find.ts',
    search: '  return paragraphCount >= FIND_DEBOUNCE_PARAS || totalChars >= FIND_DEBOUNCE_CHARS',
    replace: '  return false',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'perf: Editor 大文档查找应用 FIND_DEBOUNCE_MS 防抖定时器',
    file: 'src/components/Editor.tsx',
    search:
      '    const timer = window.setTimeout(() => {\n      setDebouncedFind({ query: findQuery, paragraphs: watchedParagraphs })\n    }, FIND_DEBOUNCE_MS)',
    replace:
      '    setDebouncedFind({ query: findQuery, paragraphs: watchedParagraphs })\n    const timer = window.setTimeout(() => {}, FIND_DEBOUNCE_MS)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: Editor 查找栏关闭时键入正文不触发 debouncedFind 二次重渲染',
    file: 'src/components/Editor.tsx',
    search:
      "  const watchedParagraphs = shouldTrackDebouncedFind ? currentParagraphs : EMPTY_PARAGRAPHS\n\n  useEffect(() => {\n    if (!shouldTrackDebouncedFind) {\n      setDebouncedFind((prev) =>\n        prev.query === '' && prev.paragraphs === EMPTY_PARAGRAPHS\n          ? prev\n          : { query: '', paragraphs: EMPTY_PARAGRAPHS },\n      )\n      return\n    }",
    replace:
      '  const watchedParagraphs = currentParagraphs\n\n  useEffect(() => {\n    if (!shouldTrackDebouncedFind) {\n      setDebouncedFind({ query: findQuery, paragraphs: currentParagraphs })\n      return\n    }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: ParagraphBlock 挂载与批量替换经 scheduleBatchAutosize 合并回流',
    file: 'src/components/ParagraphBlock.tsx',
    search: '    scheduleBatchAutosize(el)',
    replace: '    autosize(el)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: OutlineBar 仅订阅文档存在性，正文输入不触发重渲染',
    file: 'src/components/OutlineBar.tsx',
    search: '  const doc = useApp((s) => s.doc !== null)',
    replace: '  const doc = useApp((s) => s.doc)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/LongTextPerf.test.tsx'] },
  },
  {
    name: 'perf: outline.canReuseOutlineMarks 在非空边界跨越时不误复用旧缓存',
    file: 'src/lib/outline.ts',
    search: '    if (aEmpty !== bEmpty) return false',
    replace: '    if (aEmpty !== bEmpty) return true',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 备份解析保留旧稿',
    file: 'src/lib/backup.ts',
    search: '      entry.versions = normalizeDocVersions(item.versions)',
    replace: '      entry.versions = []',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 兼容没有历史版本字段的旧备份',
    file: 'src/lib/backup.ts',
    search: '      entry.versions = normalizeDocVersions(item.versions)',
    replace: '      entry.versions = normalizeDocVersions(item.versions ?? null)',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 导入前拒绝超限历史',
    file: 'src/lib/backup.ts',
    search: '  const limitError = versionLimitError(entries)',
    replace: '  const limitError = null',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 不导出超出恢复上限的历史',
    file: 'src/lib/backup.ts',
    search: '  const limitError = versionLimitError(opts.docs)',
    replace: '  const limitError = null',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 导出时指出历史损坏的文档',
    file: 'src/store.ts',
    search: 'error instanceof VersionBackupError ? error.message',
    replace: 'false ? error.message',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 损坏版本必须触发明确的格式错误',
    file: 'src/lib/versions.ts',
    search: "throw new Error('版本格式错误')",
    replace: "throw new TypeError('无关的类型错误')",
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 拒绝冲突的版本或段落标识',
    file: 'src/lib/versions.ts',
    search: ' || seen.has(value)',
    replace: '',
    test: { cmd: 'node', args: ['scripts/test-lib.mjs'] },
  },
  {
    name: 'versions: 新增版本保留旧版本',
    file: 'src/lib/storage.ts',
    search: '    return [snapshot, ...versions]',
    replace: '    return [snapshot]',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 删除文档清除旧稿',
    file: 'src/lib/storage.ts',
    search: '  await delMany([docKey(id), ctxKey(id), outlineKey(id), versionsKey(id)])',
    replace: '  await delMany([docKey(id), ctxKey(id), outlineKey(id)])',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 非数组索引可重新保存',
    file: 'src/lib/storage.ts',
    search: '  return Array.isArray(list) ? list : []',
    replace: '  return list ?? []',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 读取索引异常时禁止覆盖',
    file: 'src/lib/storage.ts',
    search: '  const metas = await readDocIndex()\n  const next = metas.filter((m) => m.id !== doc.id)',
    replace: '  const metas = await loadDocMetas()\n  const next = metas.filter((m) => m.id !== doc.id)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 删除前读取索引失败时保留原文与历史',
    file: 'src/lib/storage.ts',
    search: '  const metas = await readDocIndex()\n  const next = metas.filter((m) => m.id !== id)',
    replace: '  const metas = await loadDocMetas()\n  const next = metas.filter((m) => m.id !== id)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 读不到现有索引时拒绝导入',
    file: 'src/lib/storage.ts',
    search: '  const oldMetas = await readDocIndex()',
    replace: '  const oldMetas = await loadDocMetas()',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 读取索引失败时不能假定合并没有同名 ID',
    file: 'src/store.ts',
    search: 'new Set((await readDocIndex()).map((m) => m.id))',
    replace: 'new Set((await loadDocMetas()).map((m) => m.id))',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 备份保留规范化后的上下文',
    file: 'src/lib/storage.ts',
    search: '      return { doc, context, outline, versions }',
    replace: '      return { doc, context: normalizeStoredContext(undefined), outline, versions }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 备份保留规范化后的大纲',
    file: 'src/lib/storage.ts',
    search: '      return { doc, context, outline, versions }',
    replace: '      return { doc, context, outline: normalizeStoredOutline(undefined), versions }',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 上下文读取异常时中止整库导出',
    file: 'src/lib/storage.ts',
    search: 'throw new VersionBackupError(`无法读取《${doc.title}》的上下文和笔记`)',
    replace: 'return normalizeStoredContext(undefined)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 大纲读取异常时中止整库导出',
    file: 'src/lib/storage.ts',
    search: 'throw new VersionBackupError(`无法读取《${doc.title}》的大纲`)',
    replace: 'return normalizeStoredOutline(undefined)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 正文读取异常时不可静默导出残缺的备份',
    file: 'src/lib/storage.ts',
    search: 'throw new VersionBackupError(`无法读取《${m.title}》的正文`)',
    replace: 'return undefined',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 索引写入中断时正文一起回滚',
    file: 'src/lib/storage.ts',
    search: '  await setMany([\n    [docKey(doc.id), doc],\n    [K_INDEX, sortMetas(next)],\n  ])',
    replace: '  await set(docKey(doc.id), doc)\n  await set(K_INDEX, sortMetas(next))',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versionStorage.test.ts'] },
  },
  {
    name: 'versions: 恢复前保存当前稿',
    file: 'src/store.ts',
    search: '        await addDocVersion(docId, backup)',
    replace: '        void backup',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 恢复操作不能覆盖等待期间的新编辑',
    file: 'src/store.ts',
    search: 'canChangeVersions(docId) && get().doc === doc && !get().run',
    replace: 'canChangeVersions(docId) && !get().run',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 有 AI 结果时阻止恢复',
    file: 'src/store.ts',
    search: 'canChangeVersions(docId) && get().doc === doc && !get().run',
    replace: 'canChangeVersions(docId) && get().doc === doc',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 最终写入时切入只读，回退磁盘上的改动',
    file: 'src/store.ts',
    search: '            await saveDoc(doc)\n          } catch {',
    replace: '            void doc\n          } catch {',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 取消或失败的恢复清除本次自动稿',
    file: 'src/store.ts',
    search: '          await deleteDocVersion(docId, backup.id)',
    replace: '          void backup',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 原稿写回失败时保留自动稿',
    file: 'src/store.ts',
    search: '            get().toast(\'恢复中断，原稿未能写回',
    replace: '            await discardBackup()\n            get().toast(\'恢复中断，原稿未能写回',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/versions.test.ts'] },
  },
  {
    name: 'versions: 展示恢复到所选版本的修改方向',
    file: 'src/components/VersionDiff.tsx',
    search: 'diffText(before, after).map',
    replace: 'diffText(after, before).map',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionDiff.test.tsx'] },
  },
  {
    name: 'versions: 极长段落改用整段对比',
    file: 'src/components/VersionDiff.tsx',
    search: 'const coarse = before.length + after.length > 32_000 && before !== after',
    replace: 'const coarse = false',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionDiff.test.tsx'] },
  },
  {
    name: 'versions: 文字修改伴随前段删除时不误报移动',
    file: 'src/components/VersionDiff.tsx',
    search: 'const label = moved ?',
    replace: 'const label = from !== index ?',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionDiff.test.tsx'] },
  },
  {
    name: 'versions: 滑出完成前保留最后一次渲染的文档',
    file: 'src/components/VersionsSheet.tsx',
    search: 'if (active) setLastDoc(active)',
    replace: 'if (active) setLastDoc(null)',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionsSheet.test.tsx'] },
  },
  {
    name: 'versions: 过渡期间不提前清除内容',
    file: 'src/components/VersionsSheet.tsx',
    search: 'const SHEET_EXIT_MS = 300',
    replace: 'const SHEET_EXIT_MS = 100',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionsSheet.test.tsx'] },
  },
  {
    name: 'versions: 关闭时保留面板以完成过渡',
    file: 'src/components/VersionsSheet.tsx',
    search: '  const footer = selected && (',
    replace: '  if (!open) return null\n  const footer = selected && (',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionsSheet.test.tsx'] },
  },
  {
    name: 'versions: 取消确认不会删除历史版本',
    file: 'src/components/VersionsSheet.tsx',
    search: 'if (!window.confirm(`删除版本',
    replace: 'if (false && !window.confirm(`删除版本',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionsSheet.test.tsx'] },
  },
  {
    name: 'versions: 只读模式隐藏恢复和删除入口',
    file: 'src/components/VersionsSheet.tsx',
    search: '      {!readOnly && (\n        <>',
    replace: '      {true && (\n        <>',
    test: { cmd: 'vitest', args: ['run', 'src/__tests__/VersionsSheet.test.tsx'] },
  },
]

/** 备份：路径 -> 原始内容，异常退出时用它恢复 */
const backups = new Map()

function restoreAll() {
  for (const [path, content] of backups) {
    try {
      writeFileSync(path, content)
    } catch (err) {
      console.error(`恢复 ${path} 失败：${err}`)
    }
  }
  backups.clear()
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.error('\n被中断，正在恢复被变异的文件…')
    restoreAll()
    process.exit(130)
  })
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: APP_DIR,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
  })
  return { code: res.status, output: `${res.stdout ?? ''}${res.stderr ?? ''}` }
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index >= 0) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

/** 从测试输出里挑一行失败摘要，方便判断「红」的理由对不对 */
function firstFailureLine(output) {
  const lines = output.split('\n').map((l) => l.trim())
  const hit = lines.find((l) => /^(×|✗|FAIL|AssertionError|❌)/.test(l))
  return hit ? hit.slice(0, 120) : ''
}

function main() {
  console.log('变异测试：把每个修复临时改回 bug，确认对应测试会变红\n')

  const failures = []
  let captured = 0

  for (const mutation of MUTATIONS) {
    const absPath = resolve(APP_DIR, mutation.file)
    let original
    try {
      original = readFileSync(absPath, 'utf8')
    } catch {
      failures.push({ ...mutation, reason: `读不到文件 ${mutation.file}` })
      continue
    }

    const hits = countOccurrences(original, mutation.search)
    if (hits !== 1) {
      failures.push({ ...mutation, reason: `变异点失效：期望匹配 1 次，实际 ${hits} 次（代码改过，请更新脚本）` })
      continue
    }

    backups.set(absPath, original)
    writeFileSync(absPath, original.replace(mutation.search, mutation.replace))

    let result
    try {
      result = run(mutation.test.cmd, mutation.test.args)
    } finally {
      restoreAll()
    }

    if (result.code === 0) {
      // 最危险的情况：bug 被复现了，测试却还是绿的
      failures.push({ ...mutation, reason: '复现 bug 后测试仍然通过 —— 这条测试没有保护作用' })
      console.log(`  ✗ ${mutation.name}`)
    } else {
      captured += 1
      const hint = firstFailureLine(result.output)
      console.log(`  ✓ ${mutation.name}${hint ? `  ← ${hint}` : ''}`)
    }
  }

  console.log('')
  if (failures.length > 0) {
    console.log(`❌ ${captured}/${MUTATIONS.length} 个变异被捕获，失败 ${failures.length} 项：`)
    for (const f of failures) console.log(`   - ${f.name}（${f.file}）：${f.reason}`)
    process.exit(1)
  }

  console.log(`✅ ${captured}/${MUTATIONS.length} 个变异全部被测试捕获`)

  // 收尾：确认文件都恢复了，全量测试仍然是绿的
  console.log('\n恢复后跑一次全量测试…')
  const full = run('npm', ['test', '--silent'])
  if (full.code !== 0) {
    console.log('❌ 恢复后全量测试失败，工作区可能没回到干净状态：')
    console.log(full.output.split('\n').slice(-30).join('\n'))
    process.exit(1)
  }
  console.log('✅ 全量测试通过，文件已全部恢复')
}

main()
