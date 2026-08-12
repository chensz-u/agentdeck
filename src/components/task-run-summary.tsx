import React from "react";

import { AcceptanceStatus, ExecutionMode, TaskStatus, type AgentAvailability, type AgentRunStatus } from "../lib/domain/types";
import { StatusBadge } from "./status-badge";

export type TaskRunSummaryData = {
  title: string;
  status: TaskStatus;
  executionMode: ExecutionMode;
  agent: { id: string; version: string | null; availability: AgentAvailability | null };
  run: { startedAt: string | null; finishedAt: string | null; durationMs: number | null; status: AgentRunStatus; exitCode: number | null; error: string | null } | null;
  changedFileCount: number | null;
  acceptance: { criteria: string | null; status: AcceptanceStatus; note: string | null; reviewedAt: string | null };
};

export function acceptanceCriteriaText(criteria: string | null): string {
  return criteria ?? "未填写验收标准";
}

export function acceptanceStatusText(status: AcceptanceStatus): string {
  if (status === AcceptanceStatus.PASSED) return "人工验收通过";
  if (status === AcceptanceStatus.FAILED) return "人工验收未通过";
  return "未验收";
}

export function agentNameText(id: string): string {
  if (id === "codex") return "Codex";
  if (id === "claude-code") return "Claude Code";
  if (id === "opencode") return "OpenCode";
  if (id === "cline") return "Cline";
  if (id === "custom-cli") return "自定义 CLI";
  return id;
}

export function TaskRunSummary({ summary }: { summary: TaskRunSummaryData }) {
  return <section className="surface task-run-summary" aria-labelledby="run-summary-heading">
    <div className="card-heading"><div><p className="eyebrow">运行摘要</p><h2 id="run-summary-heading">{summary.title}</h2></div><div className="summary-status"><StatusBadge status={summary.status} /><span>{acceptanceStatusText(summary.acceptance.status)}</span></div></div>
    <dl className="metadata-grid summary-metadata">
      <div><dt>执行模式</dt><dd>{summary.executionMode === ExecutionMode.ISOLATED_WORKTREE ? "隔离 Worktree" : "当前工作区"}</dd></div>
      <div><dt>Agent</dt><dd>{agentNameText(summary.agent.id)}{summary.agent.version ? ` · ${summary.agent.version}` : " · 版本未检测"}</dd></div>
      <div><dt>运行时间</dt><dd>{runTimeText(summary.run)}</dd></div>
      <div><dt>运行结果</dt><dd>{runResultText(summary.run)}</dd></div>
      <div><dt>变更文件</dt><dd>{summary.changedFileCount === null ? "暂无变更记录" : `${summary.changedFileCount} 个变更文件`}</dd></div>
      <div><dt>人工验收时间</dt><dd>{formatTime(summary.acceptance.reviewedAt) ?? "未验收"}</dd></div>
      <div className="summary-wide"><dt>任务验收标准</dt><dd className="summary-preserve-lines">{acceptanceCriteriaText(summary.acceptance.criteria)}</dd></div>
      <div className="summary-wide"><dt>人工验收说明</dt><dd className="summary-preserve-lines">{summary.acceptance.note ?? "未填写验收说明"}</dd></div>
    </dl>
  </section>;
}

function runTimeText(run: TaskRunSummaryData["run"]): string {
  if (!run) return "尚未启动";
  const startedAt = formatTime(run.startedAt);
  if (!startedAt) return "时间未记录";
  const finishedAt = formatTime(run.finishedAt);
  if (!finishedAt) {
    return run.status === "RUNNING" ? `开始：${startedAt} · 进行中` : `开始：${startedAt} · 结束时间未记录`;
  }
  return `开始：${startedAt} · 结束：${finishedAt} · 耗时：${formatDuration(run.durationMs)}`;
}

function runResultText(run: TaskRunSummaryData["run"]): string {
  if (!run) return "尚无运行结果";
  if (run.error) return `失败：${run.error.slice(0, 120)}`;
  if (run.exitCode !== null) return run.exitCode === 0 ? "已正常退出（0）" : `退出码 ${run.exitCode}`;
  return run.status === "RUNNING" ? "运行中" : run.status;
}

function formatTime(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" }).format(date);
}

function formatDuration(durationMs: number | null): string {
  if (durationMs === null || durationMs < 0) return "耗时未记录";
  const seconds = Math.floor(durationMs / 1_000);
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}
