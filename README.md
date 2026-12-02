# 润笔 —— 手机端 AI 段落编辑器

一个跑在浏览器里的 AI 文本编辑器：**打开/粘贴一篇已有文档 → 点某一段 → 润色 / 续写 / 改写 → 流式预览 → 接受或丢弃**。
上下文由你掌控：相邻段落自动加入，随时可增删、改备注、调顺序，并按文档保存；AI 走 BYOK（自己填 baseURL + API Key）。

- 📱 手机优先（Android Chrome 实测通过），可「添加到主屏幕」当 App 用
- 🎛 动作按钮可拖动排序（内置与自定义统一排，顺序随设置保存）
- 🔒 无服务端、无账号，文档和 Key 只存在本机浏览器
- 🧩 纯静态，`npm run build` 出来的 `dist/` 丢到任何静态托管就能用

---

## 目录

| 路径 | 内容 |
|---|---|
| [`00-调研报告.md`](00-调研报告.md) | 开工前的开源项目调研：12 个项目代码级核验 + 技术选型 + 为什么自建 |
| [`research/`](research/) | 调研明细（候选核验 / 广度搜索 / 技术方案，共 3 份） |
| [`app/`](app/) | 可运行的实现（Vite + React 19 + TS） |
| [`app/README.md`](app/README.md) | 使用说明、架构、已知限制 |

---

## 快速开始

```bash
cd app
npm install
npm run dev          # → http://localhost:5199
```

**手机访问**：手机与电脑同一 Wi-Fi，浏览器打开 `http://<电脑局域网IP>:5199`
（本机当前是 `http://10.120.70.170:5199`）。Android Chrome 菜单里选「添加到主屏幕」。

**配置 AI**：右上角 ⚙️ → 选预设（DeepSeek / OpenAI / 硅基流动 / 通义 / Kimi）→ 填 Key → 测试连接。

**没有 Key 也能先试**：

```bash
node app/scripts/mock-server.mjs    # → http://127.0.0.1:5301/v1
```

设置里填 `baseUrl=http://<本机IP>:5301/v1`、`apiKey=test`、`model=mock`，可跑通完整流式流程。
mock 还支持 `apiKey=badkey` 模拟 401、`model=bad-model` 模拟模型名错误，用来验证错误提示；
FIM 端点填 `http://<本机IP>:5301/beta/completions` 可联调「续写走 FIM」。

---

## 调研结论（为什么是自建）

开工前把需求拆成 6 条硬指标，全网筛了 1200+ 仓库：

| 硬指标 | 有谁满足 |
|---|---|
| 纯 Web、手机真能用 | 基本没人（桌面派用 Tauri/Electron 原生文件能力，Web 派做成了小说创作平台） |
| 打开/导入已有长文 | markra、NarraLume、Pagekin、AiEditor、novel… |
| 选中段落 → 润色/续写/改写 | markra、Pagekin、NarraLume、WorldScript、AiEditor… |
| **用户自控上下文** | **一个都没有** ← 差异化点 |
| BYOK（baseURL + Key） | markra、Pagekin、NarraLume、WorldScript、AiEditor… |

最接近的 [markra](https://github.com/markrahq/markra)（986★）产品体验最像，但手机端明确不支持
（打开文件依赖 `showOpenFilePicker`，iOS Safari 无此 API）；功能最全的
[storyforge](https://github.com/yuanbw2025/storyforge)（1057★, MIT）是 913MB 的小说工作台。
详见 [00-调研报告.md](00-调研报告.md)。

---

## 当前状态

**已实现（MVP 全部功能）**
- 文档：新建 / 粘贴导入 / 选文件导入 / 本地持久化（IndexedDB）/ 删除
- 多文档：**标签页**同时打开多篇，切换时各自的段落光标和上下文都保留；关掉标签自动切到邻篇，
  删文档会同步关掉它的标签；**刷新后自动恢复上次打开的标签**（已被删掉的会跳过）
- 编辑：段落级编辑、回车分段、段首退格合并、自动增高、中文输入法守卫
- AI：润色 / 改写 / 续写 / 扩写 / 缩写 / 自定义指令；流式输出；接受 / 重试 / 丢弃；替换本段或插入新段
- 撤销 / 重做：顶栏按钮或 Ctrl/⌘+Z；连续打字合并成一步，切段/合并/接受 AI 结果各算一步；
  多标签各自保留历史；只读模式下锁住
- 续写增强（可选 **FIM**）：设置里填 FIM 端点（DeepSeek `/beta/completions`、自建 vLLM / llama.cpp 的
  `/v1/completions`）后，续写改走真正的 fill-in-the-middle：只发紧邻前文和后文、不发提示词；
  不填则维持普通对话拼接。默认关闭，不影响原有用法
- 上下文：自动加入前后相邻段落（可删、可停用、切换段落不复活）+ 手动勾选段落 + 笔记卡 + token 预算条
- 提示词：设置里可自定义**系统提示词**（留空用内置默认，可一键恢复）；每次生成后可展开查看**实际发送的 System + User 全文**
- 动作：润色/改写这些按钮**不再是写死的**——按钮文字、发给 AI 的提示词、结果落点都能自己改，也可以**新增自己的动作**或删掉用不上的（存在本机，可一键恢复默认）
- 只读模式：一键锁定正文（防手机误触弹键盘），顶栏 🔒 或底部「退出只读」切换；只读下 AI 动作锁定、可复制全文
- 设置：provider 预设、Key 显隐、连接自检（区分 CORS / Key / 地址 / 模型名 / 限流）
- 手机适配：底部 dock、全屏 sheet、安全区、软键盘避让、暗色模式、PWA manifest + 图标

**验证**
- `npx tsc --noEmit` 0 error；`npm run build` 通过（JS 295KB / gzip 92KB）
- **118 项自动化测试全绿**：`npm test`（74 项 lib 层纯逻辑 + 44 项组件/交互层）
- `npm run verify:tests` 变异测试：把每个修复临时改回 bug，确认对应测试真的会红（15/15 捕获）
- lib 层：token 估算、分段、prompt 组装与裁剪、SSE 解析、错误分类、动作配置清洗
- 组件层：动作编辑器的增删改、dock 渲染契约、结果卡标题、store 的持久化时序
  （防抖串行化、删除墓碑、并发新建）
- 浏览器端到端实测：390×844 移动仿真下跑通「配置 → 建文档 → 输入 → 润色 → 流式 → 接受」，
  以及分段/合并/续写插入/上下文面板/导入/暗色

**下一步可做**
- 富文本（加粗/标题/列表）——只需换 `ParagraphBlock` 渲染层，数据模型不动
- 长文虚拟列表（>2000 段时）
- 版本历史 / 逐句 diff 接受
- 上下文「本次将发送」原文预览
