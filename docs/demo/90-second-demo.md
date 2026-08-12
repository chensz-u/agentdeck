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

> Passing acceptance stores an operator review note in local JSON. It does not mark the task done, commit, merge, push, open a pull request, or call a cloud service.

## Evidence and truthfulness notes

- The committed PNG is captured from the real rendered `TaskRunSummary` component by Playwright, not assembled by hand.
- `controlled-e2e` is intentionally visible in the screenshot. It proves the deterministic browser workflow; it is not evidence that a real Codex CLI or model completed the fixture task.
- Runtime metadata remains local JSON/JSONL. Prisma is not active, and AgentDeck has no database or cloud synchronization in this version.
- Codex is the only runnable production adapter. Other Agent names in the catalog are unavailable placeholders, not a multi-Agent orchestration feature.
