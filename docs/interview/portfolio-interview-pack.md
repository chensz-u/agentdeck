# AgentDeck 面试包

_用于 90 秒演示、失败复盘和 Agent 工程追问。_

---

## 🎯 一句话定位

AgentDeck 是 Codex-first、local-only 的任务控制台：把任务运行、结构化事件、Git Diff Review、隔离 worktree、人工验收和运行摘要连接成可审计闭环。

## 📋 90 秒讲解

1. 注册服务端校验后的本地项目，不接受浏览器任意路径
2. 创建任务并在隔离 worktree 中启动受控 Codex 运行
3. 通过 SSE 查看结构化事件，完成后检查 Git Diff 和 Review
4. 记录人工验收结果，展示由持久化运行数据生成的摘要
5. 指出边界：local-only、固定参数、没有云端多用户和任意 Agent 执行

完整操作见 [90 秒演示脚本](../demo/90-second-demo.md)。

## 🔍 三个失败复盘

### 截图测试污染 Git

- 失败：E2E 删除并重写受版本控制的 PNG
- 根因：把常规验证与作品集资产生成耦合
- 修复：默认写 Playwright 临时输出；只有显式环境变量才更新资产；测试前后比较 Git 状态与 PNG 哈希

### 隔离项目影响 stub 重试计数

- 失败：作品集 E2E 增加一次运行后，旧任务测试的全局 launch 计数发生变化
- 根因：测试适配器把不同工作区的运行混在同一计数器中
- 修复：只统计当前工作区运行，保持真实适配器行为不变

### 浏览器完成事件可能早于订阅

- 风险：先 replay 后订阅会错过 `turn/completed`
- 边界：先建立 SSE 订阅，再回放历史；用事件序号去重，以 `threadId` 关联任务运行

## 🔄 演示降级

| 层级 | 使用内容 | 证明范围 |
| --- | --- | --- |
| Live | 本地 Codex 与真实 Git worktree | 真实运行和 Review |
| Replay | `AGENTDECK_E2E_STUB=1` 浏览器流程 | UI、API 和生命周期集成，不证明模型质量 |
| Static | 截图、CI、PR 和本文件 | 结构、测试与工程决策 |

## 💬 高频追问

- 为什么不用 Prisma？运行时持久化仍是本地 JSON/JSONL，兼容迁移集中在 repository load 边界
- 为什么不是多 Agent 平台？可执行范围刻意只允许 Codex，减少任意命令和路径风险
- 如何知道任务真正结束？关联 `threadId`，以 `turn/completed` 作为完成信号
- 如何避免 SSE 竞态？先订阅、后 replay，并按序号去重
- 如何处理未知服务错误？预期错误使用 typed domain errors，未知错误在路由边界返回安全通用信息
- 如何证明不是截图 Demo？143 个单元测试、7 个真实浏览器流程和 GitHub CI 共同约束
