"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ConsoleShell } from "../components/console-shell";
import { TaskStatus } from "../lib/domain/types";
import { StatusBadge } from "../components/status-badge";

const visibleStatuses = [TaskStatus.RUNNING, TaskStatus.AWAITING_INPUT, TaskStatus.REVIEW, TaskStatus.MERGE_READY, TaskStatus.FAILED, TaskStatus.DONE];

type Dashboard = {
  counts: Record<TaskStatus, number>;
  queue: { active: number; limit: number; waiting: Array<{ id: string; title: string }> };
};

export default function Home() {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const { counts, queue } = dashboard ?? {};

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch("/api/dashboard", { signal: controller.signal });
        if (!response.ok) throw new Error("Dashboard unavailable");
        const next: Dashboard = await response.json();
        setDashboard(next);
        setUnavailable(false);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, []);

  return (
    <ConsoleShell title="任务概览" meta="本地项目的 Codex 工作队列">
      <section className="workspace-heading">
        <div><p className="eyebrow">工作台</p><h1>下一步，清晰可见。</h1></div>
        <p>优先处理阻塞、失败与待审查任务。所有任务、日志和 Git 审查均保留在本机。</p>
      </section>
      <section className="metric-grid" aria-label="任务状态概览">
        {visibleStatuses.map((status) => (
          <article className="metric-card" key={status}>
            <StatusBadge status={status} />
            <strong>{counts?.[status] ?? "—"}</strong>
            <span>个任务</span>
          </article>
        ))}
      </section>
      {unavailable && <p role="alert" className="form-error">暂时无法刷新任务状态，正在重试。</p>}
      {queue && <section className="run-queue" aria-labelledby="run-queue-heading">
        <div className="queue-heading">
          <h2 id="run-queue-heading">运行队列</h2>
          <span>已占用 {queue.active} / {queue.limit} 个名额 · 排队 {queue.waiting.length}</span>
        </div>
        <p>共用同一工作区的任务依次运行。等待人工回复的任务仍占用名额。</p>
        {queue.waiting.length > 0 && <ol>
          {queue.waiting.map((task) => <li key={task.id}><Link href={`/tasks/${task.id}`}>{task.title}</Link></li>)}
        </ol>}
      </section>}
      <section className="overview-callout">
        <div><span className="callout-icon" aria-hidden="true">↗</span><div><h2>从一个本地项目开始</h2><p>登记 Git 仓库后，即可创建任务、选择隔离 Worktree，并在完成后进行基线审查。</p></div></div>
        <Link className="button-link" href="/projects">管理项目</Link>
      </section>
    </ConsoleShell>
  );
}
