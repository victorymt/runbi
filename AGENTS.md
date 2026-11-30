# AGENTS.md — 润笔（ai-editor）

给在本仓库工作的 agent 的约定。人类协作者也可以参考，但不强制。

---

## 1. 每次 commit 之后必须跑一次 ocr review

**规则**：提交完成后立刻用 `ocr review` 审这次提交，把发现处理掉。不要攒着下次一起审。

```bash
scripts/ocr-review.sh HEAD        # 审最近一次提交，报告写到 .ocr-review.log
scripts/ocr-review.sh <commit>    # 审指定提交
```

处理流程：

1. **先核对，再动手**。把每条发现对着源码读一遍，确认是真问题还是假阳性。假阳性要在回复里说明为什么不算。
2. **真问题就修**，并且同一轮里补两样东西：
   - 一条**回归测试**（`app/src/__tests__/` 或 `app/scripts/test-lib.mjs`）
   - 一条**变异条目**（`app/scripts/verify-tests.mjs`），否则测试可能只是同义反复
3. **跑完验证**再提交：`npm test`（在 `app/` 下）、`npm run verify:tests`、`npx tsc --noEmit`、`npm run build`。
4. **回复里写清楚**：审了多少文件、几条发现（按严重度分）、修了什么、哪些没修及原因。

### 这个环境里 ocr 的坑（脚本已处理，手工跑时也要注意）

- **会话目录写不进去**：ocr 要写 `~/.opencodereview/sessions/`，在沙箱里是只读的，会报
  `mkdir ... read-only file system`。必须把 `HOME` 指向一个可写目录，并软链真实 config：
  `scripts/ocr-review.sh` 已经做了，用完自动清理。
- **假 HOME 不要放在仓库里**：用 `mktemp -d` 放仓库外。原因有三——并发跑两次不会互相
  `rm -rf` 掉会话；含凭据的 config 软链不会落进工作区（只靠 `.gitignore` 兜底不够）；
  配合 `umask 077` 会话内容不会对同机其他用户可读。手工跑时如果非要放在仓库内，
  必须加 `--exclude '.ocr-home/**'`。
- **覆盖 HOME 会丢 git 全局配置**：ocr 会派生子进程跑 `git diff`，看不到真实的
  `~/.gitconfig`（`core.excludesfile` / `safe.directory` / `diff.*`）可能静默改变结果。
  脚本里已经把 `GIT_CONFIG_GLOBAL` 显式指回真实路径，手工跑时注意同样处理。
- **一次 review 控制在 10 分钟左右**：后台任务大约 15 分钟会被 SIGTERM。
  用 `--effort low --timeout 12`，文件多就分批审。
- **`src/__tests__/**` 默认不被审**：ocr 的 `default_path` 规则会跳过测试目录。
  只改了测试时，把文件临时复制到非排除路径（如 `app/src/_ocrreview/`）再 `ocr review`
  （不带 `--commit`，审工作区），审完删掉。
- **单条工具结果可能极大**：`code_search` 命中 `package-lock.json` 这类文件时能到几百 MB。
  用 `--max-tools` / 收窄范围控制，跑的时候留意磁盘。
- **想审「整份文件的演进」而不只是某个 commit**：用 `--from <早期commit>` 配合
  `--exclude` 把其它文件排掉。跨 commit 的累积问题（结构重复、状态不变量漏洞）
  只有在这个视角下才明显。

---

## 2. 项目约定

### 测试分两层

| 层 | 位置 | 跑法 |
|---|---|---|
| 纯逻辑 | `app/scripts/test-lib.mjs`（自带的迷你框架，Node 直跑 `.ts`） | `npm run test:lib` |
| 交互/时序 | `app/src/__tests__/*.test.{ts,tsx}`（vitest + jsdom + Testing Library + fake-indexeddb） | `npm run test:ui` |

`npm test` 跑全部。改了 store / 组件 / lib 都要补对应层的测试。

### 测试写完必须验证「它真的能挡住 bug」

```bash
npm run verify:tests
```

它把每个修复临时改回 bug，断言对应测试变红——能通过的测试不一定是有效的测试。
新增修复时在 `app/scripts/verify-tests.mjs` 的 `MUTATIONS` 里加一条
（文件 + 改前片段 + 改后片段 + 测试命令）；片段匹配不到会明确报「变异点失效」。

### 代码风格

- 注释解释**为什么这么做**，不解释代码在做什么；踩过的坑要写进来。
- 不用 `any`；嵌套三元、`==`、`var` 都不允许。
- 所有 UI 样式写在 `app/src/styles.css`，组件里不写内联样式。
- 状态不变量集中在 `app/src/store.ts` 顶部注释里，改多文档相关逻辑时先读那段。

### 提交信息

中文，标题一句话说清楚做了什么，正文按 **高危 / 中危 / 低危** 或 **功能 / 取舍 / 验证** 分段。
最后一节写验证结果（测试项数、tsc、build、浏览器实测）。

---

## 3. 常用命令

```bash
cd app
npm run dev            # dev server → http://localhost:5199
node scripts/mock-server.mjs   # 本地 mock OpenAI → http://127.0.0.1:5301/v1
npm test               # 全部测试
npm run verify:tests   # 变异测试
npx tsc --noEmit       # 类型检查
npm run build          # 生产构建
```

具体功能、架构、已知限制见 `README.md` 与 `app/README.md`，这里不重复。
