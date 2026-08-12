# AgentDeck Portfolio Closeout Implementation Plan

> **Execution note:** Follow this plan task-by-task with test-first changes and fresh verification before publishing.

**Goal:** Turn the existing task-acceptance and run-summary work into a reproducible portfolio release with dependency consistency, CI, browser evidence, and a 90-second demo.

**Architecture:** Keep AgentDeck local-only and retain the existing repository/service/route boundaries. This closeout adds verification and presentation assets around the already-implemented acceptance flow; it does not introduce cloud persistence, multi-agent orchestration, or a new database.

**Tech Stack:** Next.js, React, TypeScript, Vitest, Playwright, GitHub Actions.

---

### Task 1: Establish a clean dependency baseline

**Files:**
- Verify: `package.json`
- Verify: `package-lock.json`

**Step 1: Reinstall exactly from the lockfile**

Run: `npm ci`

Expected: exit 0 with no lockfile mutation.

**Step 2: Confirm the executed Vitest version**

Run: `npm exec vitest -- --version`

Expected: the version matches the lockfile and `package.json` declaration.

**Step 3: Run the current unit baseline**

Run: `npm test -- --reporter=dot`

Expected: all existing tests pass before new work.

### Task 2: Add a reproducible CI gate

**Files:**
- Create: `.github/workflows/ci.yml`

**Step 1: Add the workflow**

Use Node 22 and explicit commands:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 22
    cache: npm
- run: npm ci
- run: npm test -- --reporter=dot
- run: npm run lint
- run: npm run build
- run: npx playwright install --with-deps chromium
- run: npx playwright test
```

**Step 2: Validate the workflow locally where possible**

Run: `npm ci && npm test -- --reporter=dot && npm run lint && npm run build`

Expected: exit 0 for every command.

### Task 3: Prove the acceptance flow in a rendered browser

**Files:**
- Modify: `e2e/task-run.spec.ts`
- Create: `e2e/portfolio-evidence.spec.ts`
- Create: `docs/assets/agentdeck-acceptance-summary.png`

**Step 1: Write the failing browser assertion**

Extend the stub-backed flow to:

```ts
await page.getByRole("button", { name: /approve/i }).click();
await expect(page.getByText(/accepted/i)).toBeVisible();
await expect(page.getByText(/changed files/i)).toBeVisible();
```

Run: `npx playwright test e2e/portfolio-evidence.spec.ts`

Expected: FAIL until selectors and the controlled screenshot state are implemented correctly.

**Step 2: Implement the smallest deterministic evidence flow**

Reuse the existing E2E stub and the real rendered acceptance/summary components. Save a screenshot only after the final state is visible.

**Step 3: Re-run the focused browser test**

Run: `npx playwright test e2e/portfolio-evidence.spec.ts`

Expected: PASS and the PNG is generated at the documented path.

### Task 4: Add the 90-second interview demo

**Files:**
- Create: `docs/demo/90-second-demo.md`
- Modify: `README.md`

**Step 1: Document an exact, timed script**

Cover setup, task execution, review evidence, human acceptance, and run summary. State that the browser is backed by deterministic local E2E fixtures when used without a live Codex process.

**Step 2: Add README evidence links**

Link the demo, screenshot, CI workflow, and core implementation files. Avoid claiming hosted or multi-user capabilities.

**Step 3: Check Markdown references**

Run: `git diff --check`

Expected: exit 0 and every linked local file exists.

### Task 5: Full verification and publication readiness

**Files:**
- Verify: all changed files

**Step 1: Run all repository gates**

Run:

```powershell
npm ci
npm test -- --reporter=dot
npm run lint
npm run build
npx playwright test
git diff --check
```

Expected: all commands exit 0.

**Step 2: Review scope**

Run: `git status --short` and `git diff --stat master...HEAD`

Expected: only the approved acceptance/summary checkpoint plus closeout evidence and CI changes.

**Step 3: Commit**

```powershell
git add .github README.md docs e2e
git commit -m "docs: add reproducible AgentDeck portfolio demo"
```

**Step 4: Push and open a draft PR**

Push `agent/portfolio-closeout-20260812` to the personal repository and open a draft PR against `master`, including exact verification evidence.
