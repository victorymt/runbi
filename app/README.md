# 润笔 · 手机端 AI 段落编辑器

基于已有文档的手机端 AI 编辑工具：打开/粘贴一篇文档 → 点某一段 → 润色 / 续写 / 改写 → 流式预览 → 接受或丢弃。
写错了随时 ↶ 撤销 / ↷ 重做（顶栏按钮或 Ctrl/⌘+Z），AI 改写被接受后也能一步退回去。
上下文由你自己掌控：相邻段落会自动加入，你可以随时增删、禁用、改备注、调顺序；这些配置跟着文档保存。

AI 走 BYOK（Bring Your Own Key）：在设置里填 **baseURL + API Key + 模型名**，支持任何 OpenAI 兼容接口。
**没有服务端，没有账号，文档和 Key 都只存在这台设备的浏览器里。**

---

## 快速开始

```bash
cd ai-editor/app
npm install          # 首次
npm run dev          # → http://localhost:5199
```

手机访问：手机和电脑连同一个 Wi-Fi，浏览器打开 `http://<电脑局域网IP>:5199`。

### 配置 AI

设置 → 选一个预设（DeepSeek / OpenAI / 硅基流动 / 通义 / Kimi）→ 填 API Key → 点「测试连接」。

### 可选：续写走 FIM 补全

默认续写是「普通对话接口 + 拼前后文 + 指令让模型别重复」，对任何 OpenAI 兼容接口都成立。
如果你的接口支持 FIM（fill-in-the-middle），设置 →「续写走 FIM 补全」里打开开关并填端点，
续写就会改走真正的 FIM：**只发紧邻的连续前文 + 后文，不发动作提示词和系统提示词**。

| 场景 | FIM 接口地址 | FIM 模型名 |
|---|---|---|
| DeepSeek（官方 beta） | `https://api.deepseek.com/beta/completions` | `deepseek-flash`（或 `deepseek-v4-pro`） |
| 自建 vLLM / llama.cpp | `http://<host>:<port>/v1/completions` | 你的 FIM 模型名 |

点「填入 DeepSeek FIM」可以一键填好前两项。填完用「测试 FIM」发一次真实的小请求验证
（它和聊天接口用同一个 Key）。注意 DeepSeek 的 FIM 单次最多生成 4096 tokens，超过会自动裁到 4096
（聊天不受影响），且端点路径是 `/beta` 不是 `/v1`；FIM 端点也必须允许浏览器跨域（CORS），跨不过去就自建中转。

> 注意 CORS：纯前端直连要求厂商允许浏览器跨域。实测可直连的有 DeepSeek、OpenRouter、硅基流动、通义 DashScope、火山、千帆；
> 智谱 / together / groq 预检失败，需要自建中转（任何能转发 `POST /v1/chat/completions` 的服务都行）。

### 本地联调（没有真实 Key 时）

```bash
node scripts/mock-server.mjs     # → http://127.0.0.1:5301/v1
```

设置里填 `baseUrl=http://127.0.0.1:5301/v1`、`apiKey=test`、`model=mock`，就能跑通完整的流式 → 接受流程。
mock 还支持：`apiKey=badkey` 模拟 401、`model=bad-model` 模拟模型名错误，用来验证错误提示。
它也实现了 FIM 端点（DeepSeek 形状的 `prompt` + `suffix` → `choices[0].text`）：
「FIM 接口地址」填 `http://127.0.0.1:5301/beta/completions`，「FIM 模型名」留空即可联调续写。

---

## 怎么用

1. **新建 / 导入**：文档列表页新建空文档，或「导入文本」粘贴（按空行分段）／选 `.txt` `.md` 文件。
   列表里带「已打开」标记的文档表示它已经在标签页里了。
2. **多标签**：再开一篇文档时，顶部会出现标签栏（只开一篇时隐藏，省手机屏幕高度）。
   点标签切换、点 `×` 关闭；每篇文档的光标位置和上下文卡片各自保留。
   **刷新页面会自动恢复上次打开的标签、当前停在哪一篇，以及每篇的手动上下文卡片**；文档已被删掉的标签会自动跳过。
3. **写**：点任意段落开始编辑。回车分段，段首退格合并到上一段。
   **撤销 / 重做**：顶栏 ↶ ↷ 按钮，或桌面端 Ctrl/⌘+Z、Ctrl/⌘+Shift+Z（Windows 也可 Ctrl+Y）。
   连续打字算一步，切段/合并/接受 AI 结果各算一步；每篇标签各自保留自己的撤销历史。
4. **让 AI 动手**：点某一段 → 底部选 **润色 / 改写 / 续写**，或点「更多动作」看全部（含扩写、缩写、自定义指令）。
   这些按钮的提示词都能改：设置 → **动作与提示词**，可以改名、改提示词、改附加规则和结果落点，也能新增/删除动作。
5. **看结果**：结果出现在该段落**下方**，流式输出；可以切换「替换本段 / 插入新段」，再选接受、重试或丢弃。
   开了 FIM 的续写结果卡上会标 `FIM`，展开「本次发送的前文与后文」能看到实际发出的两段正文。
6. **管上下文**：点顶栏的上下文按钮，能看到这次会送给模型哪些内容（自动加入的前后段 + 你手动加的）。
   手动卡片可开关、删除、**改备注**（点 ✎）、**↑↓ 调顺序**（顺序就是发给模型的顺序）；自动卡片点 ✕ 移除后，可用「恢复自动上下文」加回来。
   自动带几段前文/后文可以在 设置 → 自动上下文窗口 里改（默认前 3 后 1，填 0 就不自动带），改完当前段落立即按新窗口重建。
7. **装到桌面**：Android Chrome 菜单里选「添加到主屏幕」，会像 App 一样全屏打开。

---

## 架构

```
src/
  types.ts          全局类型契约
  store.ts          zustand store：文档 / 上下文 / 撤销历史 / AI 运行状态 / UI
  styles.css        设计系统（唯一的 CSS 文件）
  lib/
    actions.ts      动作与提示词的默认值、校验、按 id 查找（动作是用户可配置的数据）
    storage.ts      IndexedDB 持久化 + provider 预设
    token.ts        token 估算（中文 ≈0.89 token/字）
    paragraphs.ts   文本 → 段落切分
    context.ts      prompt 组装 + token 预算裁剪（含 FIM 的前文/后文组装）
    context-cards.ts 上下文卡片：持久化数据清洗、悬空段落引用裁剪、手动卡排序（纯函数）
    limits.ts       数值设置的默认值与上下限（设置面板 / 读回清洗 / 请求侧共用）
    fim.ts          FIM 补全的配置清洗与启用判定
    history.ts      撤销/重做：文档快照、连续输入合并、栈推进（纯函数）
    ai.ts           流式客户端（裸 fetch + SSE）+ 错误分类 + 连接测试
  components/
    DocList.tsx         文档列表 / 首页
    Editor.tsx          写作面（顶栏 + 段落列表 + dock）
    ParagraphBlock.tsx  单段落（自动增高 textarea + IME 守卫 + 分/合段）
    Dock.tsx            底部动作条
    ResultCard.tsx      AI 结果卡（流式 / 接受 / 重试 / 丢弃）
    ActionSheet.tsx     全部动作 + 自定义指令
    ContextSheet.tsx    上下文管理（token 预算 + 卡片增删改 / 排序 / 恢复自动卡）
    SettingsSheet.tsx   BYOK 配置 + 连接测试
    ImportSheet.tsx     粘贴 / 选文件导入
    Sheet.tsx           通用底部面板
    ToastStack.tsx      轻提示
scripts/
  mock-server.mjs   本地 mock OpenAI 服务（联调用）
  make-icons.mjs    生成 PWA 图标
```

**几个刻意的技术选择**

- **不用富文本编辑器内核**（Tiptap/ProseMirror）。当前只处理纯文本，段落用原生 `textarea` 更稳：
  中文输入法不会被打断、包体小、没有 schema 迁移负担。将来要加格式（加粗/标题）时只需替换 `ParagraphBlock` 的渲染层，数据模型不用动。
- **不用 `openai` 官方 SDK**。它会附带 `X-Stainless-*` 请求头，严格厂商的 CORS 预检只放行
  `authorization,content-type`，多一个头整个请求就失败。这里用裸 `fetch` 手写 SSE 解析。
- **生成结果不直接写进文档**。流式文本先落在 `run` 状态里，用户点「接受」才落到段落 —— 保证 AI 不会偷偷改你的稿子。
- **上下文引用段落 id，不引用位置**。否则前面删一段，上下文就错位了。
- **只持久化手动卡片 + 自动排除列表，自动卡片不落盘**。自动卡是按「当前段落 + 窗口设置」算出来的派生数据，
  存下来刷新后就是过期快照；读回时再按文档重新生成，顺便清掉指向已删段落的引用。

---

## 测试

```bash
npm test            # 全部：132 项 lib 层 + 110 项组件层
npm run test:lib    # 只跑 lib 层（Node 直跑 .ts，零依赖，1 秒内）
npm run test:ui     # 只跑组件层（vitest + jsdom）
npm run verify:tests  # 变异测试：确认这些测试真的能挡住它们保护的 bug
```

两层分工：

| 层 | 工具 | 覆盖 |
|---|---|---|
| `scripts/test-lib.mjs` | 自带的迷你测试框架，Node 原生跑 `.ts` | 纯函数：token 估算、分段、prompt 组装与裁剪、SSE 解析、错误分类、动作配置清洗、上下文配置清洗/裁剪/排序 |
| `src/__tests__/*.test.{ts,tsx}` | vitest + jsdom + Testing Library | 交互与时序：动作编辑器增删改、dock 渲染契约、结果卡标题、多标签切换/关闭、上下文持久化/编辑/排序、store 的防抖/串行化/删除墓碑 |

组件层用 `fake-indexeddb` 顶替真实 IndexedDB，所以 store 的持久化逻辑可以直接测。

### 变异测试（`npm run verify:tests`）

能通过的测试不一定是有效的测试。这个脚本对每个已修 bug 做一次**最小回退**（把修复改回 bug），
跑对应测试并断言它变红，然后立刻恢复文件；全部跑完再跑一次全量测试确认收尾干净。

它会明确报告两种失败：

- **变异点失效**：脚本里的代码片段匹配不到（代码重构过，脚本需要同步更新）
- **变异存活**：把 bug 改回去测试却仍然通过 —— 说明那条测试没有保护作用

新增修复时，在 `scripts/verify-tests.mjs` 的 `MUTATIONS` 里补一条即可：文件、改前片段、
改后片段、要跑的测试。

## 已知限制（第一版）

- 只支持纯文本，不支持加粗/标题/图片/表格。
- 单设备本地存储，没有云同步、没有多端。
- 不做行内 ghost text 补全（手机上没有 Tab 键接受，且会与系统输入法预测冲突）。
- 撤销/重做是「当前这篇文档」的内存内历史（最多 100 步）：刷新页面、新建/导入/删除文档、
  给文档列表做操作都不在撤销范围内；只读模式下撤销/重做也被锁住。**上下文的增删改、排序也不进撤销历史**。
- 上下文按文档持久化：手动卡片和「已排除的自动段」会跟着文档保存；自动卡片每次按当前段落和
  设置里的窗口重新生成，所以不会保留你手动调过的自动卡顺序（自动卡始终排在手动卡前面）。
- FIM 只支持 `prompt` + `suffix` 协议的端点（DeepSeek beta、vLLM / llama.cpp 等）；
  需要客户端自己拼特殊 token 的模型暂不支持。FIM 模式不发指令和备注，想带这些就关掉 FIM。
- 长文（数万字）时全部段落都在 DOM 里，段落极多（>2000 段）可能变卡，后续再做虚拟列表。
- Key 以明文存在 IndexedDB（浏览器沙箱内）。共用设备请谨慎。
