import { beforeAll, describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AcceptanceStatus, AgentRunStatus, ExecutionMode, TaskStatus } from "../lib/domain/types";
import { acceptanceCriteriaText, acceptanceStatusText, agentNameText, TaskRunSummary, type TaskRunSummaryData } from "./task-run-summary";

beforeAll(() => {
  (globalThis as typeof globalThis & { React: typeof React }).React = React;
});

function summary(overrides: Partial<TaskRunSummaryData> = {}): TaskRunSummaryData {
  return {
    title: "摘要任务",
    status: TaskStatus.REVIEW,
    executionMode: ExecutionMode.CURRENT_WORKSPACE,
    agent: { id: "codex", version: "0.1.0", availability: null },
    run: null,
    changedFileCount: null,
    acceptance: { criteria: null, status: AcceptanceStatus.PENDING, note: null, reviewedAt: null },
    ...overrides,
  };
}

describe("task run summary labels", () => {
  it("shows clear empty states for missing criteria and pending acceptance", () => {
    expect(acceptanceCriteriaText(null)).toBe("未填写验收标准");
    expect(acceptanceStatusText(AcceptanceStatus.PENDING)).toBe("未验收");
  });

  it("shows an explicit human acceptance result", () => {
    expect(acceptanceStatusText(AcceptanceStatus.PASSED)).toBe("人工验收通过");
    expect(agentNameText("codex")).toBe("Codex");
  });

  it("renders start time, finish time, and duration for a completed run", () => {
    const markup = renderToStaticMarkup(React.createElement(TaskRunSummary, {
      summary: summary({ run: {
        startedAt: "2026-08-11T01:00:00.000Z", finishedAt: "2026-08-11T01:01:00.000Z", durationMs: 60_000,
        status: AgentRunStatus.SUCCEEDED, exitCode: 0, error: null,
      } }),
    }));

    expect(markup).toContain("开始：");
    expect(markup).toContain("结束：");
    expect(markup).toContain("耗时：1 分 0 秒");
  });

  it("renders an active run without an invented finish time", () => {
    const markup = renderToStaticMarkup(React.createElement(TaskRunSummary, {
      summary: summary({ run: {
        startedAt: "2026-08-11T01:00:00.000Z", finishedAt: null, durationMs: null,
        status: AgentRunStatus.RUNNING, exitCode: null, error: null,
      } }),
    }));

    expect(markup).toContain("开始：");
    expect(markup).toContain("进行中");
    expect(markup).not.toContain("结束：");
    expect(markup).not.toContain("耗时：");
  });

  it("distinguishes an unavailable diff record from a known empty diff", () => {
    const unavailable = renderToStaticMarkup(React.createElement(TaskRunSummary, { summary: summary({ changedFileCount: null }) }));
    const empty = renderToStaticMarkup(React.createElement(TaskRunSummary, { summary: summary({ changedFileCount: 0 }) }));

    expect(unavailable).toContain("暂无变更记录");
    expect(empty).toContain("0 个变更文件");
  });

  it("renders multiline criteria and acceptance notes in preserve-lines elements", () => {
    const markup = renderToStaticMarkup(React.createElement(TaskRunSummary, {
      summary: summary({ acceptance: {
        criteria: "第一行\n第二行", status: AcceptanceStatus.PASSED, note: "已检查\n可发布", reviewedAt: null,
      } }),
    }));

    expect(markup).toContain("summary-preserve-lines");
    expect(markup).toContain("第一行\n第二行");
    expect(markup).toContain("已检查\n可发布");
  });
});
