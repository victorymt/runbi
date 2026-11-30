# 候选开源项目核验（BYOK / 手机端 / 段落级 AI / 上下文管理）

> 核验时间：2026-11-30。方法：`gh api repos/{owner}/{repo}` 取元数据与文件树，逐文件读源码；markra、AiEditor、novel 复用 Lead 事先下载的本地源码快照做 grep（临时目录，调研结束后已清理；结论以仓库当前状态为准）。**结论均指到文件/行**，不采信 README 宣传语。
> 标尺（用户产品）：纯 Web + 手机可用；打开/导入已有长文；选中段落做润色/续写/改写；**用户自己控制哪些内容作为上下文**；BYOK（baseURL + API Key，OpenAI 兼容）。

## 总表

| # | 项目 | Stars | 最近提交 | License（对闭源商用的限制） | 技术栈 | Web 端 | 手机端 | BYOK | 段落级 润色/续写/改写 | 上下文管理 | 可 fork 改造 | 主要短板 |
|---|------|-------|----------|------------------------------|--------|--------|--------|------|------------------------|------------|--------------|----------|
| 1 | **markrahq/markra** | 986 | 2026-11-29 | **AGPL-3.0**：自用/团队用自由；闭源商用（SaaS）须开源或买商业授权 | TS + React + Tauri(桌面) + Web runtime | ✅ 有在线版 editor.markra.app | ❌ 打开文件依赖 File System Access API，iOS Safari 没有；UI 桌面优先 | ✅ `apiKey/baseUrl/models/apiStyle`，支持 openai-compatible/ollama 等 12 种 | ✅ polish/rewrite/**continue**/summarize/translate + 预览 accept/reject | ⚠️ 自动「附近上下文+全文只读」+ agent 可按锚点/分页读文档；**用户不能勾选段落** | ⚠️ 形态最像，但 AGPL 是硬约束 | 移动端、上下文选择、AGPL |
| 2 | **yuanbw2025/storyforge** | 1,057 | 2026-11-30 | **MIT**（最宽松，可闭源商用） | React + Vite + Capacitor(Android) + IndexedDB | ✅ SPA 可浏览器跑 | ✅ 有 Capacitor Android 壳；移动浏览器未验证 | ✅ `provider/baseUrl/apiKey`，可拉模型列表，内置智谱/魔搭等 | ✅ 选区 polish/expand(续写)/condense/rewrite/check | ✅ context-builder + context-budget + 上下文预览面板 | ✅ 授权最友好 | 体量巨大（repo 934MB）、是「小说创作工作台」不是通用编辑器 |
| 3 | **aieditor-team/AiEditor** | 1,788 | 2026-11-15 | **LGPL-2.1**：可闭源商用，但改库文件要开源、须可重新链接 | TS + Tiptap 3（**SDK/组件，非成品**） | ✅ 纯前端 SDK | ⚠️ README 称「PC/Mobile 全面适配」，实测仅 6 处 `@media`、无触摸逻辑 | ✅ `baseURL/apiKey/model` + `dangerouslyAllowBrowser` | ⚠️ improve/proofread/simplify/**expand**/translate/summarize；**无 continue** | ⚠️ 只有 document/selection/none 范围 + tool-calling，无用户勾选上下文 UI | ⚠️ LGPL 合规要设计 | 无文档管理/导入导出、无续写、移动端未做 |
| 4 | **steven-tey/novel** | 16,470 | 2025-01-18（停更约 22 个月） | **Apache-2.0**：可闭源商用，需保留声明 | Next.js + Tiptap + Tailwind + Vercel AI SDK | ✅ | ⚠️ 响应式可用，但气泡菜单/斜杠命令是桌面交互 | ❌ 只读服务端 `OPENAI_API_KEY` 环境变量（无前端设置） | ✅ improve/fix/shorter/longer + continue | ❌ 仅 continue 用 `getPrevText` 带前文，无上下文管理 | ✅ 代码量小，但已停更 | BYOK、上下文管理、维护停滞 |
| 5 | **langchain-ai/open-canvas** | 5,481 | 2026-02-25（**已 archived**） | **MIT** | Next.js + LangGraph + Supabase | ✅ | ⚠️ 聊天/画布 UI，非文档编辑器 | ❌ 全部服务端 env（`ANTHROPIC_API_KEY` 等） | ✅ 选区 translate/reading level/长度/emoji + 自定义快捷动作 | ⚠️ 自动带全文 artifact + reflections + 最近 5 条消息 | ⚠️ 已归档 | 归档、聊天范式、BYOK |
| 6 | **TypeCellOS/BlockNote** | 10,418 | 2026-11-28 | 核心 **MPL-2.0**（可闭源商用，改库文件须开源）；**xl-ai 为 GPL-3.0 或商业授权** | React + ProseMirror/Tiptap（组件库） | ✅ | ⚠️ 块编辑器触摸可用，但要自己搭移动 UI | ⚠️ 可自写 transport 调用户端点（库本身不带 BYOK 设置） | ✅ 选区 AI 菜单（需自己实现 provider） | ❌ 只传 selectedBlocks + documentState，无用户上下文选择 | ⚠️ xl-ai 收费/传染 | **xl-ai 要钱**（GPL-3.0 或 $195/月） |
| 7 | **ueberdosis/tiptap** | 39,169 | 2026-11-28 | 核心 **MIT**；**AI Toolkit 为付费订阅功能** | ProseMirror 框架（组件库） | ✅ | ⚠️ 框架，无 UI | ⚠️ 自带模型（BYOK 可行），但 AI Toolkit 需订阅校验 | ✅ proofread/tiptapEdit 等工具 | ❌ 只有读选区/文档工具 | ⚠️ 付费墙 | AI Toolkit 必须订阅（Start $49/月起，Team $149/月） |
| 8 | **YILING0013/AI_NovelGenerator** | 6,570 | 2026-11-05 | **AGPL-3.0**：网络服务须开源 | Python FastAPI + Next.js 前端 + PySide6 桌面 + MongoDB | ✅ 本地 Web UI | ❌ 桌面/本地流水线，非移动场景 | ✅ 配置文件按 provider 填 `base_url/api_key/model` | ⚠️ 整章生成/候选审阅为主，非段落级润色 | ✅ 结构化上下文（世界/角色/弧/场景/记忆库） | ⚠️ AGPL + 流水线范式 | 是「整本生成器」，不是编辑器 |
| 9 | **Xiaoyangy/novel-studio** | 170 | 2026-09-23 | **Apache-2.0** | Go CLI + agentcore | ❌ 命令行/流水线 | ❌ | ⚠️ `config.example.jsonc` 配模型 | ❌ 逐章渲染，无编辑器 | ✅ 分层记忆 + 预算（docs/context-management.md） | ❌ 无编辑器 | 明确「不是所见即所得编辑器」 |
| 10 | **ExplosiveCoderflome/AI-Novel-Writing-Assistant** | 3,588 | 2026-11-29 | **AGPL-3.0-only + 商业授权双轨**（COMMERCIAL.md） | React client + Node API + RAG | ✅ | ⚠️ 桌面向工作台，未做移动 | ✅ `currentBaseURL/models/provider`（内置+自定义） | ⚠️ 章节级生产工作流，段落级弱 | ✅ RAG + 世界观 + 结构化台账 | ⚠️ AGPL | 是「整本生产系统」，重 |
| 11 | **AoharuCat/Closure** | 19 | 2026-10-11 | **AGPL-3.0-or-later**（上游 OrisonSpace 部分 Apache-2.0） | Electron 37 + TS | ❌ 桌面应用 | ❌ | ✅ 任意 OpenAI 兼容端点 | ✅ 续写/润色/审阅/可控修改 | ✅ 结构化状态机 + 知识库 + 混合检索 | ⚠️ AGPL | Alpha、桌面、无 Web |
| 12 | **anc95/writely** | 1,292 | 2026-10-20 | **MIT** | Chrome 扩展（React + antd） | ❌ 浏览器插件 | ❌ 移动端无扩展 | ✅ `apiKey/url/model` 存 browser.storage | ✅ 选中文本跑自定义指令（润色/改写可配） | ❌ 只取选区 | ⚠️ 形态不对（寄生在别的编辑器） | 不是编辑器，无文档/上下文 |

---

## 逐项核验要点与证据

### 1. markrahq/markra（**最接近产品形态**）
- **BYOK 完整**：`AiProviderConfig` 含 `apiKey / baseUrl / customHeaders / models / apiStyle / type`，`apiStyle` 支持 `openai-responses / openai-compatible / anthropic / google`，`type` 支持 12 种（含 `openai-compatible`、`ollama`）——`packages/providers/src/types.ts:23-43`、`packages/providers/src/settings.ts:40-59`（`createCustomAiProvider` 默认 `openai-compatible`）。Key 本地保存，设置页明示 "API keys are stored locally in Markra settings"（`packages/shared/src/i18n/locales/zh-CN.ts:467`）。
- **段落级动作齐全且有续写**：`AiEditIntent = "custom" | "polish" | "rewrite" | "continue" | "summarize" | "translate"`（`packages/ai/src/agent/inline.ts:23`），提示词在 `packages/ai/src/agent/inline-prompt.ts:37-41`；UI 在 `packages/app/src/components/AiCommandBar.tsx:78,99-100`。AI 编辑**先出 diff 预览，再 apply/copy**（`packages/app/src/components/MarkdownPaper.tsx` 的 `markra-ai-preview-apply/copy`）。
- **上下文是「自动」不是「用户选」**：内联 AI 的 prompt 拼「目标文本 + Nearby target context + Current document context (read-only)」（`inline-prompt.ts:91-95`）；侧栏 agent 通过 `read_document` 按 `document/range/anchor/section` + `maxChars`(默认 24k) 分页读取（`packages/ai/src/agent/tools/read-document.ts:10-30`），另有 `get_editor_context`（`tools/get-editor-context.ts`）和 workspace 文件读取（`tools/context.ts:6-19`）。**没有「勾选哪些段落作为上下文」的 UI**。
- **手机端硬伤**：Web 版打开文件走 `showOpenFilePicker`（`apps/web/src/runtime/web/file.ts:1033-1045`），iOS Safari 无此 API 时直接 `return null`；目录导入才用 `<input webkitdirectory>` 兜底（`apps/web/src/runtime/web/browser.ts:166-190`）。响应式只有 2 个断点 `@media (max-width: 900px)`（`packages/app/src/styles.css:707,754`），无 `isMobile`/触摸专用逻辑。
- **授权**：AGPL-3.0（`gh api repos/markrahq/markra` → license.spdx_id=AGPL-3.0）。自己改自用/团队内部用没问题；一旦作为网络服务给第三方用且不公开源码，就违反 AGPL §13，需商业授权。
- 证据：<https://github.com/markrahq/markra>（核验时本地源码 v1.7.4）。

### 2. yuanbw2025/storyforge（**功能覆盖最全 + MIT**）
- **段落级动作明确**：`SELECTION_EDIT_ACTIONS = ['polish','expand','condense','rewrite','check']`（`src/lib/ai/adapters/selection-edit-adapter.ts:6`），提示词经可配置 Prompt Engine（同文件 9-31 行）。`expand` 即续写/扩写。
- **BYOK 完整**：`AIConfigPanel.tsx` 里有 `provider / baseUrl / apiKey` 与「拉取模型列表」（`fetchOpenAIModels`），内置智谱 GLM、魔搭等国内外 provider 与 CORS 提示（`src/components/settings/AIConfigPanel.tsx:30-38,57-67,117-124`）；`src/lib/ai/openai-endpoint.ts` 做 baseURL 归一化（补 `/v1`、去重）。
- **上下文管理是真做了**：`src/lib/ai/context-builder.ts`（世界观/角色/创作规则/参考分析）、`context-budget.ts`、`src/components/editor/ChapterContextPreview.tsx:30-31`（展示 contextPacket）、`ChapterMemoryPanel.tsx`。属于「自动装配 + 可视化」，不是用户逐段勾选，但比其它项目更接近。
- **手机端**：`capacitor.config.json` + `android/`（Capacitor Android 壳），数据在 IndexedDB（local-first），浏览器可直接跑 SPA（`package.json` 里 `dev/build` 是 Vite）。⚠️ 但 iOS 无壳、移动浏览器体验未验证。
- **授权**：MIT（`package.json` 里 `"license": "MIT"`），闭源商用最友好。体量：repo 约 934MB，`src/components` 极多，插件化架构，裁剪成本高。
- 证据：<https://github.com/yuanbw2025/storyforge>

### 3. aieditor-team/AiEditor（**最干净的纯 Web SDK**）
- **BYOK 结构**（Lead 关心的重点）：`OpenAiServiceConfig { provider, model?, apiKey?, baseURL?, dangerouslyAllowBrowser?, response?, buildInput? }`，浏览器端需显式 `dangerouslyAllowBrowser`；底层用**官方 OpenAI SDK 的 Responses API**（`this.client.responses.create`），不是 chat/completions——`src/ai/OpenAiService.ts:20-40,88-110`。内置 provider 表 `AI_PROVIDERS`（openai/deepseek/qwen/zhipu/moonshot，带 baseURL+model 默认值），并开放 `registerAiProvider()` 注册任意 OpenAI 兼容端点——`src/ai/Providers.ts:15-21,32-40`。
- **内置动作**（v2.0.1）：`improve / proofread / simplify / expand / translate / summarize` + 自定义指令输入框，结果三选 **Append / Replace / Discard**——`src/features/bubble/AiBubbleMenuItem.ts:13-19,92-94`。**① 续写（continue）确认没有**：最接近的是 `expand`（"Make longer"），要续写只能走自定义指令，无「在光标处接着写」的专用动作。
- **tool-calling 是亮点**：`AiEditorToolName` = `get_editor_context / search_document / replace_selection / insert_content / apply_formatting / apply_text_edits`，修改型 tool 只产提案、需审批、带 `documentVersion` 防过期（`src/ai/types.ts`、`src/ai/tools/`）。这比自己拼 prompt 的「选中→润色」更工程化，但**上下文控制仍只有 `AiContentScope = 'document' | 'selection' | 'none'`**，没有「用户勾选哪些段落」的 UI。
- **② 手机端**：README:105-112 声称「📱 PC 与 Mobile 全面适配」，但代码里 `@media` 只有 6 处（`src/styles/ai-chat.css:129`、`editor.css:300,313`、`menu.css:121,161,351`），grep 不到 `isMobile`/`touchstart`/`matchMedia` 之类的移动端分支，**属于「窄屏不崩」而非移动端适配**（气泡菜单、拖拽、表格把手都是鼠标交互）。
- **③ 确认是 SDK 不是成品**：`package.json` 导出的是编辑器组件（`aieditor` npm 包 + UMD/browser 构建），README 只讲 `new AiEditor({element, content, ...})`；**没有文档列表/项目管理/docx 导入导出**，只有附件上传、Markdown 粘贴（README:167-195）。要当产品用，文档管理、存储、移动 UI 都得自己写。
- 授权：LGPL-2.1。可闭源商用，但**修改过的库文件需以 LGPL 开源**，且用户须能替换/重新链接该库；前端 bundle 场景要在法务上设计好（通常：保持库文件独立、开源你对库的修改）。
- 证据：<https://github.com/aieditor-team/AiEditor>（核验时本地源码 v2.0.1）。

### 4. steven-tey/novel（**宣传最多但已停更、且不是 BYOK**）
- **API Key 只有服务端**：`apps/web/app/api/generate/route.ts:14-18` 直接判 `process.env.OPENAI_API_KEY` 缺失就 400；`.env.example` 只有 `OPENAI_API_KEY` 和可选 `OPENAI_BASE_URL`。**前端没有任何 Key/baseURL 设置项**，SDK 也不是 OpenAI 官方包，是 Vercel AI SDK 在服务端跑。
- **动作**：`improve / fix grammar / shorter / longer` + `continue writing`，其中 continue 用 `getPrevText(editor, pos)` 把光标前文一起发过去——`apps/web/components/tailwind/generative/ai-selector-commands.tsx:5-35`。所以段落级润色/续写是有的，但**没有上下文管理**（不能选章节/段落）。
- **状态**：16,470★ 但最后提交 2025-01-18，已停更约 22 个月；核心价值其实是 `novel` 这个 Tiptap 编辑器包，AI 只是演示路由。
- 手机端：纯 Web + Tailwind，气泡菜单在手机上勉强能用，但没有移动端专门适配。
- 授权：Apache-2.0（可闭源商用，保留 NOTICE）。
- 证据：<https://github.com/steven-tey/novel>。

### 5. langchain-ai/open-canvas（**已归档，聊天范式**）
- **仓库 archived=true**（`gh api` → `"archived":true`），最后提交 2026-02-25，不会再更新。
- **API Key 全部服务端**：`apps/agents/.env.example` 里 `ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_API_KEY / FIREWORKS_API_KEY` 等；`apps/web/.env.example` 只有功能开关与 Supabase 配置。**没有 BYOK**，必须自己部署带密钥的服务端。
- **quick actions**：选区工具条 `translate / reading level / adjust length / add emojis`（`apps/web/src/components/artifacts/actions_toolbar/text/index.tsx:37-62`）+ 自定义 quick action（`custom/NewCustomQuickActionDialog.tsx`），prompt 在 `packages/shared/src/prompts/quick-actions.ts`。
- 上下文：自动带整篇 artifact + reflections + 最近 5 条对话（同上文件），**用户不能选范围**。范式是「聊天 + 画布产物」，不是「打开文档编辑」。
- 授权：MIT。
- 证据：<https://github.com/langchain-ai/open-canvas>

### 6. TypeCellOS/BlockNote / xl-ai（**授权是能否白嫖的关键**）
- **核心 MPL-2.0**：`LICENSE.txt` 明确 "Source code in this repository is covered by MPL-2.0, except for the XL packages"；MPL-2.0 允许闭源商用，但你改过的 BlockNote 源文件要公开。
- **xl-ai 是 GPL-3.0 或商业授权**：`packages/xl-ai/package.json` → `"license": "GPL-3.0 OR PROPRIETARY"`，`packages/xl-ai/LICENSE` 就是 GPL-3.0 全文。**闭源产品要用 xl-ai 必须买商业授权**：官网定价 Business **$195/月（年付 $2,340/年）**，Enterprise 定制（<https://www.blocknotejs.org/pricing>）。GPL-3.0 不是 AGPL，理论上自托管 SaaS 不触发网络条款，但前端 bundle 分发到浏览器＝分发，仍要求提供源码——闭源产品实际上绕不开。
- **BYOK 可行性**：xl-ai 本身不调模型，它把 `AIRequest { editor, selectedBlocks, streamTools, documentState }` 交给调用方提供的 `transport`（`packages/xl-ai/src/api/aiRequest/types.ts`、`AIExtension.ts:394-403`）。所以你**可以自己写 transport 调用户填的 baseURL**——技术上 BYOK 成立，但授权成本在。
- 定位是「块编辑器组件库」，移动端要自己搭 UI；上下文只有 selectedBlocks + documentState，没有用户选择。
- 证据：<https://github.com/TypeCellOS/BlockNote>、<https://www.blocknotejs.org/pricing>

### 7. ueberdosis/tiptap / AI Toolkit（**核心 MIT，AI 收费**）
- 核心编辑器 MIT（`LICENSE.md`）。`packages/ai-toolkit` 存在且 `package.json` 写 `"license": "MIT"`，但描述是 **"the SDK for connecting to the Server AI Toolkit service"**（`packages/ai-toolkit/package.json:4`）——即客户端 SDK 开源，**服务/功能本身要订阅**。
- 官方文档："Add the AI Toolkit to any Tiptap subscription"（<https://tiptap.dev/docs/editor/extensions/functionality/ai-toolkit>）。定价：Start $49/月（含 in-line AI extension）、Team $149/月、Business $999/月；"AI and some Pro extensions need an active subscription for verification but can run without Cloud documents"（<https://tiptap.dev/pricing>）。**不能白嫖**。
- 能力：`proofread`、`tiptapEdit` 等工具 + Shorthand 省 token；官方说可 BYOM（用自己的模型/SDK），但入口仍受订阅校验。
- 证据：<https://github.com/ueberdosis/tiptap>、上述两个官网链接。

### 8. YILING0013/AI_NovelGenerator（**已重写成 v2：FastAPI + Next.js + 桌面壳**）
- **BYOK**：`backend/config/config_default.yaml:23-78` 每个 provider 可填 `base_url / api_key / default_model`，type 支持 openai / deepseek / gemini / claude；依赖 `openai==3.22.1`、`anthropic`、`google-genai`（`requirements.txt`）。
- **Web UI 有**：`frontend/` 是 Next.js；同时有 `desktop_launcher/`（PySide6）把本地服务包成桌面应用；`compose.mongodb.yaml` 说明要 MongoDB。**手机端不现实**（本地跑服务 + 桌面壳）。
- **上下文管理**：结构化程度很高——世界规则/势力/角色/关系/卷-弧-场景-章计划，配 `backend/services/novel/writing_context.py`、`backend/db/repositories/context_memory_repository.py`；但这是「生成流水线自动装配」，**不是用户勾选上下文**，也没有段落级润色/续写（是整章生成→候选审阅→保存）。
- 授权：AGPL-3.0，网络服务必须开源，闭源商用要另谈。
- 证据：<https://github.com/YILING0013/AI_NovelGenerator>

### 9. Xiaoyangy/novel-studio（**上下文管理做得最系统，但没有编辑器**）
- Go CLI 引擎（`cmd/novel-studio`），README 明说 **"它不是'续写上一段'的聊天壳，也不是所见即所得的桌面编辑器"**；流程是「世界推演 → 冻结章位 → 角色 Agent 决策 → 逐章渲染 → 逐章审核」。
- **上下文管理**：`docs/context-management.md` 写明四层记忆（短期消息尾 / ContextSummary 压缩 / 结构化 store / resume pack）+ 预算；`docs/chapter-delivery-budget.md`。但都是 pipeline 内部策略，**用户不能选段落**。
- 无 Web UI、无移动端；Apache-2.0。
- 结论：适合当「上下文工程」的参考实现，不适合当编辑器底座。
- 证据：<https://github.com/Xiaoyangy/novel-studio>、`docs/context-management.md`。

### 10. ExplosiveCoderflome/AI-Novel-Writing-Assistant（**AGPL + 商业双轨，整本生产系统**）
- **BYOK**：`client/src/api/settings.ts` 的 `APIKeyStatus` 含 `provider / kind(builtin|custom) / currentBaseURL / models / currentAuthMode`，配合 `client/src/components/common/LLMSelector.tsx`、`client/src/pages/settings`——支持自定义 baseURL 的 provider。
- **Web**：`client/` React + 独立 API（`Dockerfile.api` / `Dockerfile.web`），是 Web 应用；但面向「世界观/RAG/整本工作流」，移动端未适配。
- **上下文**：RAG + 结构化台账 + 世界观，属自动装配。
- **授权**：`COMMERCIAL.md` 明确双许可——默认 **AGPL-3.0-only**（SaaS 不公开源码即违约），可选商业授权；`NOTICE` 另有署名要求。
- 证据：<https://github.com/ExplosiveCoderflome/AI-Novel-Writing-Assistant>、`COMMERCIAL.md`。

### 11. AoharuCat/Closure（**功能对口但是 Electron 桌面 + AGPL + Alpha**）
- README："模型可接任意 OpenAI 兼容端点"、"AI 生成、续写、润色、审阅与可控修改"；Electron 37，`apps/desktop`，Windows/macOS/Linux。
- 上下文：结构化状态机（CognitionGraph/欲望向量/世界条目/信息差）+ 知识库混合检索。
- **无 Web 版、无移动端**；19★、Alpha（2026-10-11）。
- 授权：AGPL-3.0-or-later（源自 OrisonSpace 的部分保留 Apache-2.0）。
- 证据：<https://github.com/AoharuCat/Closure>

### 12. anc95/writely（**BYOK 最简单，但形态完全不对**）
- **BYOK**：`Settings { apiKey, model, url, customInstructions, serviceProvider }`（`src/options/types/settings.ts`），`new OpenAI({ apiKey, baseURL: settings.url })`（`src/common/api/openai.ts:22-32`），配置存 `browser.storage.local/sync`，key 为 `writingly-settings`（`src/common/store/settings.ts:5,60-66`）。
- **动作**：自定义 instruction 列表（可导入导出），对选中文本跑；结果面板支持 copy/replace/replay（`src/content/container/ask-writely/result-panel/actions/`）。
- **形态**：Chrome 扩展，寄生在别的网页编辑器里，**不是独立文档编辑器**，无上下文管理；移动端不可能（浏览器扩展）。
- 授权：MIT。
- 证据：<https://github.com/anc95/writely>

---

## 授权专题：哪些能「白嫖」、哪些不能

| 项目 | 核心许可 | 闭源商用 | 要付钱吗 | 备注 |
|------|----------|----------|----------|------|
| storyforge | MIT | ✅ | 否 | 最安全 |
| novel / open-canvas / writely | Apache-2.0 / MIT / MIT | ✅ | 否 | novel 停更、open-canvas 归档、writely 形态不对 |
| **BlockNote 核心** | MPL-2.0 | ✅（改库文件须开源） | 否 | 只要不用 XL 包就免费 |
| **BlockNote xl-ai** | **GPL-3.0 或商业授权** | ❌ 除非买授权 | **是：$195/月（年付 $2,340）** | 闭源产品实际绕不开 |
| **Tiptap 核心** | MIT | ✅ | 否 | — |
| **Tiptap AI Toolkit** | 付费订阅功能 | ❌ | **是：Start $49/月起，Team $149/月** | 客户端 SDK 是 MIT，但功能需订阅校验 |
| AiEditor | LGPL-2.1 | ✅（须可重新链接 + 改库文件开源） | 否 | 前端 bundle 需法务设计 |
| AI_NovelGenerator / ainvwa / Closure / **markra** | **AGPL-3.0** | ❌（网络服务须开源） | 闭源商用需商业授权 | 自用/团队内部用没问题 |
| novel-studio | Apache-2.0 | ✅ | 否 | 但没有编辑器 |

**一句话**：能白嫖且能闭源商用的是 **storyforge（MIT）**；**markra 功能最像但 AGPL**；BlockNote xl-ai 和 Tiptap AI Toolkit 都要订阅费，别指望白嫖。

---

## 结论：最贴合的 2 个 + 各自要补什么

### ① markrahq/markra —— 产品形态最接近，优先做原型
**为什么是它**：唯一一个「打开已有 Markdown 长文 → 选中段落 → 内联 AI（polish/rewrite/**continue**/summarize/translate）→ 先看 diff 预览 → accept/reject」全链路都有的开源 Web 编辑器；BYOK 结构最完整（baseUrl/apiKey/model/apiStyle，支持任意 OpenAI 兼容端点与 ollama）；AI 侧栏 agent 能按锚点/段落分页读文档，天然适合长文。
**要补**：
1. **用户可控上下文**：现在内联 AI 自动拼「附近上下文 + 全文只读」、agent 自己分页读；需要加「勾选章节/段落/笔记 → 作为上下文」的选择器与 token 预算 UI（可借鉴 storyforge 的 `context-builder` + `ChapterContextPreview`）。
2. **移动端**（最大缺口）：文件打开依赖 File System Access API（`file.ts:1033`），iOS Safari 无此 API；需改为「上传/IndexedDB/自建后端存储」三选一，并补触摸布局（现有只有 2 个 900px 断点）。
3. **授权决策**：AGPL-3.0——内部/自用直接改；要闭源商用得开源改造或谈商业授权。

### ② yuanbw2025/storyforge —— 功能与授权最稳，但要「减法」
**为什么是它**：MIT 可闭源商用；五项需求全占：选区 `polish/expand/condense/rewrite/check`（`selection-edit-adapter.ts:6`）、BYOK（`AIConfigPanel.tsx` 的 baseUrl/apiKey + 拉模型列表）、上下文工程（`context-builder` / `context-budget` / 上下文预览）、有 Capacitor Android 壳、IndexedDB 本地优先。
**要补**：
1. **裁剪与重构**：repo ~934MB、插件化「小说创作工作台」，文档模型是「项目/章节/世界设定」，要抽出「任意长文 + 段落」的通用编辑模型（`RichEditor`/`ChapterEditor` 可复用）。
2. **纯 Web + 移动浏览器验证**：Capacitor 壳是 Android App，不是「手机浏览器打开就能用」；需验证 iOS Safari 下 IndexedDB/文件导入导出，并补移动端交互。
3. **上下文选择 UI**：现有预览偏「展示装配结果」，需加用户可勾选/排除段落的控制（这是用户产品的核心差异点）。

### 备选（如果只想买一个「编辑器内核」而不是整产品）
- **AiEditor**：纯 Web SDK、BYOK 最干净（`OpenAiService.ts` + `Providers.ts`）、tool-calling 提案/审批/documentVersion 防过期，LGPL-2.1 可闭源商用。代价：**要自己写续写动作、上下文管理、文档管理与移动端**，等于「内核有了，产品全自己做」。
- **BlockNote 核心（不用 xl-ai）**：MPL-2.0 免费，块编辑体验最好；AI 层自己接（选中块 → 调用户端点 → 自渲染 diff），就能绕开 $195/月 的 xl-ai 授权。
- **不建议**：novel（停更 + 无 BYOK）、open-canvas（已归档 + 服务端密钥）、novel-studio / AI_NovelGenerator / ainvwa（是「整本生成流水线」，不是编辑器）、Closure（Electron 桌面 + AGPL + Alpha）、writely（Chrome 扩展形态不对）、Tiptap AI Toolkit（付费墙）。
