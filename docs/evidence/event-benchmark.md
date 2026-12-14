# 写入 10,000 条事件后，断线重连要读多少条？

同一台 Windows 机器，Node.js v24.11.1，两个版本各运行一次。脚本为每轮创建空的临时目录，向同一个运行顺序追加 10,000 条短文本事件，再从序号 8,000 请求回放。每次追加都等待完成，脚本检查写入和回放的序号是否连续。

| 实现 | 写入总耗时 | 单次追加 P95 | 回放返回条数 |
| --- | ---: | ---: | ---: |
| [旧版 JSONL](https://github.com/chensz-u/agentdeck/commit/4ff2c465160f2dc8f662896836656f1602adb2ce) | 38,659.07 ms | 7.2624 ms | 10,000 |
| [V2 SQLite](../../src/lib/services/run-event-store.ts) | 4,349.18 ms | 0.5803 ms | 2,000 |

旧版追加时需要解析已有日志，回放时返回全量历史。新版使用 SQLite 的联合主键查找最新序号和指定范围的事件。此处测量存储层，耗时受磁盘、缓存和事件大小影响，不含网络、浏览器渲染或 Codex 执行时间。[路由测试](../../src/app/api/runs/%5Bid%5D/events/route.test.ts)另外验证 SSE 游标和实时推送之间的衔接。

## 复现

使用包含上述旧提交的 Git 仓库。在项目根目录安装依赖并执行两次[同一脚本](../../scripts/benchmark-events.ts)。旧版代码通过 `git show` 读取，脚本会清理自己的临时目录。

```sh
npm ci
npx --no-install vite-node scripts/benchmark-events.ts --baseline
npx --no-install vite-node scripts/benchmark-events.ts
```

项目 CI 使用 Node.js 22。第一次使用内置的 `node:sqlite` 时，部分 Node 版本会显示实验性功能提示。
