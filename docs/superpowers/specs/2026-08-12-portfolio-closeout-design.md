# AgentDeck Portfolio Closeout Design

## Goal

Turn the current local MVP into a reviewable personal-repository release without expanding its trust boundary or pretending it is a multi-user production service.

## Scope

- Preserve the accepted task-acceptance and run-summary implementation already checkpointed on this branch.
- Make the installed dependency tree match `package-lock.json`, especially Vitest 3.2.7.
- Add GitHub CI for unit tests, lint, build, and the existing controlled Playwright suite.
- Add a tracked product screenshot and a timed 90-second demonstration script based on the existing E2E stub mode.
- Update the README with an evidence-first demo path and explicit local-only limitations.

## Non-goals

- No cloud sync, accounts, remote command execution, automatic Git publishing, or additional runnable Agent adapters.
- No Prisma migration. The current JSON/JSONL persistence model remains the runtime truth.
- No redesign of the task lifecycle beyond the already implemented acceptance record.

## Verification

The release is acceptable only after a clean `npm ci` executes Vitest 3.2.7 and `npm test`, `npm run lint`, `npm run build`, `npx playwright test`, and `git diff --check` succeed. The screenshot must be generated from the controlled E2E environment and contain no user repository paths or secrets.

## Publication

Push `agent/portfolio-closeout-20260812` to `chenyi-c/agentdeck` and open a draft pull request against `master` with exact verification evidence and known limitations.
