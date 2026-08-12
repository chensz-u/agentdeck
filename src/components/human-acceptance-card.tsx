"use client";

import { useState } from "react";

import { AcceptanceStatus, TaskStatus } from "../lib/domain/types";
import { acceptanceStatusText } from "./task-run-summary";

const reviewableStatuses = new Set<TaskStatus>([
  TaskStatus.REVIEW, TaskStatus.MERGE_READY, TaskStatus.DONE, TaskStatus.CLEANED,
  TaskStatus.FAILED, TaskStatus.WORKTREE_FAILED, TaskStatus.CANCELLED,
]);

export function HumanAcceptanceCard({ taskId, taskStatus, acceptance, onChanged }: {
  taskId: string;
  taskStatus: TaskStatus;
  acceptance: { status: AcceptanceStatus; note: string | null };
  onChanged: () => Promise<void>;
}) {
  const [decision, setDecision] = useState<AcceptanceStatus>(acceptance.status === AcceptanceStatus.PENDING ? AcceptanceStatus.PASSED : acceptance.status);
  const [note, setNote] = useState(acceptance.note ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = reviewableStatuses.has(taskStatus);

  async function submit() {
    setPending(true); setError(null);
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/acceptance`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: decision, ...(note.trim() ? { note } : {}) }),
      });
      if (!response.ok) {
        const body = await response.json() as { error?: string };
        throw new Error(body.error ?? "无法记录人工验收");
      }
      await onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "无法记录人工验收");
    } finally { setPending(false); }
  }

  return <section className="surface human-acceptance-card" aria-labelledby="human-acceptance-heading">
    <div className="card-heading"><div><p className="eyebrow">人工验收</p><h2 id="human-acceptance-heading">{acceptanceStatusText(acceptance.status)}</h2></div><span className="card-note">仅记录审查结论</span></div>
    {!enabled ? <p className="muted">任务仍在执行或尚未进入审查阶段，暂不能记录人工验收。</p> : <div className="human-acceptance-form">
      <label>验收结论<select value={decision} onChange={(event) => setDecision(event.target.value as AcceptanceStatus)} disabled={pending}><option value={AcceptanceStatus.PASSED}>通过</option><option value={AcceptanceStatus.FAILED}>未通过</option></select></label>
      <label>验收说明（可选）<textarea rows={3} value={note} maxLength={4_000} onChange={(event) => setNote(event.target.value)} placeholder="记录人工检查的依据或待改进项。" /></label>
      <button type="button" disabled={pending} onClick={() => void submit()}>{pending ? "正在记录…" : "记录人工验收"}</button>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
