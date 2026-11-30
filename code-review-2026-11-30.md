# 代码审查报告（OpenCodeReview 全量扫描）

- 工具：`ocr` (open-code-review v1.14.4)，`scan` 全文件模式
- 模型：`deepseek-v4.1-flash`（provider OCGO）
- 日期：2026-11-30
- 范围：`app/src/lib/ai.ts`、`app/src/lib/context.ts`、`app/src/store.ts`（核心逻辑三层）
- 结果：19 条 —— **高 1 / 中 9 / 低 9**，已逐条对照源码确认，无假阳性

> 说明：全仓 32 文件的扫描会触发 `code_search` 工具把 `package-lock.json` 整片读入（单条工具结果达 528MB），
> 导致上下文超限且会话日志膨胀到 948MB，运行被中断。因此收窄到核心三文件并限制 `--max-tools 6`，
> 3 个文件 1m49s 完成（约 24.8 万 token）。其余文件的审查需分批进行。

---

## 高

### 1. `store.ts:104-106` — `scheduleSave` 使用模块级单一计时器，存在数据丢失风险

`scheduleSave` 只有一个全局 `saveTimer`。三类问题：

1. **跨文档丢失写入**：编辑文档 A 后 500ms 内切到文档 B 并继续编辑，`scheduleSave(B)` 会 `clearTimeout` 掉 A 的待保存任务，A 最后一次改动永远不落盘。切换/关闭文档前也没有 flush。
2. **删除后"复活"**：`deleteDoc` 完成后，若仍有针对该文档的待保存定时器触发，`saveDoc` 会把它重新写回 IndexedDB 并加回索引。
3. **未捕获 rejection**：`setTimeout` 里的 async 回调没有 `try/catch`，IndexedDB 写入失败（配额超限、隐私模式）会变成 unhandled rejection，用户无任何提示。

建议：按 `docId` 分别维护定时器（`Map<ID, Timeout>`），切换/删除前 flush，回调补 `try/catch` + toast。

---

## 中

### 2. `ai.ts:261-267` — SSE 流内错误载荷被静默丢弃
部分厂商先返回 200，再在 SSE 里下发 `data: {"error":{"message":...}}`（限流、Key 失效、模型下线）。
`handleLine` 只读 `choices`，`error` 字段既不记录也不上报，最终被判定为"模型没有返回内容"，用户看不到真实原因。
建议解析 `json.error` 并在无正文时用它构造错误提示。

### 3. `ai.ts:447-451` — `testConnection` 无超时，可能永久挂起
`fetch` 没有超时也没有外部 `AbortSignal`。厂商/中转不响应时，设置页"测试连接"的加载态会无限挂起，只能刷新页面。
同处的 `if (isAbortError(e))` 分支永远不会命中（没有 signal 可触发 abort），是无效分支。
建议 `AbortSignal.timeout(TEST_TIMEOUT_MS)` 并把超时映射成 `kind: 'network'`。

### 4. `store.ts:182-184` — `closeDoc` 等未中止进行中的 SSE 请求
`closeDoc`/`openDoc`/`createDoc`/`importText` 只把 `run` 置空，不 abort 请求。用户在正在生成的文档上切走或关闭后，
`streamChat` 仍继续读流、持续消耗 token，只是 `onDelta` 因 `cur` 为 null 被丢弃。

### 5. `store.ts:194-195` — IndexedDB 操作无 `try/catch`
`deleteDoc` 的 `await deleteDocData(id)`，以及 `createDoc`/`importText`/`openDoc` 中的 `saveDoc`/`loadDoc` 都没有错误处理。
配额耗尽或隐私模式下会抛出未捕获的 Promise rejection，界面无提示也不回滚。

### 6. `store.ts:501-503` — `append` 模式未重建自动上下文
插入新段落后没有重建自动上下文，也没更新 `activeParagraphId`。`contextCards` 里"前文/后文 · 第 N 段"的 label
与实际段落错位，下一次请求拿到的自动上下文仍是旧索引算出的内容。建议插入后调 `rebuildAutoContext(idx)`。

### 7. `context.ts:256` — `usable` 可能大于真实窗口
当 `maxTokens` 接近或大于 `contextWindow` 时，`total - reserve` 很小甚至为负，`Math.max(MIN_USABLE_TOKENS, ...)`
把预算抬到 256。若 `total < 256`（用户把 contextWindow 配得极小），`usable > total`，裁剪阈值失真，请求仍可能超窗被拒。
建议再用 `total` 兜底：`Math.min(total, Math.max(MIN_USABLE_TOKENS, total - reserve))`。

### 8. `context.ts:278` — 注释与实现不符（自动上下文裁剪顺序）
`buildPrompt` 的注释声明"先裁 source==='auto' 的卡（离目标最远的先裁）"，但实现按 `cards` 插入顺序取 id，
实际是"先加入的自动卡先裁"。建议要么在 `prepare` 记录每张卡与目标段落的距离后排序，要么把注释改回真实行为。

### 9. `ai.ts:202-203` — SSE 解析逻辑与 `contentFromSseText` 重复
两处都是"判断 `data:` 前缀 → 去空白 → 跳过 `[DONE]` → `JSON.parse` → 取 delta/message/reasoning_content"，
已出现细节分叉（前者累计并回调，后者离线统计）。建议抽公共函数 `parseSsePayload()` 复用。

### 10. `ai.ts:271` — 嵌套三元表达式
`typeof delta === 'string' ? delta : typeof message === 'string' ? message : ''`，可读性差，建议改 if/else。

---

## 低

| # | 位置 | 问题 |
|---|---|---|
| 11 | `ai.ts:194-196` | 死代码：`if (json?.error) return null` 与随后 `return null` 完全等价，判断无作用 |
| 12 | `ai.ts:34-38` | URL 用纯字符串相加，未处理带查询串的 baseURL（如 Azure `?api-version=`），会拼出非法地址 |
| 13 | `store.ts:469-473` | `cancelRun` 与 `discardRun` 实现完全一致，`setReadOnly` 里也重复了同一段 abort 逻辑，建议抽 `stopStream()` |
| 14 | `store.ts:331-332` | 无论是否真的新增了卡片都提示"已加入上下文"（重复 id / 找不到段落时仍提示），属于误反馈 |
| 15 | `store.ts:410` | 硬编码 action id `'continue'`，`actions.ts` 已有定义。建议给 action 加 `allowEmptyTarget` 元数据 |
| 16 | `context.ts:112` | `followingIds` 只在 `prepare` 内部使用（局部变量），作为 `Prepared` 字段返回后无人读取，冗余 |
| 17 | `context.ts:332-335` | `estimateBudget.segments` 只累加 instruction+目标+后文，未计 system 提示词、段落标签、消息开销，UI 分段条偏小 |
| 18 | `context.ts:143` | `truncateChars` 先截到 max 字符再追加省略号，结果长 `max+1`，后文最多超 `FOLLOW_MAX_CHARS` 1 个字符 |
| 19 | `context.ts:291-292` | 裁剪循环每移除一张卡就重建整段 user 并重算全量 token，整体 O(n²)；可改为增量扣减 |

---

## 建议修复顺序

1. **#1（高）** —— 数据丢失，优先
2. **#3、#4、#5** —— 挂起 / 白烧 token / 未捕获异常，都是用户可感知的故障
3. **#2、#6** —— 影响错误可诊断性与上下文正确性
4. 其余按顺手程度清理

## 已核实无问题的方面

- SSE 解析对分片、CRLF、无 `[DONE]` 直关流均有处理，54 项单测覆盖
- `ai.ts` 错误分类（401/403/404/429/5xx/400-model/CORS/abort/network）分支完整
- `tsc --noEmit` 0 error；`npm run build` 通过
