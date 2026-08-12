import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

const evidencePath = resolve("docs/assets/agentdeck-acceptance-summary.png");

function createGitFixture(): string {
  const directory = mkdtempSync(join(tmpdir(), "agentdeck-e2e-portfolio-"));
  execFileSync("git", ["init", "--quiet"], { cwd: directory });
  execFileSync("git", ["config", "user.email", "e2e@example.test"], { cwd: directory });
  execFileSync("git", ["config", "user.name", "E2E"], { cwd: directory });
  writeFileSync(join(directory, "baseline.txt"), "portfolio baseline\n");
  execFileSync("git", ["add", "baseline.txt"], { cwd: directory });
  execFileSync("git", ["commit", "--quiet", "-m", "baseline"], { cwd: directory });
  return directory;
}

test("records acceptance and captures the rendered run-summary evidence", async ({ page }, testInfo) => {
  const fixture = createGitFixture();

  try {
    await page.goto("/projects");
    await page.getByLabel("项目名称").fill("AgentDeck portfolio evidence");
    await page.getByLabel("本地项目路径").fill(fixture);
    await page.getByRole("button", { name: "登记项目" }).click();

    await page.getByLabel("任务标题").fill("Ship acceptance evidence");
    await page.getByLabel("任务说明").fill("Run the controlled local-only portfolio flow.");
    await page.getByLabel("验收标准（可选）").fill("受控 Codex 运行完成\n摘要显示 3 个变更文件\n人工验收记录为通过");
    await page.getByLabel("隔离 Worktree").check();
    await page.getByRole("button", { name: "创建任务" }).click();
    await page.getByRole("link", { name: "Ship acceptance evidence" }).click();

    await page.getByRole("button", { name: "运行任务" }).click();
    await expect(page.locator(".task-command-header").getByLabel("AWAITING_INPUT")).toBeVisible();
    await page.getByLabel(/Approach/).fill("Contained local-only flow");
    await page.getByLabel(/Scope/).fill("Only this task");
    await page.getByRole("button", { name: "继续任务" }).click();
    await expect(page.locator(".task-command-header").getByLabel("REVIEW")).toBeVisible();

    await page.getByLabel("验收说明（可选）").fill("已核对受控运行、3 个变更文件与本地审查边界。");
    await page.getByRole("button", { name: "记录人工验收" }).click();

    const summary = page.locator(".task-run-summary");
    await expect(summary.getByText("人工验收通过", { exact: true })).toBeVisible();
    await expect(summary.getByText("3 个变更文件", { exact: true })).toBeVisible();
    await expect(summary.getByText("Codex · controlled-e2e", { exact: true })).toBeVisible();
    await expect(summary.getByText("已正常退出（0）", { exact: true })).toBeVisible();
    const screenshotPath = testInfo.outputPath("agentdeck-acceptance-summary.png");
    await summary.screenshot({ path: screenshotPath });
    expect(statSync(screenshotPath).size, "the rendered summary screenshot should not be empty").toBeGreaterThan(0);

    if (process.env.AGENTDECK_UPDATE_PORTFOLIO_ASSETS === "1") {
      mkdirSync(resolve("docs/assets"), { recursive: true });
      copyFileSync(screenshotPath, evidencePath);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true, maxRetries: 3 });
  }
});
