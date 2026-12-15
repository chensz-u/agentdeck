# AgentDeck Focus V2

把一次 Codex 运行、它改动的文件和人的验收结论放在同一个任务页。AgentDeck 是本地单用户控制台，适合在 Git 仓库中并行整理开发任务，逐项检查结果。

在同一台 Windows 机器上连续写入 10,000 条事件，旧版 JSONL 用时 38.66 秒，新版 SQLite 用时 4.35 秒。连接在第 8,000 条后中断时，恢复只需读取余下的 2,000 条。[查看测试条件和复现命令](docs/evidence/event-benchmark.md)

[90 秒演示](docs/demo/90-second-demo.md) · [验收逻辑](src/lib/services/task-acceptance-service.ts) · [浏览器测试](e2e/portfolio-evidence.spec.ts) · [持续集成](https://github.com/chensz-u/agentdeck/actions/workflows/ci.yml)

![任务摘要展示隔离工作区、3 个变更文件、运行结果和人工验收记录](docs/assets/agentdeck-acceptance-summary.png)

图中进程已正常退出，人工验收也已通过，任务仍处于「待审查」。三种状态独立记录，验收操作不会自动提交或合并代码。截图来自 Playwright 的受控运行，使用真实页面和临时 Git 仓库。

## 先跑一次演示

安装 Node.js 22.13 或更高的 22.x 版本、npm 和 Git。运行时使用 Node 内置的 `node:sqlite`。在仓库根目录执行以下命令，演示无需登录 Codex。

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
| 同时提交多个任务会发生什么？ | [调度器](src/lib/services/run-scheduler.ts)默认并发上限为 3，按提交顺序选择工作区可用的任务。共享同一目录的任务串行，隔离工作区可并行。等待人工输入时保留名额，排队期间可以取消。 |
| 输出如何续传？ | [事件存储](src/lib/services/run-event-store.ts)按运行 ID 和序号索引。浏览器重连时，[SSE 接口](src/lib/services/run-events-sse.ts)从 `Last-Event-ID` 之后补发，再推送实时事件。刷新页面会从头加载。单个订阅者断开或报错时，其他页面仍能收到事件，后续任务照常调度。 |
| 服务重启后怎么处理？ | 任务状态与开始、结束事件在同一事务中提交。重启后恢复排队任务，把中断的运行标为失败并保留工作区，用户检查后可创建重试任务。 |
| Codex 启动失败怎么办？ | 优先与 `codex app-server --stdio` 完成 JSON-RPC 握手。启动失败或超时会记录事件，再尝试 `codex exec --json`。后者无法接续交互式回复。 |
| 等待人工回复时进程退出怎么办？ | 如果回复尚未送达，运行会标为失败，即使进程退出码为 0。手动停止则记为取消。页面收起回复表单，隔离任务保留工作区供检查和重试。[查看调度与恢复测试](src/lib/services/run-scheduler.test.ts) |
| 清理被打断怎么办？ | 重启时核对工作目录与分支。只有两者都已移除才标记清理完成，否则保留恢复记录。 |

## 数据与运行范围

- 使用 Next.js、React、TypeScript 和 Node.js。当前支持真实运行的适配器为 Codex。任务可修改本地文件，Git worktree 只隔离版本控制工作目录。
- [环境配置示例](.env.example)中的 `AGENTDECK_MAX_CONCURRENCY` 控制并发上限。队列由单个服务进程调度。任务元数据保存在 SQLite 的版本化快照中，运行事件逐条保存。
- 首次升级前先停止旧服务并备份 `.agentdeck/`。启动时从 `.agentdeck/data.json` 导入元数据，首次读写某次运行时再导入对应的 `runs/<run-id>.jsonl`。旧文件会保留，请勿提前删除。新数据写入 `.agentdeck/data.json.sqlite`。如自定义了 `AGENTDECK_DATA_PATH`，数据库路径为原路径加 `.sqlite`。
- 任务工作区位于目标仓库的 `.agentdeck/worktrees/`。运行记录可能包含任务描述、输出和代码差异，请留在本机。

## 开发检查

```sh
npm test
npm run lint
npm run build
npx playwright test
```

[完整 CI 步骤](.github/workflows/ci.yml) · [隔离任务与清理测试](e2e/worktree-v2.spec.ts) · [验收卡片](src/components/human-acceptance-card.tsx) · [实现复盘](docs/interview/portfolio-interview-pack.md)
