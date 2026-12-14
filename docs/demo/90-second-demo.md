# AgentDeck Focus: 90-second portfolio demo

This demo shows the local review loop: create a task with acceptance criteria, run it in an isolated worktree, inspect the saved result, and record a human decision. It does not require a cloud account or a live Codex run.

## Before recording

```powershell
npm ci
npx playwright install chromium
npx playwright test e2e/portfolio-evidence.spec.ts
```

The Playwright test starts AgentDeck on `127.0.0.1:3200`, creates a disposable local Git repository, and uses the repository's controlled `AGENTDECK_E2E_STUB=1` adapter. By default, it writes the rendered summary only to Playwright's per-test temporary output and leaves the working tree unchanged.

Refresh the tracked [`../assets/agentdeck-acceptance-summary.png`](../assets/agentdeck-acceptance-summary.png) only when intentionally updating portfolio evidence:

```powershell
$env:AGENTDECK_UPDATE_PORTFOLIO_ASSETS = "1"
npx playwright test e2e/portfolio-evidence.spec.ts
Remove-Item Env:AGENTDECK_UPDATE_PORTFOLIO_ASSETS
```

## Talk track

**0:00–0:15 — State the boundary**

> AgentDeck Focus is a local, single-user console for registered Git repositories. The browser never supplies an arbitrary command or working directory, and this recorded path uses a deterministic test stub rather than claiming a live Codex execution.

**0:15–0:35 — Create the review contract**

> The task includes explicit acceptance criteria and selects an isolated worktree. AgentDeck derives the branch, baseline, and worktree path on the server, so the task cannot redirect Git operations from the browser.

**0:35–0:55 — Show the controlled run**

> The local stub emits the same persisted run events and human-input request that the UI consumes. After the two answers are submitted, it creates staged, unstaged, and untracked fixture changes and moves the task to review.

**0:55–1:15 — Review evidence**

> The summary reports the execution mode, controlled adapter version, timing, exit result, and three changed files. The diff remains baseline-relative, and the output panel is read-only.

**1:15–1:30 — Record the human decision**

> Passing acceptance stores the operator’s review note in SQLite. The task stays in review until the operator decides what to do with the changes.

## Alternate demo · Queueing and recovery

Use the controlled adapter to demonstrate scheduling without launching real Codex processes. Run these from the repository root after installing dependencies and Chromium.

```powershell
npx playwright test e2e/task-run.spec.ts --headed
npm test -- src/lib/services/run-scheduler.test.ts
```

1. **0–30 seconds** · The [browser test](../../e2e/task-run.spec.ts) starts a task in the current workspace. A second submission for the same directory returns HTTP 202. Open **运行队列** on the dashboard to see the waiting task and the number of occupied slots. Two assignments to the same current workspace run in sequence even when another slot is available.
2. **30–55 seconds** · Open **Same workspace** and choose **取消排队**. This removes the queued task before any process starts. Switch back to the first task, stop its process, choose **创建重试任务**, and run the new task. Its parent retains the cancellation record.
3. **55–90 seconds** · Show the [scheduling tests](../../src/lib/services/run-scheduler.test.ts). The controlled adapter receives ten submissions for separate workspaces, reaches a peak of three active runs and starts them in submission order. Another case reopens the SQLite database with an interrupted run and two queued tasks. The interrupted run is marked failed, and only the two waiting tasks resume, in their original order.

The default limit is three. Set `AGENTDECK_MAX_CONCURRENCY` to a positive integer before starting the server to change it. The scheduler selects the oldest eligible task. An isolated worktree gets its own directory, and a process waiting for human input still occupies a slot. The restart test exercises stored state recovery, without attempting to reattach to a previous process.

## Evidence and truthfulness notes

- The committed PNG is captured from the real rendered `TaskRunSummary` component by Playwright, not assembled by hand.
- `controlled-e2e` is intentionally visible in the screenshot. It proves the deterministic browser workflow; it is not evidence that a real Codex CLI or model completed the fixture task.
- Runtime metadata and ordered run events share a local SQLite database. Existing JSON and JSONL histories can be imported. The demo does not sync data to a cloud service.
- Codex is the only runnable production adapter. Other Agent names in the catalog are unavailable placeholders, not a multi-Agent orchestration feature.
