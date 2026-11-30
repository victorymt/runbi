# 移动端 Web AI 文本编辑器：编辑器内核 / AI 交互 / 上下文管理

> 任务：task-2（A/B/C 三部分）。产品标尺：纯 Web、手机上必须能用（触屏 + 中文输入法 + 软键盘 + 单栏）、长文档编辑、指定段落润色/续写/改写、用户自选上下文、BYOK（OpenAI 兼容 baseURL + Key，无服务端密钥）。
>
> 调研方法：官方文档 + GitHub issue/PR 逐条核对 + 社区实测帖 + **本机实测**（CORS 预检矩阵、中文 token 换算，见 §F）。所有版本号于 2026-11-30 从 npm registry 实时拉取。

---

## 0. 一页结论（TL;DR）

| 决策点 | 结论 | 一句话理由 |
|---|---|---|
| 编辑器内核 | **Tiptap v3（`@tiptap/react` 3.35.1，MIT 核心）**，退路 Lexical 0.53.0 | ProseMirror 的 schema 是「段落寻址 + 结构化改写 + decoration 预览」三件事的地基；MIT 免费；移动端 IME 坑有官方补丁可跟 |
| 文档挂载 | **不做整篇单编辑器**：每章一个独立 PM doc，只挂当前章；全文用虚拟列表只读 | 4 万汉字 ≈ 3.5 万 token 能塞进模型，但塞不进手机的 DOM/布局预算 |
| 手机主交互 | **「光标所在段落」为默认操作单位 + 底部 dock 动作条**，不做选区气泡、不做 ghost text | 手机上拖选文本极难；iPhone 没有 Tab 键，ghost text 无法接受；浮动气泡会和 iOS 原生编辑菜单打架 |
| 生成结果 | **decoration 临时预览 → 底部卡片「接受 / 拒绝 / 重试」→ 一次性 dispatch 落库** | 不污染文档、不产生 undo 噪音、流式不卡 |
| 润色保格式 | **段落级受限 HTML 片段**（白名单标签）→ `DOMParser.fromSchema().parse()`；进阶用**替换数组 JSON** + `prosemirror-changeset` 做逐条 diff | HTML 路径最省事；JSON patch 省 token 且能逐句接受（Tiptap 官方 Tiptap Edit 即此思路） |
| 续写防重复 | 三段式 prompt（前文尾 + 光标 + 后文头）+ 指令禁复述 + **接缝最长重叠裁切** + stop/复读截断 | 通用 chat 模型没有 FIM 训练，只能靠拼接 + 后处理 |
| 上下文 UX | **上下文卡（Context Cards）+ 段落勾选**为主，章节树勾选为辅，@ 引用不上手机 | 卡片可数、可算 token、可删；章节树适合长篇但手机点选成本高 |
| Token 预算 | 常驻三段色条 + 卡片级 token 标注；中文换算 **≈0.89 token/字**（实测） | 用户必须能预判「这次调用会花多少、会不会超」 |
| BYOK 传输 | **`ai` 7.0.185 + `@ai-sdk/openai-compatible` 3.0.97，不要用 `openai` npm SDK** | 实测：严格厂商只放行 `authorization,content-type`，OpenAI SDK 的 `X-Stainless-*` 头会让预检失败 |
| 最大的坑 | ①IME 组合期读文档会丢字 ②手机无 Tab / 原生菜单不可控 ③CORS 预检（见 §E） | 三条都会让「看起来能跑」的 Demo 在真机上直接废 |

---

## A. 编辑器内核选型

### A1 结论表

| 候选 | 版本 / License | 移动端可用性 | 长文档 | 结构化改写友好度 | 结论 |
|---|---|---|---|---|---|
| **Tiptap / ProseMirror** | `@tiptap/react` 3.35.1、`@tiptap/pm` 3.35.1；**MIT** | 中上：坑多但全部有已知解（§A3） | 中（需分章，§A5） | **最好**：schema + node attrs + decoration + changeset | **首选** |
| Lexical | `lexical` 0.53.0；MIT | 中：Meta 在真投入移动端，但 IME 补丁节奏快、回归多 | 中 | 好（NodeKey 稳定），但无 changeset 等价物，diff 要自建 | **备选**（若团队更熟 React、不想要 schema） |
| CodeMirror 6 | `@codemirror/view` 6.44.2；MIT | **最好**（纯文本，IME 最稳） | 好（虚拟化内建） | 差（纯文本 / Markdown 源码，无富文本语义） | 仅在「Markdown 源码模式」可接受时选 |
| BlockNote | `@blocknote/core` 0.57.0；**MPL-2.0**（`xl-*` 为 GPL/AGPL + 商业授权） | 中：v0.55 起移动工具栏转正，但仍有重叠菜单等 issue | 中下（block 数一多就重） | 中（block 模型不适合「段落 = 可寻址单元」的连续长文） | 不选：自带整套 UI，和我们的上下文 UX 抢控制权；包体大 |
| Milkdown | `@milkdown/kit` 7.23.1；MIT | 中下：有 Android 列表项冻结等移动端问题 | 中 | 中 | 不选：底层仍是 ProseMirror，多一层 Markdown 抽象无收益 |
| 原生 contenteditable | — | **差**：自己重造 IME/选区/撤销，等于把别人的坑重踩一遍 | 差 | 差 | 不选 |

### A2 为什么首选 Tiptap / ProseMirror（论证）

1. **我们的核心需求是「按段落寻址 + 按段落替换」，这正好是 schema 的强项。** ProseMirror 文档是带 schema 的树，`doc.descendants()` 能稳定枚举顶层节点；给 paragraph/heading 加 `attrs.id` 就有了稳定的段落标识，AI 上下文、patch、接受/拒绝全部基于 id 而不是易漂移的 offset。
2. **「预览不落库」有官方模式可抄。** Tiptap AI Toolkit 的 review UI 就是 **decoration-based suggestions**（临时、只对当前用户可见），并明确区分 `preview`（先给建议、用户接受才改文档）与 `review`（先改文档、可撤销）两种模式 —— 这正是我们要的语义（[Review changes](https://tiptap.dev/docs/ai/ai-toolkit/client/agents/review-changes.md)）。即使不买 Toolkit，这套「decoration 预览 + 一次性提交」的架构自己实现成本很低。
3. **diff 有现成轮子。** `prosemirror-changeset` 2.4.6（MIT）把一串 steps 归纳成 deleted/added 区间，正是「润色后逐句高亮 + 逐条接受」需要的；Marijn 在论坛里也直接推荐它来解决「位置漂移」问题（[discuss](https://discuss.prosemirror.net/t/just-wanna-know-will-this-work/8389/6)）。
4. **生态与中文可用性**：ProseMirror/Tiptap 是 2026 年富文本嵌入的事实标准之一（[对比文](https://agentpedia.codes/blog/best-rich-text-editors-2026) 把 ProseMirror 列为「从零做定制编辑器的唯一选择」，MIT 全开源）；中文社区 issue 量大，踩坑可搜。
5. **不买 Tiptap 付费件也完全能走**：核心 MIT，AI Toolkit / Tracked Changes 是付费 add-on（§A4）。

**代价（必须承认）**：
- 学习曲线陡（schema / transaction / plugin / decoration 四件套）；
- 移动端 IME 坑要靠自己守（§A3），Tiptap 只修了它自己那部分；
- 富文本编辑器的「整篇挂载」在手机上不可行，必须做分章架构（§A5）—— 这是额外的工程量。

### A3 手机端真实坑清单（逐条有证据）

#### A3.1 中文/日文 IME 组合事件（最致命）

| 现象 | 证据 |
|---|---|
| **组合期间读文档会读到「旧内容」**：ProseMirror 故意在 composition 进行中不把 contenteditable 的变更同步进 `state.doc`。用户拼音还没上屏时点「润色」或按发送，拿到的是缺字的文本 | okou PR #28045：「ProseMirror intentionally defers reading the contenteditable while a composition is in progress」，修法是提交前 flush DOM observer（[PR](https://github.com/okou-ai/okou/pull/28045)）；multica PR #5231：中文输入法下 `Mod-Enter` 提交，正文里看到的字**没有**进 `state.doc`，提交内容为空，修法是加 `editor.view.composing` 守卫（[PR](https://github.com/multica-ai/multica/pull/5231)） |
| **组合确认（Enter 上屏）会误触发送/快捷键** | assistant-ui：「Prevent Safari's IME confirmation Enter from sending messages in Lexical and Vue composers」（[release notes](https://newreleases.io/project/github/assistant-ui/assistant-ui/release/@assistant-ui%2Freact-lexical@0.2.17)） |
| **组合结束后格式被重置**（加粗/斜体丢失） | Tiptap #5733「Text Formatting Effects Reset After Input Confirmation with Japanese IME on Mobile Browsers (Safari & Chrome)」（[issue](https://github.com/ueberdosis/tiptap/issues/5733)） |
| **组合期间浮动菜单/气泡菜单位置错乱** | Tiptap PR #8189 / backport #8657「re-evaluate floating and bubble menus after IME composition ends」（[PR](https://github.com/ueberdosis/tiptap/pull/8189)） |
| **组合期间光标跳变**（带 color mark 的文本） | Tiptap PR #7899「prevent cursor jump during IME composition in colored text」（[PR](https://github.com/ueberdosis/tiptap/pull/7899)） |
| **中文组合 + 光标位置错乱** | ProseMirror 论坛「Cursor Position Issue During Chinese Text Composition」（[discuss](https://discuss.prosemirror.net/t/cursor-position-issue-during-chinese-text-composition/8503/2)） |
| **IME 与 inclusive=false 的 mark 边界产生多余字符** | ProseMirror 论坛（Marijn 复现并 patch，1.33.11）（[discuss](https://discuss.prosemirror.net/t/extra-unexpected-text-input-when-selection-end-is-touch-mark-which-inclusive-is-false-with-ime-mode/6603/10)） |
| **iOS Safari：组合中元素 value 被外部更新 → 卡死在组合态** | WebKit bug 255857（影响 iOS Safari，不影响 macOS）（[bug](https://bugs.webkit.org/show_bug.cgi?id=255857)） |
| **Android 上 atomic/nodeView 节点被组合输入「打散」** | ProseMirror 论坛：「we're using Tiptap; originally we tried their first-party plugin, but found that composition events on mobile played havoc with the atomic nodes」（[discuss](https://discuss.prosemirror.net/t/atomic-nodes-that-cant-be-edited-but-allow-cursor-placement/8035)） |
| **Android 键盘 Enter/Backspace 误判** | `prosemirror-view` 1.40.1 changelog：修复部分 Android 虚拟键盘下 Backspace 走了 Enter 分支（[changelog](https://app.unpkg.com/prosemirror-view@1.41.0/files/CHANGELOG.md)）；Tiptap PR #8812「Fix Enter losing text in React node views on older Android keyboards」（[PR](https://github.com/ueberdosis/tiptap/pull/8812)） |
| **CodeMirror 侧同类证据**（说明这不是某个库的问题，是移动端通病）：Samsung 键盘快速退格后浏览器不结束组合，CM 以为仍在组合，Enter 永久失效；Marijn 定位为 Chrome bug 并在 6.38.4 兜住（[discuss](https://discuss.codemirror.net/t/autocomplete-gets-stuck-and-permanently-breaks-enter-key-when-quickly-backspacing-on-android/9514/7)） |  |

> **工程结论（必做）**：
> 1. 所有「读文档 / 发请求 / 提交」的入口统一加 `if (view.composing) return;`（或 `editor.isComposing`），并在 `compositionend` 之后 `requestAnimationFrame` 再取一次。
> 2. 不要依赖 `event.isComposing` 做唯一判据（只在 keydown/keyup 可靠）；用「标志位 + 值比对」双保险（[参考](https://www.php.cn/faq/2626056.html)）。
> 3. **绝不在组合期间 dispatch 事务改文档**（尤其 AI 流式插入），否则可能触发上面的 WebKit 卡死。

#### A3.2 软键盘与视口

| 现象 | 证据 / 对策 |
|---|---|
| 软键盘弹出后布局抖动、工具栏跑到键盘后面 | BlockNote 官方文档明确建议 `<meta name="viewport" content="..., interactive-widget=resizes-content">`，让浏览器把页面排在键盘上方；**但 iOS 不支持这个 tag**，滚动仍会抖，官方建议改用「scroll container 布局」（[Getting Started / Mobile compatibility](https://www.blocknotejs.org/docs/getting-started.md)） |
| 手机上「底栏固定 + 输入框」必被键盘挡住（AI 聊天类应用最常见的坑） | keyboardpunk 的存在本身就是证据：「a `position: fixed` container pinned to `bottom: 0` with a focusable input inside it. iOS Safari hides the input behind the soft keyboard. Apple has not fixed this in 11 iOS major releases」（[README](https://app.unpkg.com/@radioart/keyboardpunk@0.1.0/files/README.md)） |
| Enter 之后新光标落在键盘后面（用户以为没反应，再按一次把列表项搞坏） | Lexical PR #8486「keep caret above the on-screen keyboard after Enter」（[PR](https://github.com/facebook/lexical/pull/8486)） |
| 移动端工具栏闪烁（每次 `visualViewport` 事件触发 React 重渲染） | BlockNote Discussion #2616 给了 CSS 变量 + VirtualKeyboard API 的免闪方案（[discussion](https://github.com/TypeCellOS/BlockNote/discussions/2616)） |
| 键盘弹起导致光标错位/消失（iOS 尤其明显，visualViewport 变化引发 reflow） | 中文实战总结（[CSDN](https://ask.csdn.net/questions/9051896)） |

> **对策（推荐组合）**：
> - 布局用 `100dvh` + `visualViewport` 监听，**不要用 `100vh`**；
> - 键盘高度用 `window.visualViewport.height` 反推，给底部 dock 加 `padding-bottom`；
> - 输入区/操作条放**同一个 scroll container 内**，避免 `position: fixed`；
> - 若要更稳，可选用 `navigator.virtualKeyboard.overlaysContent = true`（Chromium 系有效，iOS 无效）——所以 iOS 仍要留 fallback。

#### A3.3 触摸选择句柄与原生编辑菜单

| 现象 | 证据 |
|---|---|
| iOS 原生「拷贝/查询/翻译」菜单和自定义浮动工具栏**必然重叠**，且位置不可控 | ProseMirror 老 issue「Tooltip inline menu fights with iOS selection menu」（[issue](https://github.com/ProseMirror/prosemirror/issues/7)）；**Linear 工程师原话**：「you can definitely get into situations where the iOS menu overlaps our menu. But when there's space the iOS menu will render under the selection, and our menu always renders above the selection so most of the time there's no conflict」（[discuss](https://discuss.prosemirror.net/t/how-is-linear-controlling-ios-edit-menu-in-safari/4639)）—— 意思是：**只能靠「渲染在选区上方」降低冲突概率，无法消除** |
| 手机上「浮动选区气泡」应改为「底部固定 dock」 | yepanywhere 的 gap 记录直接给了结论：on a coarse pointer, dock the cluster for every root（[doc](https://raw.githubusercontent.com/kzahel/yepanywhere/refs/heads/main/gaps/mobile-selection-bubbles-collide-with-native-toolbar.md)） |
| 手机端「格式化工具栏」本身就是难题：跑到屏幕外、两个菜单重叠、下拉被键盘挡住 | BlockNote #938「Format toolbar goes offscreen on mobile」、#2122「iOS Safari: On text selection two overlapping menus」、#3378「dropdown opens below the toolbar, behind the on-screen keyboard」、#3259「toolbar stuck after a tap on iOS Safari's address bar」（[#938](https://github.com/TypeCellOS/BlockNote/issues/938)、[#2122](https://github.com/TypeCellOS/BlockNote/issues/2122)、[#3378](https://github.com/TypeCellOS/BlockNote/issues/3378)） |
| 连「拖拽」这种基础交互在手机上都不工作 | BlockNote #1693「Dragging doesn't work on mobile」（[issue](https://github.com/TypeCellOS/BlockNote/issues/1693)） |
| 移动端 Safari 整体可用性曾是「unusable」级别 | BlockNote #238「Unusable on mobile Safari (iOS 16.4)」（[issue](https://github.com/TypeCellOS/BlockNote/issues/238)）；到 v0.55.0 才把移动格式化工具栏从 experimental 转为 supported（[release](https://newreleases.io/project/github/TypeCellOS/BlockNote/release/v0.55.0)） |

> **工程结论**：手机上**不要**把主交互寄托在「选中文本 → 浮动气泡」上。见 §B7 的替代方案（光标所在段落 + 底部 dock）。

#### A3.4 长文档性能

| 现象 | 数据/证据 |
|---|---|
| **真正的瓶颈常是 Markdown 解析，不是 ProseMirror 本身** | 533KB 纯文本用 `marked` 解析 **61.8s**，而随后的 `setContent` 只用了 **40ms**（[commit](https://github.com/multica-ai/multica/commit/25104d18557479726a7c32acda250ecaa94e34a2)） |
| 1MiB Markdown 打开直接冻结标签页数分钟 | `@tiptap/markdown` 的 tokenizer 是 O(blocks × lines)：3.2s@512KiB → 分钟级@1MiB（[PR](https://github.com/omnigent-ai/omnigent/pull/10376)） |
| 每次按键都做全量序列化 → 卡顿 | 每次 keystroke 三次 markdown parse ≈ 670ms 主线程阻塞（[frappe/wiki spec](https://github.com/frappe/wiki/blob/8ee7d7e2435656773acff265d1ed904983c40520/specs/editor_typing_performance.md)）；ProseMirror INP 优化记录：272ms→120ms，76% 是 Input Delay，根因是「debounce 每次都新建 timer 导致 300KB 序列化反复跑」（[zenn](https://zenn.dev/zesptra/articles/50191d93321c40)） |
| 大量 decoration 一次性渲染会卡 | 3 万字符文档、几百个 decoration 就会在输入时明显卡顿（[discuss](https://discuss.prosemirror.net/t/responsivness-improvements-for-rendering-of-a-large-set-of-decorations/8834)） |
| 「整本书塞进 contenteditable」连 Firefox 桌面都慢 | React ProseMirror 作者：把 Moby Dick 放进纯 contenteditable 就慢（[post](https://smoores.dev/post/making_react_prosemirror_really_really_fast/)） |
| Tiptap 官方处理超大文档的方式就是**分块** | 官方 AI agent 默认按 ~32,000 字符切 chunk，逐块读（[docs](https://tiptap.dev/docs/ai/deprecated/agent/features/large-documents.md)） |

> **工程结论**：见 §A5。

### A4 授权与收费（核实到 2026-11-30）

| 包 / 产品 | License | 收费情况 |
|---|---|---|
| `@tiptap/core`、`@tiptap/react`、`@tiptap/pm`、`@tiptap/starter-kit`（3.35.1） | **MIT** | 免费，含 70+ 扩展（官方：「Our core is MIT-licensed… free forever」） |
| Tiptap **AI Toolkit** | 商业 add-on | **收费**。官方 pricing 页把 AI Toolkit 列为 Paid Add-on（页面曾标 +$249/mo；`pricing.md` 版本写「Pricing is custom; contact sales」），客户端包在**私有 npm registry**，需购买后配置 token（[AI Toolkit client 概览](https://tiptap.dev/docs/ai/ai-toolkit/client/overview.md)、[pricing](https://tiptap.dev/pricing.md)） |
| Tiptap **Tracked Changes** | 商业 add-on，单独售卖 | 收费（同上） |
| Tiptap 云文档/协作 | 订阅 | Start $49–59/mo、Team $149–179/mo、Business $999–1199/mo（我们**不需要**，文档存本地/自己的 DB 不计入） |
| `@blocknote/core` 0.57.0 | **MPL-2.0** | 免费 |
| `@blocknote/xl-ai` 0.57.0 | **GPL-3.0 OR PROPRIETARY** | copyleft：闭源产品用必须买 Business（$195/mo 起）（[AI 文档](https://www.blocknotejs.org/docs/features/ai)） |
| `lexical` / `@lexical/*` 0.53.0 | MIT | 免费 |
| `@codemirror/*` 6.44.2 | MIT | 免费 |
| `prosemirror-*`（view 1.44.0 / changeset 2.4.6 / tables 1.8.5） | MIT | 免费 |
| `@milkdown/kit` 7.23.1 | MIT | 免费 |

> **免费替代结论**：我们**不需要**买 AI Toolkit。需要的三件事都能自己用 MIT 件拼出来：
> ① 结构化读文档 → `doc.descendants()` 自己序列化成紧凑格式；
> ② patch 应用 → `tr.replaceWith` + node attrs；
> ③ diff 高亮 → `prosemirror-changeset` 2.4.6 + `Decoration.inline`。
> Tiptap 官方也承认「Tiptap Edit 格式能省最多 95% token」——这恰恰说明**这个格式很简单，值得自己实现**（[concepts](https://tiptap.dev/docs/ai/ai-toolkit/client/advanced-guides/concepts.md)）。

### A5 长文档架构：单章编辑器 + 全文虚拟列表（关键决策）

**问题**：整篇 4 万字 = 数百个段落节点常驻 contenteditable。手机上要同时承担：布局、滚动、IME 期间的 DOM 回读、装饰渲染。A3.4 的证据表明这条路会碎。

**方案（推荐）**：

```
存储层：Project { chapters: Chapter[] }
Chapter { id, title, doc: ProseMirror JSON, order }
        └─ doc 内每个 paragraph/heading 带 attrs.id（稳定段落 ID）
编辑层：编辑器实例只挂载「当前章」的 doc（切章时 EditorState 缓存复用，不重解析）
阅读层：全文视图 = @tanstack/react-virtual 虚拟列表，只读渲染纯文本/轻量 DOM
AI 层：上下文选择器面向「章 + 段落 ID」，与编辑器实例解耦
```

**代价**：
- 跨章搜索/替换、跨章拖拽需要额外实现（MVP 可只做「当前章内」+「全文只读搜索」）；
- 全文虚拟列表里的「滚动到某段」需要 mapping（chapterId + blockId → 滚动位置）；
- 段落 ID 必须在粘贴/拆分段落时维护（`appendTransaction` 里补 id）。

**为什么值得**：它同时解决三件事 —— 手机性能、段落寻址、AI 上下文粒度。而且**不需要向量检索**：实测 4 万汉字仅 ≈3.55 万 token（§F2），10 万字 ≈8.9 万 token，128k 上下文模型可以整篇塞入。「几万字长文」这个量级下，结构化选择 > 语义检索。

---

## B. AI 交互模式

### B1 结论表

| 形态 | 桌面 | **手机** | 判定 |
|---|---|---|---|
| ghost text 行内续写（Cursor/Tab 式） | 可用 | **不可用** | ❌ 主交互 |
| 选中后浮动菜单（BubbleMenu） | 可用 | **不可靠** | ⚠️ 桌面保留，手机降级为 dock |
| 底部 dock 动作条 + 光标段落 | 可用 | **最稳** | ✅ 主交互 |
| 侧栏 / 底部面板对话（Chat） | 可用 | 可用（bottom sheet） | ✅ 作为「自定义指令 / 重写整章」的补充 |

### B2 三种形态在手机上的可用性判定（论证）

**① ghost text —— 手机不可用，四个独立理由**

1. **没有接受键**：iPhone 键盘没有 Tab。真实案例：oh-my-pi 的作者说「I use omp from Tern on my phone, and the iPhone keyboard has no Tab key, so I couldn't accept a composer prediction there」，最后加了显式 Accept 按钮（[PR #17810](https://github.com/can1357/oh-my-pi/pull/17810)）。
2. **视觉通道已被系统占用**：iOS 26 的 inline predictive text 就是「灰色行内文字」，和 ghost text 抢同一个位置，用户会分不清哪段是系统的、哪段是 AI 的（[iOS 26 说明](https://www.macobserver.com/tips/how-to/disable-iphone-inline-predictive-text-in-ios-26/)）。
3. **触发时机不可控**：手机上「停顿」不等于「想要续写」，中文输入法候选条还会吃掉空间。
4. **业界反例**：Lex 明确把「不在你脸上弹 autocomplete」当卖点 —— 「never running in your face with autocomplete suggestions the way Notion AI and Google Docs' Help me write button do」（[评测](https://www.aiqora.io/tools/lex)）；Lex 的做法是打 `+++` 触发续写（[评测](https://aitoolscoop.com/tool/lex/)）。**「显式触发」比「猜测」更适合移动端写作。**

> 结论：ghost text 只在桌面 + 外接键盘场景做增强，不进 MVP。

**② 浮动菜单 —— 手机不可靠（但可降级）**

- 证据见 §A3.3：iOS 原生编辑菜单与自定义气泡必然有重叠概率，Linear 也只能「尽量渲染在选区上方」；BlockNote 为此专门做了一套 experimental→supported 的移动工具栏，仍有 #3378（下拉被键盘挡住）这类未修完的 issue。
- **降级策略**：桌面用 `@tiptap/react/menus` 的 `BubbleMenu`；手机上**同一个组件树切换为底部 dock**（BlockNote 也是这个思路：「On touch devices… it appears above the keyboard instead」）。

**③ 底部 dock + 光标段落 —— 手机最优**

核心洞察：**手机上「选中一段文字」比「把光标放进一段文字」难得多**。
- 拖选需要长按 + 拖动两个句柄，中文长段落很容易选歪；
- 而「点一下段落」是零学习成本的。

所以默认操作单位 = **光标所在的顶层段落**（用 `$from.parent` / 最近的顶层节点），dock 上直接给「润色 / 续写 / 改写 / 加入上下文」，用户不需要选区。
需要多段时，再进入「段落勾选模式」（长按段落 → 出现复选框 → 多选）。

### B3 流式「预览 → 接受 / 拒绝 / 重试」的实现架构

**结论：生成内容绝不直接写进 `state.doc`，全程走 decoration；接受时才一次性 dispatch。**

```
用户点「润色此段」
  → 快照 { from, to, originalDoc: Slice, originalText }
  → 请求流式 API
  → 每个 chunk：
       累积到 buffer（不 dispatch）
       requestAnimationFrame 节流（≥16ms 或 ≥N 字符才更新一次）
       更新「预览插件」的 state → 重建 widget/inline decoration
  → 用户点「接受」：一次 dispatch tr.replaceWith(from, to, parse(previewText))
  → 用户点「拒绝」：清空预览插件 state（文档从未被改过，无需 undo）
  → 用户点「重试」：丢弃 buffer，用原快照 + 同一 prompt 重发（可换 temperature）
```

**为什么必须这样**（证据）：
- Tiptap 官方就是这个架构：AI Toolkit suggestions 是 **decoration-based、ephemeral、只对当前用户可见**；`preview` 模式「does not modify the document and generates suggestions in preview mode. The document is edited only if the user accepts」（[docs](https://tiptap.dev/docs/ai/ai-toolkit/client/agents/review-changes.md)）。
- 反向教材：Notion AI 在手机上有过「直接改了页面、没有先给预览」的体验问题，用户被建议「改完一定回头检查」（[体验文](https://www.17gw.com/archiver/tid-9472.html)）—— 移动端误触概率高，**默认必须 preview**。
- 逐 token dispatch 会把 transaction 数量放大 10–100 倍，叠加 A3.4 的 decoration 渲染成本，手机必卡。官方 API 也给了 `onChunkInserted` 这类钩子让你自己控制节奏（[Edit the document](https://tiptap.dev/docs/ai/ai-toolkit/client/api-reference/edit-the-document.md)）。

**手机 UI 形态**（关键）：
- 预览区 = 段落下方的**浅色卡片**（不是行内灰字，避免和 IME 候选/系统预测打架）；
- 卡片底部固定三个按钮：`接受`（主）/ `拒绝` / `重试`（+「编辑后再接受」= 把预览转成普通可编辑文本）；
- 卡片在键盘上方、dock 上方，随 `visualViewport` 移动；
- **组合输入期间禁用按钮**（§A3.1）。

**逐句接受（进阶）**：Notion AI 的成熟形态是「AI 输出新版本后，可逐句比对，点某一句右侧的 Replace 单独应用，或点整体 ✓ 全部替换」（[教程](https://m.php.cn/faq/1897809.html)）。我们可用 `prosemirror-changeset` 把「原文 vs 预览文本」的差异拆成区间，逐区间给 ✓/✗。

### B4 在 ProseMirror 里做 diff / patch 高亮

**三种可选实现，按成本排序**：

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| **A. 文本级 diff + 双段对照**（MVP 推荐） | 原文段落 vs 预览文本各渲染一遍，用 `diff` 9.0.0（jsdiff, BSD-3）算字符级差异，用两个只读 `<p>` 对照展示（删除线/高亮） | 实现 1 天；不碰 PM 内部 | 不是「原位」显示 |
| **B. changeset + decoration**（进阶） | 把「原文 doc → 预览 doc」的 steps 喂给 `ChangeSet`，`simplifyChanges` 得到区间，再映射回当前 doc 位置用 `Decoration.inline` 染色 | 原位高亮、可逐区间接受、位置漂移自动处理 | 需要维护 step 映射；`changeset` 的 from/to 是**相对初始文档**的，必须再 map |
| **C. 直接改文档 + 记录 inverse steps** | 先应用再给「撤销式建议」 | 交互最简单 | 失败/重试时脏数据风险高；手机上误触代价大 |

> Marijn 对「位置漂移」的官方答复就是「this is pretty much what prosemirror-changeset is trying to solve. It tracks changes and updates them as new changes come in」（[discuss](https://discuss.prosemirror.net/t/just-wanna-know-will-this-work/8389/6)）。

**结构化改写（patch）——比「输出全文」省一个数量级**：

```ts
// 让模型输出的不是「新全文」，而是替换指令数组
type Patch = { op: 'replace'; blockId: string; html: string }[]
            | { op: 'insert_after'; blockId: string; html: string }[]
// 客户端：逐条校验 blockId 存在 → DOMParser 解析 html → 检查 schema 合法性 → dispatch
```

- Tiptap 官方的 **Tiptap Edit** 就是这个思路：「allows AI to edit the document efficiently and accurately… small, precise edits fast, without replacing the whole document. It enables a reduction in token usage of up to 95%」（[concepts](https://tiptap.dev/docs/ai/ai-toolkit/client/advanced-guides/concepts.md)）。
- 好处不只是省 token：**patch 天然可逐条接受/拒绝**，且不会因为模型「顺手改了几个字」污染整段。

### B5 「保留格式的润色」怎么做

问题本质：模型返回纯文本 → 加粗/标题/列表全丢；返回 HTML → 可能带 schema 不认识的标签或属性。

| 做法 | 说明 | 评价 |
|---|---|---|
| **① 受限 HTML 片段**（MVP 推荐） | prompt 里给出「只允许 `<strong> <em> <h2> <h3> <ul> <ol> <li> <blockquote>`」，返回后用 `DOMParser.fromSchema(schema).parse(div)` 解析，解析失败降级纯文本 | 最省事；schema 天然做白名单；Tiptap 自己的 suggestion 就是用 HTML 内容（[migration doc](https://tiptap.dev/docs/ai/ai-toolkit/client/advanced-guides/migration-guides/ai-suggestion.md)） |
| **② 段落级 JSON（PM JSON）** | 让模型直接输出 `{type:'paragraph', content:[{type:'text', marks:[{type:'bold'}]}]}` | 精确，但 token 成本高、模型易写错结构 |
| **③ 替换数组 / patch** | `[{find, replace}]` 或 blockId + 片段 | token 最省、可逐条审阅（§B4）；需要模型稳定输出 JSON（用 `response_format: json_object` 或 json schema，但 BYOK 厂商支持度不一，要有 fallback 解析） |
| **④ 双通道：结构由本地保留** | 只让模型输出纯文本，本地用「原文 mark 区间 → 按句对齐映射」回贴格式 | 对齐算法复杂、中文断句不稳，不建议 |

**必做的清洗**：
- 解析前用 `DOMParser` 前先剥掉 `<script>` / `on*` 属性 / 内联 `style`；
- 解析后遍历 `doc.descendants()` 校验节点类型都在 schema 内；
- 保留原文的 `attrs.id`（替换时把新段落的 id 设为原段落的 id，否则上下文卡会断链）。

### B6 续写如何避免重复已写内容

**先破除一个误区**：FIM（fill-in-the-middle）不是万能钥匙。
- 只有**专门用 FIM 训练过**的模型才吃 `<fim_prefix>/<fim_suffix>/<fim_middle>` 这类特殊 token；通用 chat 模型（BYOK 场景下大部分）没有这些 token。DeepSeek 官方有 FIM 端点，但只在 `https://api.deepseek.com/beta` 且仅支持自家模型（[FIM API](https://api-docs.deepseek.com/api/create-completion/)）——**BYOK 产品不能假设它存在**。
- 所以通用做法是：**自然语言填空 + 前后文拼接 + 后处理去重**（Continue 的 autocomplete 模板也是这么分层的：有 FIM 训练走特殊 token，没有就走 hole-filler 模板，见 [AutocompleteTemplate.ts](https://github.com/continuedev/continue/blob/main/core/autocomplete/templating/AutocompleteTemplate.ts)）。

**推荐的四层防线**：

| 层 | 做法 | 证据/来源 |
|---|---|---|
| ① 上下文拼接 | `[前文尾部 ~2000 字]` + `【在此续写】` + `[后文头部 ~500 字]`（后文用「以下内容已存在，不要重复」包裹） | Sudowrite Write 会回读最多 20,000 词前文 + Story Bible（[官方](https://feedback.sudowrite.com/en/help/articles/8378195-write)） |
| ② 指令约束 | 系统提示明确：`YOUR ENTIRE RESPONSE MUST CONSIST SOLELY OF THE NEWLY GENERATED TEXT THAT CONTINUES FROM THE INPUT. DO NOT REPEAT THE USER'S TEXT.` | 生产 prompt 实例（[ProseFlow 数据集](https://huggingface.co/datasets/LSXPrime/ProseFlow-Actions-v1/commit/d8f1b8aded21786bf1db9d10618d1c9102ee0fea.diff?file=train.json)） |
| ③ **接缝去重**（最关键，纯客户端） | 生成结果的开头与前文末尾做**最长公共重叠**比对，重叠部分裁掉再插入 | 中文长篇生产实现：`continuation.py` 里「接缝去重要拿它跟上文末尾比最长重叠，比完才能确定哪几个字是不该显示的重复」（[code](https://github.com/jiangchuangege/xiaojiao-harness/blob/main/core/continuation.py)） |
| ④ 复读检测 + 截断回退 | 检测连续 n-gram 重复 / 整句复读 → 立刻停止读流，**回退到最近句号**再落库（保证不出现半句） | 同上；学术侧对应 DRY（penalize 会把当前后缀延成「上文已出现的连续片段」的 token，[HF papers](https://huggingface.co/papers?q=Sequence%20breakers)）——但 BYOK 拿不到 logits，只能用后处理等价实现 |
| ⑤ stop 序列 | 用 `stop: ["\n\n\n"]` 或自定义分隔符；配合 `max_tokens` 控制单次续写长度（手机上「一次一小段」比「一次一章」体验好） | OpenAI 兼容协议通用字段；DeepSeek FIM 也支持最多 16 个 stop（[docs](https://api-docs.deepseek.com/api/create-completion/)） |

**额外技巧（成本优化）**：DeepSeek 有前缀缓存（上下文硬盘缓存），**相同前缀的请求会命中缓存**（[docs](https://api-docs.deepseek.com/zh-cn/guides/kv_cache/)）。所以 prompt 组装顺序应固定为「系统提示 → 上下文卡（固定顺序）→ 前文 → 待处理段落」，把易变内容放最后，能让多轮操作持续命中缓存。

### B7 触发方式：手机主流程（推荐形态）

```
① 用户点进某段落（光标落点）
     ↓
② 底部 dock 自动切换为「段落操作条」：
   [润色] [续写] [改写] [加入上下文] [⋯更多]
     ↓
③ 点「润色」→ 底部弹出参数 sheet（语气/长度/保留格式开关）
     ↓
④ 生成 → 段落下方出现预览卡（流式）→ [接受][拒绝][重试]
```

要点：
- **「当前段落」高亮**：给光标所在顶层节点加一条左侧色条（`Decoration.node`），让用户知道 AI 要动哪里 —— 手机上尤其重要，避免改错段。
- **不弹键盘**：点 dock 按钮不聚焦输入框，避免键盘弹起把 dock 顶走。
- **一次只处理一段**：多段批量润色放到「章节操作」里，避免手机上长时间等待。
- 「改写」与「润色」的区别在 UI 上要显式：润色 = 保持结构与长度（输出 patch）；改写 = 可改变表达结构（输出新段落）。

---

## C. 上下文管理 UX

### C1 对标表

| 产品 | 上下文控制方式 | 值得抄的 | 手机适配问题 |
|---|---|---|---|
| **Notion AI / Agent** | 默认取当前页面；**选中特定 block 就聚焦这些 block**；可点输入框上方 `@` 追加页面/人；可勾选「所有信息源」 | 「默认上下文 = 当前页」的心智模型；@ 引用 | 手机上长按选 block + 拖选择柄成本高；@ 面板在窄屏是二级抽屉 |
| **Sudowrite** | Story Bible（Characters / Worldbuilding / Style / Outline）+ Write 自动回读前 20,000 词 | 「上下文 = 可编辑的资料库 + 自动回读」两层结构 | 官方宣称手机 App 与桌面是同一套 Story Bible（[blog](https://sudowrite.com/blog/sudowrite-mobile-writing/)），说明「资料库」形态能上手机 |
| **Lex** | 选中段落 → Ask Lex；`+++` 触发续写；版本对比 | 「显式触发标记」（`+++`）替代 autocomplete；版本对比解决「改坏了回不去」 | 纯 Web + 移动网页可用（[产品页](https://topxai.cn/ai/lex)） |
| **NovelCrafter Codex** | Codex = 角色/地点/设定的 wiki，**按正文里出现的词自动挂载**相关条目；custom details 可设「对 AI 不可见」；prompt preview 能看到实际发了什么 | ①「自动挂载 + 可手动覆盖」②**prompt preview**（用户能看见 token 花在哪）③ 条目标注「不给 AI 看」 | 树形 Codex 在手机上偏重，官方更偏桌面 |
| **SillyTavern World Info** | 关键词触发注入；`scan depth` 控制扫多少条最近消息；**token budget 上限**；constant 条目常驻；递归触发 | 「**token 预算上限**」这个机制：超了就按优先级砍（[docs](https://docs.sillytavern.app/usage/core-concepts/worldinfo/)） | 配置项极多，手机几乎不可用；但「预算上限」思想要抄 |
| **AI_NovelGenerator** | 章节生成前拼「设定 + 前文 + 伏笔状态」；状态追踪 + 向量检索做长程一致性 | 「状态追踪（角色/伏笔）」作为独立上下文源 | 桌面工具，无移动端 |

**从对标里提炼的 5 条设计原则**：
1. **默认上下文要「几乎免费」**：打开文档 → 当前章已自动在上下文里（Notion「默认当前页」、Sudowrite「自动回读」）。
2. **用户加的上下文必须「可见、可数、可删」**（SillyTavern 的 token budget + NovelCrafter 的 prompt preview）。
3. **自动挂载 + 手动覆盖**（NovelCrafter Codex）：自动命中的条目也要显示成可取消的 chip。
4. **显式触发优于猜测**（Lex `+++`）。
5. **上下文是「资料」不是「聊天记录」**：写作场景里用户要的是「这次用哪几段」，不是「对话历史」。

### C2 三个手机可落地的方案 + 比较

#### 方案 1（推荐）：上下文卡 Context Cards + 段落勾选

```
底部常驻「上下文条」： [● 当前章 3.2k] [● 第2章 5.1k] [+ 笔记] [ 12.4k / 128k ]
点开 → 全屏 sheet（手机上比侧栏好）：
  ┌ 已选上下文（按注入顺序） ─────────────┐
  │ ⋮⋮ 当前章「第三章 雨夜」      3,180 tok │
  │ ⋮⋮ 上一章「第二章 归途」      4,900 tok │
  │ ⋮⋮ 笔记「林舟的性格设定」       320 tok │
  └───────────────────────────────┘
  ┌ 可添加 ──────────────────────────┐
  │ [章节树 ▸]  [搜索段落]  [新建笔记]     │
  └───────────────────────────────┘
```

- **段落勾选**：长按段落 → 出现复选框（进入多选模式）→ 底部「加入上下文（3 段 · 860 tok）」。
- **卡片 = 一段可复用的引用**：可以是「某章」「某几段」「一条手写笔记」。
- 卡片支持**拖动排序**（手机上用长按拖拽，或提供「上移/下移」按钮 —— 更稳）。
- 卡片显示 token 数（§C3），可单张删除。

#### 方案 2：章节树勾选

```
[目录] 抽屉：
  ☑ 第一章 ............ 4.2k
  ☑ 第二章 ............ 5.0k
  ☐ 第三章（当前） ..... 3.2k
    ☐ 3.1 雨夜
    ☐ 3.2 电话
  [仅选当前章] [选当前+上一章] [选全部]
```

- 适合「整章作为上下文」的长篇写作。
- 手机问题：树形嵌套点击目标小；深层展开后要滚很久。
- **优化**：只做**两层**（章 → 段落组），并给 3 个一键预设（当前章 / 当前+上一章 / 前 3 章摘要）。

#### 方案 3：标签化「上下文卡」（独立资料库，@ 引用）

- 类似 NovelCrafter Codex / SillyTavern World Info：建「角色卡/设定卡/风格卡」，正文出现关键词时自动挂载。
- 优点：一次建库，长期复用；长篇一致性最好。
- 手机问题：**建库是重活**（打字多）；@ 引用在手机上打字成本高。
- **定位**：MVP 不做自动挂载；只做「手动建的笔记卡」，@ 入口改成「点 chip 插入」。

#### 比较表

| 维度 | ① 上下文卡 + 段落勾选 | ② 章节树勾选 | ③ 标签化上下文卡（Codex 式） |
|---|---|---|---|
| 手机操作成本 | **低**（长按 → 勾选 → 底部按钮） | 中（树形点击 + 滚动） | 高（建库要打字） |
| 粒度控制 | **高**（到段落） | 中（到章/段组） | 中（到条目） |
| token 可预期性 | **高**（每张卡有数） | 高 | 中（自动挂载数量不定） |
| 首次使用门槛 | **低**（默认已带当前章） | 低 | 高（要先建库） |
| 长篇一致性收益 | 中 | 中 | **高** |
| 实现成本 | 中 | 低 | 高 |
| **结论** | **MVP 主方案** | 作为方案 1 的「添加来源」之一 | V2 |

> **最终推荐**：**方案 1 为骨架，方案 2 作为它的「章节树选择器」入口，方案 3 留到 V2**。三者不是互斥的，而是「选择器入口」不同 —— 手机上一律收敛到「上下文条 + sheet」这一个表面。

### C3 Token 预算提示怎么做

**先有可信的换算（本机实测，见 §F2）**：

| 内容 | 实测 chars/token | 换算 |
|---|---|---|
| 中文散文（o200k_base） | **1.13** | **≈ 0.89 token / 汉字** |
| 英文 | 4.51 | ≈ 0.22 token / 字符 |
| 带 Markdown 标记的中文 | 1.35 | 标记字符额外吃 token（约 +20%） |

| 篇幅 | 估算 token |
|---|---|
| 1 万字 | ≈ 8.9k |
| 4 万字 | ≈ 35.5k |
| 10 万字 | ≈ 89k |
| 20 万字 | ≈ 178k |

**实现**：
- 计数用 `gpt-tokenizer` **4.1.2**（MIT，浏览器可用，按需加载对应编码）；**不要用 `js-tiktoken`**（包解压 22MB，手机上加载不可接受）。
- 精度策略：**超过 2000 字的块用「字符数 × 系数」估算**，短块（段落、指令）才真正 tokenize —— 手机上没必要为了精确而卡住主线程。系数按语言取（中文 0.89 / 英文 0.22），可在设置里按模型微调。
- **分模型校准**：不同厂商 tokenizer 差异可达 ±15%，UI 上写「≈」并留 10% 余量。

**UI（三段式预算条）**：

```
┌───────────────────────────────────────────┐
│ 上下文  ████████░░░░░░░░  12.4k            │  ← 已选上下文卡
│ 系统+指令 ██░░░░░░░░░░░░░░   1.1k          │  ← 固定开销
│ 输出预留 ████░░░░░░░░░░░░   4.0k           │  ← max_tokens
│ ─────────────────────────────────────────  │
│ 合计 17.5k / 128k（13%）  [超限? 否]        │
└───────────────────────────────────────────┘
```

- **超限时**：预算条变红 + 顶部提示「超出 3.2k，建议移除最早的卡片」+ 一键「按 token 从大到小裁剪」/「裁剪到 80%」。
- **卡片级标注**：每张上下文卡右侧显示 `3,180 tok`，让用户自己判断该删谁。
- **模型切换即刷新**：BYOK 用户可能填任意模型，`context_window` 让用户手填（默认 32k/128k 两档），预算条按它算。
- **「本次调用预览」**（抄 NovelCrafter 的 prompt preview）：一个可折叠面板，显示「实际发送的 4 个块 + 各自 token」，是排查「为什么这次答得怪」的唯一手段（NovelCrafter 官方也是这么建议的：[high-ai-costs](https://www.novelcrafter.com/help/faq/ai-and-prompting/high-ai-costs)）。

---

## D. 推荐组合（MVP 技术栈 + 交互形态）

### D1 技术栈（包名 + 版本，2026-11-30 实测最新）

| 层 | 选型 | 版本 | License | 说明 |
|---|---|---|---|---|
| 框架 | `react` + `react-dom` | 19.3.1 | MIT | |
| 构建 | `vite` | 8.4.0 | MIT | 纯静态部署，符合「纯 Web、无服务端」 |
| 语言 | TypeScript | 5.x/6.x | Apache-2.0 | |
| 编辑器 | `@tiptap/react` | **3.35.1** | MIT | 必须与 core/pm 同版本 |
| | `@tiptap/core` | 3.35.1 | MIT | |
| | `@tiptap/pm` | 3.35.1 | MIT | ProseMirror 全家桶入口 |
| | `@tiptap/starter-kit` | 3.35.1 | MIT | 只启用 paragraph/heading/bold/italic/bulletList/orderedList/blockquote/history |
| | `@tiptap/extension-bubble-menu` | 3.35.1 | MIT | **仅桌面**；手机走自研 dock（v3 入口在 `@tiptap/react/menus`） |
| diff | `prosemirror-changeset` | **2.4.6** | MIT | 逐句 diff / 逐条接受 |
| | `diff`（jsdiff） | 9.0.0 | BSD-3 | MVP 文本对照更简单 |
| AI 传输 | `ai`（Vercel AI SDK） | **7.0.185** | Apache-2.0 | `streamText` 统一流式 |
| | `@ai-sdk/openai-compatible` | **3.0.97** | Apache-2.0 | BYOK：用户填 baseURL + apiKey + model |
| ❌ 不用 | `openai`（官方 SDK） | — | — | 会附带 `X-Stainless-*` 头，严格厂商预检直接失败（§F1） |
| token | `gpt-tokenizer` | 4.1.2 | MIT | 短文本精确计数；长文本用系数估算 |
| 状态 | `zustand` | 5.1.0 | MIT | |
| 持久化 | `idb-keyval` | 6.3.0 | Apache-2.0 | IndexedDB 存文档；API Key 用 WebCrypto AES-GCM 加密后存（密码派生密钥） |
| 长文只读 | `@tanstack/react-virtual` | 3.14.29 | MIT | 全文虚拟列表 |
| 表格（可选） | `prosemirror-tables` | 1.8.5 | MIT | 小说场景可后置 |
| **不引入** | `yjs` / `y-prosemirror` | — | — | 单用户 MVP 不需要 CRDT；协同后置（引入会显著增加复杂度与包体） |

**依赖总量控制**：Tiptap 只装 starter-kit 的必需项，关掉不需要的扩展；不做 SSR；首屏目标 < 300KB gzip（编辑器相关是主要开销）。

### D2 交互形态（手机主流程，逐屏）

| 屏 | 内容 | 关键约束 |
|---|---|---|
| ① 文档列表 | 项目卡片 + 「导入长文」 | 导入走分章切分（按标题层级 / 空行），**不要一次解析整篇 Markdown**（§A3.4） |
| ② 编辑（单栏） | 顶部：章名 + 进度；中部：当前章编辑器；底部：dock | dock 常驻「段落操作条」；键盘弹起时 dock 上移（visualViewport） |
| ③ 段落操作 sheet | 润色 / 续写 / 改写 参数（语气、长度、保留格式、用哪套上下文） | 全屏 sheet，键盘不自动弹 |
| ④ 生成预览卡 | 流式文本 + 接受/拒绝/重试 | decoration 预览，不落库；组合输入期间禁用 |
| ⑤ 上下文 sheet | 已选卡片列表（可删/可排序）+ 添加（章节树/段落勾选/笔记）+ 三段式预算条 | 手机全屏 sheet，不是侧栏 |
| ⑥ 设置 | baseURL / apiKey / model / context_window / 「连接自检」按钮 | 自检要能区分：网络不可达 / CORS 被拒 / 401 Key 错 / 模型名错 |

### D3 数据模型（关键字段）

```ts
type Project = { id: string; title: string; chapters: Chapter[]; cards: ContextCard[] };
type Chapter = { id: string; title: string; order: number; doc: PMJSON };
type ContextCard =
  | { kind: 'chapter'; chapterId: string }
  | { kind: 'blocks'; chapterId: string; blockIds: string[]; label: string }
  | { kind: 'note'; id: string; title: string; text: string };
type ParaAttrs = { id: string };  // 每个顶层节点的稳定 ID，粘贴/拆分时补发
```

要点：**上下文卡永远引用 `id`，不引用 offset**（否则前面编辑一段，上下文就错位）。

### D4 MVP 不做什么（明确边界）

- ❌ ghost text / 行内补全
- ❌ 实时协同（Yjs）
- ❌ 向量检索 / RAG（几万字用不着，见 §A5）
- ❌ 自动关键词挂载的 Codex（V2）
- ❌ 整篇单编辑器 + 跨章编辑
- ❌ 富文本表格 / 图片 / 脚注
- ❌ 移动端气泡菜单（桌面保留）

---

## E. 三个最容易踩的坑（按「会不会直接废掉产品」排序）

### 坑 1：IME 组合期间读文档 → 丢字 / 空提交（中文产品必踩）

**症状**：用户打「你好」的拼音 `nihao` 还没选词，就点了「润色」或按了回车 —— 界面上明明有字，但发出去的内容缺这几个字，甚至整段为空。或者组合中弹了 toast/菜单，中文上屏后格式全丢。

**根因**：ProseMirror（以及多数 contenteditable 编辑器）**故意在 composition 期间不把 DOM 变更同步进 `state.doc`**（[okou PR](https://github.com/okou-ai/okou/pull/28045)）；而 `keydown` 的 Enter 在 IME 里是「上屏」不是「提交」（[multica PR](https://github.com/multica-ai/multica/pull/5231)）。

**解法**：
```ts
// 1) 所有读取/提交入口统一守卫
const busy = () => editor.view.composing;           // 或 editor.isComposing
// 2) compositionend 后再取一次（rAF 保证 DOM 已落定）
editor.on('compositionend', () => requestAnimationFrame(() => refresh()));
// 3) 组合期间禁止 dispatch 改文档（含 AI 流式插入）
// 4) 提交按钮在组合期间置灰 + 文案「输入法上屏中…」
```
**验收用例**：iOS Safari + 中文拼音，输入 `nihao`（不选词）→ 点润色 → 断言请求体包含「你好」或按钮不可点。

### 坑 2：手机上照搬桌面交互（ghost text / 浮动气泡）→ 功能等于不存在

**症状**：桌面上好用的 Tab 补全、选中弹气泡，到手机上：没有 Tab 键没法接受；气泡被 iOS 原生「拷贝/查询」菜单压住；键盘弹起后气泡跑到屏幕外。

**证据**：iPhone 无 Tab 键（[oh-my-pi PR](https://github.com/can1357/oh-my-pi/pull/17810)）；iOS 原生菜单与自定义菜单必然有重叠、只能「尽量渲染在上方」（[Linear 工程师](https://discuss.prosemirror.net/t/how-is-linear-controlling-ios-edit-menu-in-safari/4639)）；粗指针设备应把动作簇**停靠**而非浮动（[yepanywhere](https://raw.githubusercontent.com/kzahel/yepanywhere/refs/heads/main/gaps/mobile-selection-bubbles-collide-with-native-toolbar.md)）；BlockNote 为移动工具栏踩了 #938/#2122/#3378 一串坑才转正。

**解法**：
- 主交互 = **光标所在段落 + 底部 dock + 显式按钮**（§B7）；
- 桌面才启用 BubbleMenu / Tab 补全；
- 所有「选区」类操作提供「不用选区」的等价路径（点段落即可）。

### 坑 3：纯前端 BYOK 的 CORS 预检（本机实测，最容易在上线后炸）

**症状**：用户填了正确的 baseURL + Key，浏览器却报 `CORS policy: No 'Access-Control-Allow-Origin'`。开发时用 Vite proxy 一切正常，上线（纯静态、无后端）立刻全挂。

**根因**：`Authorization` 头属于非 safelisted header → 浏览器**必然**先发 `OPTIONS` 预检；很多 OpenAI 兼容厂商不放行预检或只放行部分 header。**本机实测（2026-11-30，见 §F1）**：

| 端点 | OPTIONS 结果 | 浏览器可直连？ |
|---|---|---|
| `api.deepseek.com` | 200，回显 Origin，允许全部请求头 | ✅ |
| `api.moonshot.cn` | 204，有 ACAO，**只允许 `authorization,content-type`** | ⚠️ 仅在不用 OpenAI SDK 附加头时可用 |
| `open.bigmodel.cn`（智谱） | 200，**无 ACAO** | ❌ |
| `dashscope.aliyuncs.com` | ACAO `*` | ✅ |
| `api.siliconflow.cn` | ACAO `*`，`allow-headers: *` | ✅ |
| `openrouter.ai` | ACAO `*`，允许头里含全部 `X-Stainless-*` | ✅ |
| `ark.cn-beijing.volces.com`（火山） | 回显 Origin | ✅ |
| `qianfan.baidubce.com`（千帆） | ACAO `*` | ✅ |
| `api.together.xyz` / `api.groq.com` | OPTIONS 403 | ❌ |
| `api.openai.com` | 本机网络不可达，未能验证 | ❓ |

**解法**：
1. **不要用 `openai` npm SDK**。它会给每个请求加 `X-Stainless-*` 遥测头，让预检的 `Access-Control-Request-Headers` 变长；严格厂商（如 moonshot）只放行 `authorization,content-type` → 直接失败。有项目为此专门修过（[GeoLibre commit](https://github.com/opengeos/GeoLibre/commit/af5d9fe5eb124a2d6edc17703e3236ef29aa101c)）。用 `@ai-sdk/openai-compatible` 的纯 fetch 路径即可。
2. **设置页做「连接自检」**，把错误分成四类文案：网络不可达 / CORS 被拒（建议换厂商或自建中转并加 `Access-Control-Allow-Origin`）/ 401 Key 错 / 404 模型名错。社区里同样的痛点已经有明确结论：「这个问题本质上是浏览器 CORS 限制：如果中转站没有在预检响应里返回 `Access-Control-Allow-Origin`，纯前端页面就不能直接访问它，哪怕 Base URL 和 Key 都是对的」（[storyforge #19](https://github.com/yuanbw2025/storyforge/issues/19)）。
3. **给「CORS 友好厂商」白名单**放在设置页做推荐；并在文档里写清「自建中转需要加哪些响应头」。
4. 兜底方案（要提前告知用户，别偷偷做）：可选的本地 companion / 用户自建反代。

> 附加坑（够格但排在 4-5 位）：**整篇挂载 + Markdown 解析**在手机上会冻结（533KB 解析 61.8s vs setContent 40ms，§A3.4）；**流式每 token dispatch** 会卡死（§B3）。这两个都属于「架构做对了就不会遇到」，所以没进前三。

---

## F. 实测记录与证据索引

### F1 本机实测：OpenAI 兼容端点 CORS 预检矩阵

- 时间：2026-11-30
- 方法：`curl -X OPTIONS <endpoint> -H "Origin: https://app.example.com" -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: authorization,content-type[,x-stainless-*]"`
- 关键结论：
  - 回显 Origin 或 `*` → 浏览器可读响应；
  - 无 `Access-Control-Allow-Origin` → 预检失败，纯前端不可用；
  - **允许头列表必须覆盖客户端实际发送的全部非 safelisted 头**，否则同样失败 —— 这就是 OpenAI SDK 遥测头会翻车的原因；
  - `moonshot` 在「只请求 authorization,content-type」时返回 ACAO，加上 `x-stainless-retry-count` 后 ACAO 消失（实测两次结果不同）→ 说明它按白名单精确匹配。
- 局限：`api.openai.com`、`generativelanguage.googleapis.com`、`api.mistral.ai` 在本机网络超时，结论未验证；不同地区/时间结果可能变化，**上线前应对目标厂商重跑一遍**。

### F2 本机实测：中文 token 换算

- 工具：`gpt-tokenizer` 4.1.2（o200k_base），Node 24
- 样本：125 字中文散文 → 111 tokens → **1.13 chars/token（≈0.89 token/字）**
- 对照：185 字符英文 → 41 tokens → 4.51 chars/token
- 带 Markdown 标记的中文：1.35 chars/token（标记吃 token）
- 外推：4 万汉字 ≈ 35.5k token；10 万汉字 ≈ 89k token
- 局限：o200k 是 OpenAI 编码；DeepSeek/通义等厂商 tokenizer 不同，偏差 ±15%，UI 上要标「≈」并留余量。

### F3 证据链接索引

**编辑器 / 移动端**
- Tiptap #5733 IME 格式重置：https://github.com/ueberdosis/tiptap/issues/5733
- Tiptap #8189 组合结束后重算浮动菜单：https://github.com/ueberdosis/tiptap/pull/8189
- Tiptap #8220 iOS ignoreMutation 死循环：https://github.com/ueberdosis/tiptap/issues/8220
- Tiptap PR #8812 Android Enter 丢字：https://github.com/ueberdosis/tiptap/pull/8812
- Tiptap 移动端 WebView 指南：https://tiptap.dev/docs/guides/mobile-apps
- BlockNote Getting Started（移动兼容 + viewport meta）：https://www.blocknotejs.org/docs/getting-started
- BlockNote #238 / #938 / #2122 / #3378 / #1693 / #3259：https://github.com/TypeCellOS/BlockNote/issues/238
- BlockNote v0.55.0 移动工具栏转正：https://newreleases.io/project/github/TypeCellOS/BlockNote/release/v0.55.0
- BlockNote #2616 免闪移动工具栏：https://github.com/TypeCellOS/BlockNote/discussions/2616
- Lexical #8486 光标落在键盘后：https://github.com/facebook/lexical/pull/8486
- Lexical #8493 iOS 首块退格：https://github.com/meta/lexical/pull/8493
- Lexical #7239 Android 选区偏移：https://github.com/facebook/lexical/pull/7239
- Lexical v0.47.0 IME/组合修复合集：https://newreleases.io/project/github/meta/lexical/release/v0.47.0
- CodeMirror Samsung 键盘组合不结束：https://discuss.codemirror.net/t/autocomplete-gets-stuck-and-permanently-breaks-enter-key-when-quickly-backspacing-on-android/9514/7
- prosemirror-view CHANGELOG（Android Enter 修复）：https://app.unpkg.com/prosemirror-view@1.41.0/files/CHANGELOG.md
- ProseMirror 中文组合光标问题：https://discuss.prosemirror.net/t/cursor-position-issue-during-chinese-text-composition/8503/2
- ProseMirror IME + inclusive mark：https://discuss.prosemirror.net/t/extra-unexpected-text-input-when-selection-end-is-touch-mark-which-inclusive-is-false-with-ime-mode/6603/10
- ProseMirror 移动端 atomic 节点被组合打散：https://discuss.prosemirror.net/t/atomic-nodes-that-cant-be-edited-but-allow-cursor-placement/8035
- WebKit 255857 组合中更新 value 卡死：https://bugs.webkit.org/show_bug.cgi?id=255857
- iOS 原生菜单冲突（Linear 工程师）：https://discuss.prosemirror.net/t/how-is-linear-controlling-ios-edit-menu-in-safari/4639
- ProseMirror #7 工具提示 vs iOS 选择菜单：https://github.com/ProseMirror/prosemirror/issues/7
- 粗指针停靠动作簇：https://raw.githubusercontent.com/kzahel/yepanywhere/refs/heads/main/gaps/mobile-selection-bubbles-collide-with-native-toolbar.md
- iOS 底栏被键盘遮挡（keyboardpunk）：https://app.unpkg.com/@radioart/keyboardpunk@0.1.0/files/README.md
- iOS 26 inline predictive text：https://www.macobserver.com/tips/how-to/disable-iphone-inline-predictive-text-in-ios-26/

**长文档性能**
- marked O(n²)：533KB 解析 61.8s：https://github.com/multica-ai/multica/commit/25104d18557479726a7c32acda250ecaa94e34a2
- Tiptap markdown tokenizer O(blocks×lines)：https://github.com/omnigent-ai/omnigent/pull/10376
- 每次按键三次 parse：https://github.com/frappe/wiki/blob/8ee7d7e2435656773acff265d1ed904983c40520/specs/editor_typing_performance.md
- ProseMirror INP 272→120ms：https://zenn.dev/zesptra/articles/50191d93321c40
- decoration 数量与卡顿：https://discuss.prosemirror.net/t/responsivness-improvements-for-rendering-of-a-large-set-of-decorations/8834
- React ProseMirror 性能长文：https://smoores.dev/post/making_react_prosemirror_really_really_fast/
- Tiptap AI agent 分块（~32k 字符）：https://tiptap.dev/docs/ai/deprecated/agent/features/large-documents

**AI 交互 / 预览接受拒绝**
- Tiptap Review changes（preview/review + decoration suggestions）：https://tiptap.dev/docs/ai/ai-toolkit/client/agents/review-changes.md
- Tiptap Edit 格式（省 95% token）：https://tiptap.dev/docs/ai/ai-toolkit/client/advanced-guides/concepts.md
- Tiptap 流式插入 API：https://tiptap.dev/docs/ai/ai-toolkit/client/api-reference/edit-the-document.md
- BlockNote AI（accept/reject + streaming）：https://www.blocknotejs.org/docs/features/ai
- prosemirror-changeset 用法：https://context7.com/prosemirror/prosemirror-changeset
- Marijn 推荐 changeset 解决位置漂移：https://discuss.prosemirror.net/t/just-wanna-know-will-this-work/8389/6
- iPhone 无 Tab 键 → 显式 Accept：https://github.com/can1357/oh-my-pi/pull/17810
- Notion AI 逐句 Replace / 整体接受：https://m.php.cn/faq/1897809.html
- Lex 不做 inline autocomplete + `+++`：https://www.aiqora.io/tools/lex 、https://aitoolscoop.com/tool/lex/
- Sudowrite Write 回读 2 万词：https://feedback.sudowrite.com/en/help/articles/8378195-write
- Continue FIM 模板分层：https://github.com/continuedev/continue/blob/main/core/autocomplete/templating/AutocompleteTemplate.ts
- DeepSeek FIM API：https://api-docs.deepseek.com/api/create-completion/
- 中文续写接缝去重实现：https://github.com/jiangchuangege/xiaojiao-harness/blob/main/core/continuation.py
- 复读抑制 DRY 论文线索：https://huggingface.co/papers?q=Sequence%20breakers
- DeepSeek 前缀缓存（成本优化）：https://api-docs.deepseek.com/zh-cn/guides/kv_cache/

**上下文 UX**
- Notion Agent（默认当前页 + 选中 block 聚焦 + @ 引用）：https://www.notion.com/help/notion-agent
- NovelCrafter Codex details：https://www.novelcrafter.com/help/docs/codex/codex-details
- NovelCrafter 成本/prompt preview：https://www.novelcrafter.com/help/faq/ai-and-prompting/high-ai-costs
- Sudowrite 手机版与 Story Bible：https://sudowrite.com/blog/sudowrite-mobile-writing/
- SillyTavern World Info（scan depth / token budget）：https://docs.sillytavern.app/usage/core-concepts/worldinfo/
- SillyTavern 上下文占比可视化插件：https://github.com/1830488003/global-prompt-orchestrator
- AI_NovelGenerator（状态追踪 + 向量检索）：https://github.com/shaonaiyan/AI_NovelGenerator

**授权 / 定价**
- Tiptap pricing：https://tiptap.dev/pricing.md
- Tiptap AI Toolkit 客户端（私有 registry）：https://tiptap.dev/docs/ai/ai-toolkit/client/overview.md
- BlockNote AI（xl-ai copyleft + 商业授权）：https://www.blocknotejs.org/docs/features/ai
- `@blocknote/xl-ai` license（GPL-3.0 OR PROPRIETARY）：https://security.snyk.io/package/npm/%40blocknote%2Fxl-ai

**BYOK / CORS**
- storyforge #19（纯前端 + 中转站 CORS 结论）：https://github.com/yuanbw2025/storyforge/issues/19
- GeoLibre（OpenAI SDK 遥测头导致预检失败）：https://github.com/opengeos/GeoLibre/commit/af5d9fe5eb124a2d6edc17703e3236ef29aa101c
