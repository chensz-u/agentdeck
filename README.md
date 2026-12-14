# AgentDeck Focus

把一次 Codex 运行、它改动的文件和人的验收结论放在同一个任务页。AgentDeck 是本地单用户控制台，适合在 Git 仓库中并行整理开发任务，逐项检查结果。

[90 秒演示](docs/demo/90-second-demo.md) · [验收逻辑](src/lib/services/task-acceptance-service.ts) · [浏览器测试](e2e/portfolio-evidence.spec.ts) · [持续集成](https://github.com/chensz-u/agentdeck/actions/workflows/ci.yml)

![任务摘要展示隔离工作区、3 个变更文件、运行结果和人工验收记录](docs/assets/agentdeck-acceptance-summary.png)

图中进程已正常退出，人工验收也已通过，任务仍处于「待审查」。三种状态独立记录，验收操作不会自动提交或合并代码。截图来自 Playwright 的受控运行，使用真实页面和临时 Git 仓库。

## 先跑一次演示

安装 Node.js 22、npm 和 Git。在仓库根目录执行以下命令，演示无需登录 Codex。

```sh
npm ci
npx playwright install chromium
npx playwright test e2e/portfolio-evidence.spec.ts
```

测试在 `127.0.0.1:3200` 启动应用，使用 `controlled-e2e` 适配器模拟进程，在临时工作区构造文件修改，最后核对运行摘要和验收结果。默认截图写入测试输出目录。[演示指南](docs/demo/90-second-demo.md)说明如何更新仓库中的图片。

## 在自己的项目中使用

先安装并登录 Codex CLI。完成上面的依赖安装后，在 AgentDeck 根目录启动服务。

```sh
codex --version
codex app-server --help
npm run dev
```

1. 打开 [本地控制台](http://127.0.0.1:3000)，注册允许 Codex 修改的 Git 仓库根目录。
2. 新建任务，写下要求和可逐条核对的验收标准。默认直接使用当前工作区。需要隔离时选择 **Isolated worktree**，项目须有当前分支、初始提交和写入权限。
3. 启动任务，在「运行输出」中跟踪进度。出现人工输入请求时，可批准、拒绝或回答问题。
4. 在审查页比对文件、提交和差异，记录验收通过或未通过的原因。刷新后可从[运行摘要](src/components/task-run-summary.tsx)查看结果。
5. **Mark merge ready** 只标记待交接。完成代码处理后，手动执行 **Clean worktree**。存在未提交修改时，应用会保留工作区。

## 设计取舍

| 问题 | 实现 |
| --- | --- |
| 主分支在任务期间前进，差异从哪里算？ | [工作区服务](src/lib/services/worktree-service.ts)记录起始提交 SHA 和任务分支，审查始终以任务起点为基准。 |
| 浏览器刷新后如何找回输出？ | 运行事件按顺序追加到 JSONL，服务端通过 SSE 回放与推送。输出面板支持跟随、暂停和复制。 |
| Codex 启动失败怎么办？ | 优先与 `codex app-server --stdio` 完成 JSON-RPC 握手。启动失败或超时会记录事件，再尝试 `codex exec --json`。后者无法接续交互式回复。 |
| 等待人工回复时进程退出怎么办？ | [输入服务](src/lib/services/human-input-service.ts)将请求绑定到具体运行。连接丢失后记录失败，隔离任务保留工作区供检查和重试。 |
| 清理被打断怎么办？ | 重启时核对工作目录与分支。只有两者都已移除才标记清理完成，否则保留恢复记录。 |

## 数据与运行范围

- 使用 Next.js、React、TypeScript 和 Node.js。当前支持真实运行的适配器为 Codex。任务可修改本地文件，Git worktree 只隔离版本控制工作目录。
- 默认元数据位于 `.agentdeck/data.json`，可用 `AGENTDECK_DATA_PATH` 指定绝对文件路径。事件保存在 `.agentdeck/runs/<run-id>.jsonl`，任务目录位于目标项目的 `.agentdeck/worktrees/`。这些文件可能包含任务描述、输出和代码差异，请留在本机。
- [环境配置示例](.env.example)可按需复制到 `.env`。当前使用文件持久化，`prisma/schema.prisma` 仅保留数据模型草案，无需数据库迁移。

## 开发检查

```sh
npm test
npm run lint
npm run build
npx playwright test
```

[完整 CI 步骤](.github/workflows/ci.yml) · [隔离任务与清理测试](e2e/worktree-v2.spec.ts) · [验收卡片](src/components/human-acceptance-card.tsx) · [实现复盘](docs/interview/portfolio-interview-pack.md)
