# 广度搜索：现成开源项目全景（task-3 / discovery-scout）

> **一句话结论**：**不存在**同时满足「纯 Web + 手机可用 + BYOK + 段落级 AI 动作 + 用户自控上下文」的现成开源项目。
> 最接近的成品是 **markrahq/markra**（Web PWA + Tauri，BYOK + 选中文本 inline AI + accept/reject），但它**明确不支持手机端文件夹编辑**；Web 侧最能直接 fork 的是 **qnbs/WorldScript-Studio**（MIT、PWA、BYOK）与 **abligail/narralume**（Apache-2.0、浏览器内运行、选区编辑）。
> **真正的空白不是「AI 改写段落」（已有多个实现），而是「用户自己勾选哪些段落/章节作为上下文」这个交互，全网开源项目里没有一个做成了一等公民功能。**

---

## 0. 结论先行

### 0.1 需求 × 能力矩阵（只看有实质匹配的项目）

图例：✅ 满足　🟡 部分/需改造　❌ 不满足　— 不适用

| 项目 | 手机 Web 可用 | BYOK(baseURL+Key) | 段落级 润色/续写/改写 | 用户自控上下文 | 打开/导入已有文档 | 纯前端无服务端密钥 |
|---|---|---|---|---|---|---|
| **markrahq/markra** 986★ AGPL | ❌ 明确声明未覆盖手机 | ✅ 任意 OpenAI 兼容端点 | ✅ 选中文本 inline AI | 🟡 仅「文档级上下文」侧栏 | ✅ 本地 .md 文件夹 | 🟡 浏览器直连受 CORS 限制 |
| **abligail/narralume** 128★ Apache-2.0 | 🟡 响应式，未做移动端优化 | ✅ Base URL+Key（OpenAI/Anthropic） | ✅ selection edit | 🟡 故事圣经/页面/选区自动组装 | ✅ 导入 MD/DOCX/HTML/EPUB | ✅ 可纯浏览器，CORS 受限 |
| **qnbs/WorldScript-Studio** 29★ MIT | 🟡 PWA 可安装，未做移动端优化 | ✅ Gemini/OpenAI/Claude/Grok/OpenRouter | ✅ continue/improve/rewrite/tone | 🟡 项目上下文 + RAG | ✅ 导入稿件 | ✅ 纯前端（有 relay 可选） |
| **EthanYoQ/Pagekin** 2981★ GPL-3.0 | ❌ Electron 桌面（Win/macOS） | ✅ 三种协议 + Ollama | ✅ 选中→润色/扩写/续写/按意见改 | 🟡 按章自动组装 + 知识库 | ✅ 导入原稿续写 | ✅ 无服务端 |
| **heider-x/vela** 594★ GPL-3.0 | ❌ Electron 桌面 | ✅ BYOK + OpenAI 兼容 | ✅ 智能重写 | 🟡 本地 RAG | 🟡 小说工作流 | ✅ |
| **Aerdelan/MirrorNovel** 449★ AGPL-3.0 | 🟡 有 uni-app/Capacitor APK，功能覆盖不全 | ✅ 模型线路填地址+Key | ✅ 润色/续写 | ✅ 「整理上下文」步骤 | ✅ 导入续写 | ❌ 需 MongoDB 后端 |
| **umodoc/editor(+Mobile)** 1647★ MIT | ✅ 有独立移动端编辑器 | 🟡 AI 能力存在，BYOK 未声明 | 🟡 有 AI 创作 | ❌ | ✅ Word 式文档 | — |
| **aieditor-team/AiEditor**（task-1 核验） | 🟡 SDK，移动端未验证 | ✅ baseURL/apiKey | ✅ 选区 AI 动作 | ❌ | ✅ | ✅ |
| **genspark-ai/genoffice** 13155★ Apache-2.0 | ❌ Electron 桌面 | ✅ 任意 OpenAI 兼容 | ✅ 选区 Ask AI + 队列 | ❌ | ✅ docx/md/html | — |

### 0.2 最贴合的前 3（我的排序）

1. **markrahq/markra**（986★, AGPL-3.0）——**成品级最接近**。Web 编辑器是真 PWA（`apps/web` 里带 `vite-plugin-pwa`），WYSIWYG Markdown、选中文本 inline AI（polish/rewrite/expand）、侧栏 AI 面板、**AI 改动先预览再 accept/reject**、任意 OpenAI 兼容端点 BYOK。致命短板：README 原文「**mobile folder editing is not covered by this release**」，手机端等于不可用；上下文是「整篇文档上下文」，不是用户勾选。
2. **abligail/narralume**（128★, Apache-2.0）——**Web 优先里功能最对口**。浏览器内运行（也有本地 Server/Docker），Markdown 手写 + **selection edit** + 章节委派，AI 产出**一律先成为候选稿，作者 accept/reject 后才入库**，故事圣经做上下文，支持导入 Markdown/纯文本/DOCX/HTML/EPUB，BYOK 可配 Base URL + Key。短板：小说创作平台而非「编辑我的文档」工具，移动端只是响应式，未针对手机设计。
3. **qnbs/WorldScript-Studio**（29★, **MIT**）——**许可最友好、最适合 fork 的 Web/PWA 底座**。PWA + 离线可用 + 本地优先 + 无账号，BYOK（Gemini/OpenAI/Claude/Grok/OpenRouter）或浏览器内本地模型或 Ollama，Writer 面板有 continue writing / improve / rewrite / tone transformation，项目上下文 + RAG。短板：29★ 社区极小（但 9008 个测试、19 语言、v1.29.7，工程质量异常成熟）；段落级动作的 UI 细节未逐行核验；移动端未声明。

> 第 4 名值得单独提：**umodoc/editor + Umo Editor Mobile**（1647★, MIT）。桌面版是 Vue3+Tiptap3 的 Word 式文档编辑器，**另有一个为触屏重做的独立移动端编辑器**（mobile.umodoc.com）。MIT + 双端是很少见的组合，但 AI 的 BYOK/段落动作需自己接。

### 0.3 三条「看起来像、其实不是」的排除结论

- **genspark-ai/genoffice**（13155★, Apache-2.0）：README 里「选中段落 → Ask AI 浮层 → Polish/Concise/Expand/Fix grammar + 队列」几乎就是我们要的交互，BYOK 也支持任意 OpenAI 兼容端点——但 `apps/shell` 是 `electron-vite` + `electron-builder`，**只发行 macOS/Windows/Linux 桌面版**，没有 Web 版。移动端直接出局。
- **julianavellaneda/manuhaven**（5★, AGPL-3.0）：README 标题就是「Write your novel in the browser, get AI editorial help that runs on **your** API key」，看似完美；但 `docs/ai.md` 第一句是「**The AI here reads what you wrote and tells you things about it. It does not write your novel.**」——只有编辑报告/风格分析/连贯性检查/侧栏问答，**不做改写续写**，直接排除。
- **Narcooo/inkos**（11518★, AGPL-3.0）：star 很高、也有 baseURL/apiKey/上下文/续写字样，但它是 **npm CLI 的创作 Agent 系统**（`@actalk/inkos`），面向从一句设定生成整本小说，**不是文档编辑器**，无 Web 编辑界面。

---

## 1. 搜索方法与覆盖面（可复现）

工具：`gh search repos --sort stars`、`gh api search/repositories`、`gh api repos/*/readme|license|contents`、`web_search`。共执行 **约 60 条查询**，去重后 **1200+ 个仓库**，逐条按 description + README 人工筛。

| 搜索面 | 查询举例 | 结论 |
|---|---|---|
| topic 类 | `topic:ai-writing` `topic:writing-assistant` `topic:ai-editor` `topic:notion-alternative` `topic:prosemirror` `topic:tiptap` `topic:ai-writer` `topic:text-editor` `topic:markdown-editor` `topic:ai-sdk` | 绝大多数是**编辑器内核/框架**（tiptap、slate、quill、milkdown、BlockNote）或**无关项目**；成品写作 App 很少打 topic |
| 关键词类 | `AI 写作`、`写作 开源`、`AI 编辑器`、`润色 续写`、`小说 写作 AI`、`writing studio`、`ai novel writing`、`self-hosted writing`、`bring your own key` | 中文侧全是「AI 小说生成器/Agent/Skill」，不是编辑器；`self-hosted writing` 命中的多是 0–5★ 的新仓库 |
| 移动端专项 | `mobile writing AI`、`PWA writing editor AI`、`PWA novel`、`手机 AI 写作`、`AI 写作 移动端`、`topic:pwa`+editor | **基本为空**——「手机优先的 AI 写作 Web 应用」这个品类在 GitHub 上几乎没有成型项目（只有 PWA 文本编辑器玩具） |
| 选区动作专项 | `selection AI editor`、`bubble menu AI`、`paragraph AI editor`、`text rewrite editor openai`、`AI rich text editor SDK` | 命中的都是**编辑器 SDK**（AiEditor、BlockNote、Tiptap AI、Umo），成品极少 |
| awesome 列表 | `gcui-art/awesome-ai-writing`、`zolipx/awesome-ai-writing`、`awesome-writing`、`awesome-ai-tools` | 列表里 90% 是 humanizer / skill / 生成器；编辑器类只有 markra、AiEditor 量级的两三个 |
| 竞品 fork 普查 | `repos/steven-tey/novel/forks?sort=stargazers`（1368 forks，top 30 逐个看） | **没有任何 fork 做出 BYOK + 多动作 + 移动端**；最高 60★ 的 `hasparus/novel` 停在 2023-06，其余多为改名复制。novel 生态没有「更好的分支」可捡 |
| 社区 | HN / Reddit r/LocalLLaMA 关于 self-hosted AI writing editor 的讨论 | 反复出现的是 NovelCrafter/Sudowrite（闭源）、SillyTavern（角色扮演聊天，非编辑器）、Otaku（SillyTavern 替代，聊天向）。**没有出现本清单之外的成品开源编辑器** |

> 方法学注意：GitHub 搜索对多词是 **AND** 语义，`markdown editor AI local-first` 这种 4 词查询会直接 0 结果——这是前几轮漏检的主因，改用 2–3 词后才铺开。

---

## 2. Tier 1：可 Web 使用 + BYOK + 段落级 AI（最贴合）

### 2.1 markrahq/markra — 986★ / AGPL-3.0 / TypeScript / 最后提交 2026-11-29
- **定位**：本地优先的 WYSIWYG Markdown 编辑器，原生 AI。`markra.app`，Product Hunt 有收录，67 forks，有中文 README。
- **匹配点**：① 真 Web 编辑器（`apps/web`：Vite 8 + React 19 + Tailwind 4 + `vite-plugin-pwa`，可安装为 PWA）；② 「Inline AI on selected text, or open the side panel for document-wide tasks」= 段落级 + 全文级双入口；③ 「**Preview every AI edit before applying — accept, reject, or copy**」正是我们要的接受/拒绝流程；④ 「any OpenAI-compatible endpoint」+ 内置 OpenAI/Anthropic/Gemini/DeepSeek/Mistral/Groq/OpenRouter/Qwen/Ollama 等，**inline 编辑与侧栏可分别选模型**；⑤ 文件就是磁盘上的 `.md`，无数据库无账号。
- **不匹配点**：① **手机端被明确排除**——README「For offline web use … **mobile folder editing is not covered by this release**」，而 Web 版核心体验依赖浏览器文件句柄，iOS Safari 上等于不可用；② 上下文管理是「文档级」，侧栏喂整篇文档，**没有让用户勾选哪些段落/章节进上下文**；③ AGPL-3.0，商用/闭源二次开发有传染性约束；④ 浏览器直连 provider 受 CORS 限制（需自建代理）。
- **判断**：**如果放弃手机端，这是今天最好的起点**；若坚持手机，只能拿它的 AI 交互设计（inline bar + preview + accept/reject）当参考，代码不能直接用。

### 2.2 abligail/narralume（叙灯）— 128★ / Apache-2.0 / TypeScript / 2026-10-22
- **定位**：长篇小说创作工作台，「从故事圣经到可交付稿件」。有 hosted demo（app.narralume.me）、Docker/本地 Server、中英双语界面。
- **匹配点**：① **selection edit**（选中即改）+ 章节委派 + 连续写作；② **AI 产出先是候选稿**，「Generated prose, revisions, and story changes remain candidates until the author accepts them」——比 markra 更彻底的人工确认；③ 上下文：故事圣经（意图/大纲/实体/canon/关系/时间线/伏笔）+「Context from the current project, page, and **selection**」；④ **BYOK 明确**：「Configure AI by creating a provider channel… Base URL, key」，支持 OpenAI Chat Completions / OpenAI Responses / Anthropic Messages；⑤ 导入 Markdown/纯文本/DOCX/HTML/EPUB/项目包；⑥ Apache-2.0（**比 AGPL 好用得多**）。
- **不匹配点**：① 定位是「小说创作平台」，不是「打开我的文档改几段」，重度用户会嫌重（SQLite/版本/审稿/运行中心）；② **移动端没做**，只有 Playwright「responsive workflows」；③ 浏览器直连同样受 CORS 限制（README 直接建议走本地 Server）；④ 128★，2026-08 才建，社区小。
- **判断**：**Web 侧「段落级 + 人工确认 + BYOK」三件事做得最齐的**，Apache-2.0 可放心改。适合当「交互范式 + 代码」双重参考。

### 2.3 qnbs/WorldScript-Studio — 29★ / **MIT** / TypeScript / 2026-11-14
- **定位**：Local-first、offline-capable 的 AI 辅助创作工作台（小说/剧本/世界观/研究/修订/导出）。同时部署在 GitHub Pages 与 Vercel，另有 Tauri 2 桌面壳。
- **匹配点**：① **PWA + 离线**，无账号、本地优先——架构上就是「纯 Web、可在手机上装」的形态；② **BYOK 是一等公民**：「You can use cloud BYOK providers, browser-native models, local model servers, heuristics, or no AI at all」，云侧支持 Gemini/OpenAI/Claude/Grok/OpenRouter；③ Writer 面板的 AI 操作：**continue writing / improve·rewrite / tone transformation / dialogue generation / grammar-style review**，即段落级动作齐全；④ 上下文：「editor + surrounding project context」+ 项目实体/RAG/story-bible；⑤ **MIT**，且工程成熟度离谱（9008+ tests / 680 files、19 locales、v1.29.7）。
- **不匹配点**：① 29★，几乎无人使用（最大风险是「没人帮你踩坑」而非代码质量）；② 没有专门的移动端适配声明（PWA 可装 ≠ 好用）；③ 段落级动作的具体 UI（选中后浮条？侧栏？）未逐行核验，需要 clone 验证；④ 云 BYOK 在 edge host 上要走它的 relay，密钥会过 relay 进程。
- **判断**：**如果要「手机 Web + BYOK + MIT」，这是最值得 fork 的底座**，代价是社区为零、需要自己补移动端与「上下文勾选」。

### 2.4 （排除记录）julianavellaneda/manuhaven — 5★ / AGPL-3.0
README 定位极其对味（「Write your novel in the browser, get AI editorial help that runs on **your** API key」+ Tiptap 3 + Docker 自托管 + 导入 .docx/.txt），但 `docs/ai.md` 明文「**It does not write your novel**」：只有编辑报告/风格分析/连贯性检查/侧栏助手，**无润色/续写/改写**。→ 不贴合，仅记录以免重复踩坑。

---

## 3. Tier 2：功能最贴合，但**桌面端**（手机端直接出局）

### 3.1 EthanYoQ/Pagekin（书童）— 2981★ / GPL-3.0 / Electron / 2026-11-28
- **定位**：中文 AI 长篇小说写作软件（原 AI-Novel-Writer），本地优先，Windows/macOS 安装包。
- **匹配点（功能上是最全的）**：① 「**段落续写**：正文里选中一段文字，点工具条上的『续写』，AI 接着这段往下写」；② 「改一小段时，选中文字后用工具条上的**润色、扩写、改成对话，或『按意见改』**写下具体要求」；③ 整章「修稿」结果**按段落和原稿对比，由用户逐段决定用哪一版**；④ **BYOK**：设置里填「服务地址、模型名、API Key」，支持三种调用协议 + Ollama，可留空 Key；⑤ 上下文：「**上下文按章组装**」——每章给 AI 蓝图/角色/世界观/前文摘要/上一章全文/本章线索，另有知识库 RAG；⑥ 导入原稿续写。
- **不匹配点**：**没有 Web 版**（只有 `@ethanyoq/dsh-ai-novel-writer` 一个能力不足 10% 的 DSH Web 插件，且已冻结维护）；上下文是自动按章组装，**不是用户勾选**；GPL-3.0。
- **判断**：**「段落级 + 人工逐段确认 + BYOK + 上下文」四项里三项半达标的产品级样板**，但形态是桌面 Electron，与我们「纯 Web + 手机」正面冲突。它的产品设计文档（README 极详细）是最值得抄的交互规范。

### 3.2 heider-x/vela — 594★ / GPL-3.0 / Electron + React / 2026-10-19
- **定位**：AI 小说创作 IDE，本地优先 + 本地 RAG 知识库，BYOK。
- **匹配点**：BYOK 明确写在标题级文案里；「大纲生成、章节起草、**智能重写**、自动审阅」；本地 RAG 做上下文；OpenAI 兼容 + Ollama。
- **不匹配点**：Electron 桌面；重工作流（IDE 式），不是轻量编辑器；GPL-3.0；README 带推广位（Fluxion AI），需注意商业倾向。
- **判断**：同 Pagekin，桌面派。

### 3.3 Aerdelan/MirrorNovel — 449★ / AGPL-3.0 / Vue + Electron + uni-app / 2026-11-26
- **定位**：中文 AI 长篇小说/短剧创作工作台，Vue 网页端 + Electron 桌面 + **uni-app 移动端（H5/Android APK，Capacitor）** + 管理端。
- **匹配点**：**这是唯一「有真正移动端」的项目**（`app/` 目录是 uni-app + Capacitor，可打 APK）；BYOK：「登录后在『模型线路』中填写**接口地址、API Key 和模型名**」，再为大纲/正文/推理/润色分配线路；有「润色」「续写」「导入续写」「整理上下文后继续创作」；长篇上下文（章节摘要/角色状态/伏笔/未决问题）有独立「上下文检查器」。
- **不匹配点**：① **需要 MongoDB + Express 后端**，不是纯前端 BYOK 形态（自托管可以，但和「纯 Web 无服务端密钥」有差距）；② 是**生成平台**不是文档编辑器——重心在从设定生成整本，不是「打开我的长文改一段」；③ 移动端「为独立实现，**功能覆盖与发布节奏可能不同**」——即移动端功能不全；④ 登录/多用户体系；⑤ README 提到内置番茄小说下载器（版权风险）。
- **判断**：若「手机端」是硬需求且能接受自建后端，**它是最接近「四件套都有」的**，但产品形态错位（生成器 vs 编辑器）且移动端功能不全，实际不可直接拿来用。

### 3.4 （交叉引用）Narcooo/inkos — 11518★ / AGPL-3.0
npm CLI 创作 Agent（`@actalk/inkos`），生成整本小说/剧本/互动影游，有 baseURL/apiKey/上下文/续写等字样，但**没有文档编辑器 UI**。star 数会误导人，已排除。

---

## 4. Tier 3：编辑器内核 / SDK（不是成品，但是唯一能覆盖手机的底座）

### 4.1 umodoc/editor（Umo Editor）+ Umo Editor Mobile — 1647★ / **MIT** / Vue3 + Tiptap3
- 桌面/Web：Word 式分页文档编辑器，Markdown 语法、富文本、导出打印、**AI 创作功能**、可扩展、19 语言。
- **Umo Editor Mobile**：README 明确写「**不是 Umo Editor 的裁剪版，而是为 touch-first 场景重新设计的独立产品**」，自带保存状态机、自动保存、返回拦截、历史、国际化、主题、扩展能力；有移动端 Playground（em.umodoc.com）。
- 匹配：MIT、Tiptap 生态、**桌面 + 触屏两套编辑器**，是做「手机能用的文档编辑器」最现实的起点。
- 不匹配：**AI 的 BYOK（baseURL/apiKey）在 README 与代码搜索中均未找到声明**（需 clone 后到 `options.ai` 一类配置里进一步核验），段落级 AI 动作要自己接；移动端是独立产品，商用条款（Umo Editor Next 为商业版）需确认；版权署名不能删。
- **判断**：**技术底座首选**（尤其移动端），不是成品。

### 4.2 aieditor-team/AiEditor — 1788★ / LGPL-2.1 / Tiptap 3（task-1 详核，不重复）
BYOK（baseURL/apiKey）+ 选区 AI 动作 + tool-calling 提案审批，是「段落级 + BYOK」最接近 SDK 化的一个；移动端未验证。

### 4.3 其他可当底座的（仅列名，均为框架非成品）
TypeCellOS/BlockNote（含 xl-ai，task-1 已核）、ueberdosis/tiptap（AI 扩展收费，task-1 已核）、Milkdown 12102★、slab/quill 47379★、ianstormtaylor/slate 31754★、basecamp/trix 20017★、yoopta-editor 3095★、singerdmx/flutter-quill 2914★、wangeditor-next 858★、md-editor-v3 2620★。

---

## 5. Tier 4：笔记 / 知识库类 —— **不贴合**（是笔记库，不是「编辑已有文档 + 段落级操作」）

判断标准：它们的 AI 是「对话/摘要/知识库问答」，编辑面是 block/笔记，没有「选中段落 → 润色/续写/改写」的一等公民交互，且移动端多为 App 而非 Web。

| 项目 | 星 | License | 为什么不贴合 |
|---|---|---|---|
| siyuan-note/siyuan 思源笔记 | — | AGPL | 本地笔记库，AI 是对话/摘要；桌面 + 移动 App，非 Web 编辑器 |
| AppFlowy-IO/AppFlowy | 79784 | AGPL-3.0 | 「AI 协作工作区」，笔记/项目/维基；AI 偏聊天与总结 |
| toeverything/AFFiNE | 80489 | other | 知识库 + 白板，block 编辑；AI 面向文档生成与问答 |
| docmost/docmost | 22463 | AGPL-3.0 | Confluence 替代品，协作维基；无段落级 AI 动作 |
| outline（outline/rich-markdown-editor） | 2933 | BSD-3 | 团队维基编辑器；AI 能力靠外部集成 |
| codexu/note-gen | 13081 | GPL-3.0 | local-first Markdown 笔记 + AI，**有 Android APK / iOS TestFlight**，但定位「先捕获后整理」，不是长文编辑 |
| purocean/yn（Yank Note） | 6782 | AGPL-3.0 | 可扩展 Markdown 编辑器 + AI Copilot，有 Web demo；面向开发者笔记，非段落级写作 |
| KunAgent/Kun、pc-ai/Agentero、khoj 类 | — | — | AI 工作区/研究助手，不是编辑器 |

> 结论：这一档**全部排除**。它们能证明「AI + 文档」的市场热度，但对我们的交互模型没有可复用价值。

---

## 6. Tier 5：生成器 / Agent 而非编辑器 —— 不贴合（中文生态为主）

这些 star 很高、名字很像，但都是「从一句设定生成整本」，没有「导入我的长文 → 选中段落改」的产品形态。**不要被 star 数带偏。**

| 项目 | 星 | License | 一句话 | 不贴合原因 |
|---|---|---|---|---|
| lingfengQAQ/webnovel-writer | 8108 | GPL-3.0 | 基于 Claude Code 的长篇网文辅助系统 | 是 Claude Code 的 skill/工作流，无 Web 编辑器 |
| BlinkDL/AI-Writer | 3949 | Apache-2.0 | 中文小说生成模型（RWKV） | 模型，不是编辑器 |
| xiamuceer-j/MuMuAINovel | 3373 | GPL-3.0 | 中文 AI 小说创作 | 生成器，非编辑器 |
| xhongc/ai_story | 2146 | 无 | AI 故事生成 | 无 License，不可商用 |
| wfcz10086/AI-automatically-generates-novels | 976 | Apache-2.0 | 自动批量生成小说 | 生成器 |
| Deng-m1/MaliangAINovalWriter | 915 | 无 | 桌面小说写作 | 无 License + 桌面 |
| flyhunterl/flymd | 903 | NOASSERTION | 未见明确说明 | License 不明，不可用 |
| inliver233/Ai-Novel | 799 | 无 | AI 小说 | 无 License |
| Nigh/show-me-the-story | 659 | MIT | AI 故事 | 生成器 |
| xiaoshengxianjun/51mazi | 517 | MIT | 桌面小说写作软件（取名/地图/关系图谱） | 桌面，AI 弱 |
| duoyang666/ai_novel | 484 | Apache-2.0 | AI 小说 | 生成器 |
| Hurricane0698/novelwriter | 313 | MIT | 结构化世界模型的长篇 AI 写作 | 生成器 |
| kele-tao/AI_Novel | 260 | Apache-2.0 | Flask Web 长篇工作台，OpenAI 兼容端点 | **Web + BYOK**，但纯生成流水线（premise→整本），非编辑 |
| chihumyum/Drifting | 83 | AGPL-3.0 | 跨平台 AI-native 小说 App（Rust） | 生成向，非段落编辑 |
| yannikzz/narracat-novel-agent | 120 | AGPL-3.0 | 面向网文作者的 AI 共创桌面应用 | 桌面 |
| orielhaim/Storyteller / qnbs/WorldScript | 33/29 | GPL/MIT | 写作工作室 | Storyteller 桌面；WorldScript 见 Tier 1 |
| 其余 0–15★ 的「self-hosted writing」类（manuhaven/reefnote/proser/odysseum/nov-manager/integrated_writers_editor…） | 0–15 | 多为 AGPL/MIT/无 | 见 §7 | 过于早期或未定稿 |

---

## 7. 明确排除记录（避免后人重复踩坑）

| 项目 | 星 | 排除理由 |
|---|---|---|
| genspark-ai/genoffice | 13155 | **Electron 桌面三平台**，无 Web 版；虽「选区 Ask AI + Polish/Expand/Fix grammar + 队列」体验极好、Apache-2.0 |
| julianavellaneda/manuhaven | 5 | 明文「does not write your novel」，只做分析/问答，无改写续写 |
| itanaka66/integrated_writers_editor | 1 | 自托管写作平台（Ollama/OpenAI），但 1★、2026-09 新建、未成型 |
| toptestsoft/privat-ai-editor | 1 | 浏览器内 transformers.js/LM Studio 的**文本工具**（改写/摘要/翻译），不是文档编辑器 |
| errorcode7/nov-manager | 15 | 小说管理平台（润色/续写），**无 License**，WIP 重写中 |
| openwriter / redline-ai / Neuraword / privat-ai-editor | 0–3 | npm 上的新工具：openwriter 是 agent 协作编辑器、redline-ai 是本地 md 预览改写、Neuraword 是单文件浏览器文字处理器——均未成型、非手机 Web |
| StableLlamaAI/AugmentedQuill | 33 | 「Web GUI for LLM prose writing」，本地 Flask 类 Web 界面，有 extend/rewrite；但 33★、本地单机、非移动端 |
| flyhunterl/flymd、scpuny/inkwise、520hacker/markdown-AI-editor | 3–903 | 描述/License 信息不全或过小，未纳入候选 |

---

## 8. 最终回答

### 8.1 「是否存在直接拿来就能用的开源项目？」
**没有。**

把用户需求拆成 5 条硬指标后，没有任何一个项目同时满足：

| # | 硬指标 | 有谁满足 |
|---|---|---|
| 1 | 纯 Web、手机上能用 | markra（PWA，但**明确不覆盖手机**）、WorldScript（PWA，未适配手机）、NarraLume（浏览器，仅响应式）、Umo Editor Mobile（有触屏版，但非成品） |
| 2 | 打开/导入已有长文编辑 | markra、NarraLume、Pagekin、AiEditor、Umo、novel |
| 3 | 选中段落 → 润色/续写/改写 | markra、Pagekin、NarraLume、Vela、WorldScript、AiEditor、MirrorNovel |
| 4 | **用户自控上下文**（勾选哪些段落/章节进上下文） | **一个都没有**。最接近的是 MirrorNovel 的「整理上下文」步骤和 Pagekin 的「按章自动组装」，都是自动/半自动，不是用户勾选 |
| 5 | BYOK（baseURL + Key，无服务端密钥） | markra、Pagekin、Vela、NarraLume、WorldScript、AiEditor、MirrorNovel、AI_Novel |

**根因**：这个品类的开源项目分裂成两半——
- **桌面派**（markra、Pagekin、Vela、GenOffice）把「打开本地文档」做成了 Tauri/Electron 的原生文件能力，于是**段落级 AI 做得最细，但手机端天然不存在**；
- **Web 派**（NarraLume、WorldScript、manuhaven）为了纯浏览器跑，把形态做成了「小说创作平台/故事圣经」，于是**能在浏览器跑，但交互重心是生成整本，不是改我的文档**，且没人针对手机做。
两派中间那条缝（**手机 Web + 导入文档 + 段落级 + 上下文勾选**）正是用户要的产品，目前空着。

### 8.2 「如果没有，最接近的是哪个，缺什么？」

| 场景 | 最接近的项目 | 缺的那一块 |
|---|---|---|
| **能接受桌面端** | **Pagekin**（功能最全，2981★）或 **markra**（体验最精致，986★，有 Web PWA） | 缺「手机可用」：Pagekin 只有 Electron；markra 的 Web 版明确不支持手机文件夹 |
| **必须手机 Web，且要 MIT 可商用** | **qnbs/WorldScript-Studio**（29★, MIT, PWA + BYOK + continue/improve/rewrite） | 缺：① 移动端 UI 适配（现在是桌面 PWA）；② 用户勾选上下文的交互；③ 社区/生态（29★，需自己长期维护） |
| **必须手机 Web，且要 Apache-2.0** | **abligail/narralume**（128★, Apache-2.0, 浏览器运行 + selection edit + 候选稿 accept/reject） | 缺：① 移动端适配；② 轻量化（现在是重型小说工作台）；③ 上下文是自动组装，不是勾选 |
| **只买编辑器底座，自己拼 AI** | **Umo Editor + Umo Editor Mobile**（1647★, MIT, Tiptap3，触屏版独立重做） | 缺：BYOK 配置层、段落级动作、上下文管理——**但这三块正是我们的差异化，自己做反而干净** |
| **已有移动端但形态错位** | **MirrorNovel**（449★, AGPL, uni-app/Capacitor APK + Web + BYOK + 润色/续写 + 上下文检查器） | 缺：① 它是「生成整本」平台不是编辑器；② 移动端功能覆盖不全；③ 需 MongoDB 后端 |

### 8.3 给产品的三条落地建议（研究结论，非任务 2 的技术选型）

1. **不要指望「找一个项目改改就上线」**——最接近的两个（Pagekin、markra）都因为本地文件能力绑死桌面端，改成手机 Web 等于重写交互层。
2. **交互范式直接抄 markra + Pagekin**：选中文本 → 浮条（润色/扩写/续写/按意见改）→ 流式预览 → accept/reject/重新生成；整章改写用「逐段对比、逐段选版」。这是被两个成熟产品验证过的最优解。
3. **差异化就压在「上下文勾选」上**：所有开源项目都没有这个功能，而用户明确要求。建议做成「段落/章节复选框 + token 预算条 + 自动推荐（被选中段落相邻内容）」，这是最容易做出「别人没有」的地方。
4. **底座选 Umo Editor Mobile（MIT，触屏重做）或 BlockNote/Tiptap + 自建移动端外壳**，BYOK 配置层参考 AiEditor 的 `baseURL/apiKey` 与 markra 的多 provider 设置面板。许可上优先 **MIT（Umo、WorldScript）> Apache-2.0（NarraLume、GenOffice）> AGPL（markra、MirrorNovel、manuhaven）**；若只是读代码学交互，AGPL 项目无妨，但不要直接复制其源码进闭源产品。

---

## 9. 与 task-1 的交叉引用（不重复详写）

task-1 已逐项代码级核验的 11 个项目——**steven-tey/novel、aieditor-team/AiEditor、langchain-ai/open-canvas、TypeCellOS/BlockNote、ueberdosis/tiptap、YILING0013/AI_NovelGenerator、Xiaoyangy/novel-studio、yuanbw2025/storyforge、ExplosiveCoderflome/AI-Novel-Writing-Assistant、AoharuCat/Closure、anc95/writely**——本文只在矩阵与 Tier 3 中引用结论，不重复。

本文相对 task-1 的**净增量**（12 个此前未在清单中的实质发现）：
1. **markrahq/markra** 986★ AGPL —— 最接近的成品（Lead 提供，本文补充手机端排除证据与 Web/PWA 架构证据）
2. **abligail/narralume** 128★ Apache-2.0 —— Web + 选区编辑 + 候选稿审批
3. **qnbs/WorldScript-Studio** 29★ MIT —— PWA + BYOK，最可 fork 的 MIT 底座
4. **EthanYoQ/Pagekin** 2981★ GPL —— 功能最全的桌面样板（原 AI-Novel-Writer）
5. **heider-x/vela** 594★ GPL —— 桌面 AI 小说 IDE
6. **Aerdelan/MirrorNovel** 449★ AGPL —— 唯一有移动端（uni-app APK）的
7. **Narcooo/inkos** 11518★ AGPL —— CLI Agent，排除
8. **umodoc/editor + Umo Editor Mobile** 1647★ MIT —— 桌面 + 触屏双编辑器底座
9. **julianavellaneda/manuhaven** 5★ —— 明确不做改写，排除记录
10. **genspark-ai/genoffice** 13155★ Apache —— 选区 AI 体验最佳但 Electron 桌面
11. **manuhaven/NoteGen/yank-note/Kun/Agentero** 等笔记类 —— 判定不贴合
12. **novel fork 普查结论**：1368 个 fork 中无任何 BYOK/移动端/多动作分支

> 本文搜索快照时间：2026-11-30。star/提交时间会漂移，引用时请以仓库当前状态为准。
