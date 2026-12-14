import { describe, expect, it } from "vitest";

import { AcceptanceStatus, AgentRunStatus, HumanInputAction, TaskStatus, type Task } from "../../../lib/domain/types";
import { TaskAcceptanceNotFoundError, TaskAcceptanceNotReadyError } from "../../../lib/services/task-acceptance-service";
import {
  createTaskRetryRouteHandlers,
  createTaskHumanInputRouteHandlers,
  createTaskWorktreeCleanupRouteHandlers,
  createTaskMarkDoneRouteHandlers,
  createTaskMarkMergeReadyRouteHandlers,
  createTaskRunRouteHandlers,
  createTaskStopRouteHandlers,
  createTaskAcceptanceRouteHandlers,
} from "../../../lib/api/task-action-handlers";

const context = { params: Promise.resolve({ id: "task-1" }) };

describe("task action routes", () => {
  it("returns accepted for a queued task and allows cancelling before a run exists", async () => {
    const cancelled: string[] = [];
    const handlers = createTaskRunRouteHandlers({
      launch: async (taskId) => ({ taskId, status: "QUEUED" }),
      cancelQueued: async (taskId) => { cancelled.push(taskId); },
    });
    const response = await handlers.POST(new Request("http://localhost"), context);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ taskId: "task-1", status: "QUEUED" });
    expect((await handlers.DELETE(new Request("http://localhost"), context)).status).toBe(204);
    expect(cancelled).toEqual(["task-1"]);
  });

  it("starts the task named by the route parameter", async () => {
    const launched: string[] = [];
    const handlers = createTaskRunRouteHandlers({
      launch: async (id) => {
        launched.push(id);
        return { id: "run-1" };
      },
    });

    const response = await handlers.POST(new Request("http://localhost"), context);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "run-1" });
    expect(launched).toEqual(["task-1"]);
  });

  it("rejects a stop request without a run id", async () => {
    const handlers = createTaskStopRouteHandlers({ stop: async () => undefined });

    const response = await handlers.POST(
      new Request("http://localhost", { method: "POST", body: "{}" }),
      context,
    );

    expect(response.status).toBe(400);
  });

  it("stops the requested run", async () => {
    const stopped: string[] = [];
    const handlers = createTaskStopRouteHandlers({
      stop: async (taskId, runId) => { stopped.push(`${taskId}:${runId}`); },
    });

    const response = await handlers.POST(
      new Request("http://localhost", { method: "POST", body: JSON.stringify({ runId: "run-1" }) }),
      context,
    );

    expect(response.status).toBe(204);
    expect(stopped).toEqual(["task-1:run-1"]);
  });

  it("creates a retry without changing the original task", async () => {
    const retried: string[] = [];
    const retry: Task = {
      id: "task-2", projectId: "project-1", parentTaskId: "task-1", title: "Retry", prompt: "Retry",
      acceptanceCriteria: null, acceptanceStatus: AcceptanceStatus.PENDING, acceptanceNote: null, acceptanceReviewedAt: null,
      status: TaskStatus.TODO, createdAt: new Date(), updatedAt: new Date(),
    };
    const handlers = createTaskRetryRouteHandlers({
      createRetryTask: async (id) => { retried.push(id); return retry; },
    });

    const response = await handlers.POST(new Request("http://localhost"), context);

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: "task-2", parentTaskId: "task-1" });
    expect(retried).toEqual(["task-1"]);
  });

  it("resolves the task's current run server-side and forwards only typed human input", async () => {
    const submitted: unknown[] = [];
    const handlers = createTaskHumanInputRouteHandlers({
      findLatestRun: async () => ({ id: "run-1", taskId: "task-1", agent: "codex", status: AgentRunStatus.RUNNING, pid: 1, exitCode: null, error: null, logPath: null, startedAt: new Date(), finishedAt: null }),
      submit: async (input) => { submitted.push(input); return { id: "audit-1" }; },
    });

    const response = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ requestId: "server-1", action: HumanInputAction.APPROVE }),
    }), context);

    expect(response.status).toBe(200);
    expect(submitted).toEqual([{ taskId: "task-1", runId: "run-1", requestId: "server-1", action: HumanInputAction.APPROVE }]);
  });

  it("accepts structured answers only for a server-issued human-input request", async () => {
    const submitted: unknown[] = [];
    const handlers = createTaskHumanInputRouteHandlers({
      findLatestRun: async () => ({ id: "run-1", taskId: "task-1", agent: "codex", status: AgentRunStatus.RUNNING, pid: 1, exitCode: null, error: null, logPath: null, startedAt: new Date(), finishedAt: null }),
      submit: async (input) => { submitted.push(input); return { id: "audit-1" }; },
    });

    const response = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ requestId: "server-questions", action: HumanInputAction.TEXT, answers: { approach: "Use the first option", scope: "Keep it focused" } }),
    }), context);

    expect(response.status).toBe(200);
    expect(submitted).toEqual([{
      taskId: "task-1", runId: "run-1", requestId: "server-questions", action: HumanInputAction.TEXT,
      answers: { approach: "Use the first option", scope: "Keep it focused" },
    }]);
  });

  it("rejects browser-supplied protocol identifiers on human input", async () => {
    const handlers = createTaskHumanInputRouteHandlers({
      findLatestRun: async () => null,
      submit: async () => ({ id: "audit-1" }),
    });

    const response = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ requestId: "server-1", action: HumanInputAction.APPROVE, threadId: "forged" }),
    }), context);

    expect(response.status).toBe(400);
  });

  it("rejects the server-only REQUEST audit action", async () => {
    const handlers = createTaskHumanInputRouteHandlers({
      findLatestRun: async () => null,
      submit: async () => ({ id: "audit-1" }),
    });

    const response = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ requestId: "server-1", action: HumanInputAction.REQUEST }),
    }), context);

    expect(response.status).toBe(400);
  });

  it("performs merge-ready, done, and clean-worktree actions using only the route task id", async () => {
    const calls: string[] = [];
    const mergeReady = createTaskMarkMergeReadyRouteHandlers({ markMergeReady: async (id) => { calls.push(`merge:${id}`); } });
    const done = createTaskMarkDoneRouteHandlers({ markDone: async (id) => { calls.push(`done:${id}`); } });
    const cleanup = createTaskWorktreeCleanupRouteHandlers({ cleanup: async (id) => { calls.push(`cleanup:${id}`); } });

    expect((await mergeReady.POST(new Request("http://localhost"), context)).status).toBe(204);
    expect((await done.POST(new Request("http://localhost"), context)).status).toBe(204);
    expect((await cleanup.POST(new Request("http://localhost"), context)).status).toBe(204);
    expect(calls).toEqual(["merge:task-1", "done:task-1", "cleanup:task-1"]);
  });

  it("records only valid explicit human acceptance decisions", async () => {
    const received: unknown[] = [];
    const handlers = createTaskAcceptanceRouteHandlers({
      record: async (taskId, input) => { received.push({ taskId, ...input }); },
    });

    const accepted = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ status: AcceptanceStatus.PASSED, note: "人工检查通过" }),
    }), context);
    const invalid = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ status: AcceptanceStatus.PENDING }),
    }), context);

    expect(accepted.status).toBe(204);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Invalid acceptance payload" });
    expect(received).toEqual([{ taskId: "task-1", status: AcceptanceStatus.PASSED, note: "人工检查通过" }]);
  });

  it("returns clear 404 and conflict responses from human acceptance", async () => {
    const missing = createTaskAcceptanceRouteHandlers({
      record: async () => { throw new TaskAcceptanceNotFoundError("task-1"); },
    });
    const unavailable = createTaskAcceptanceRouteHandlers({
      record: async () => { throw new TaskAcceptanceNotReadyError("task-1"); },
    });
    const request = () => new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ status: AcceptanceStatus.FAILED }),
    });

    const missingResponse = await missing.POST(request(), context);
    const unavailableResponse = await unavailable.POST(request(), context);

    expect(missingResponse.status).toBe(404);
    await expect(missingResponse.json()).resolves.toEqual({ error: "Task task-1 was not found" });
    expect(unavailableResponse.status).toBe(409);
    await expect(unavailableResponse.json()).resolves.toEqual({ error: "Task task-1 is not ready for human acceptance" });
  });

  it("rejects malformed JSON before calling the acceptance service", async () => {
    const handlers = createTaskAcceptanceRouteHandlers({ record: async () => undefined });

    const response = await handlers.POST(new Request("http://localhost", { method: "POST", body: "{" }), context);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid JSON body" });
  });

  it("returns a safe 500 instead of exposing an unexpected persistence error", async () => {
    const handlers = createTaskAcceptanceRouteHandlers({
      record: async () => { throw new Error("disk write failed at C:\\secret\\data.json"); },
    });

    const response = await handlers.POST(new Request("http://localhost", {
      method: "POST", body: JSON.stringify({ status: AcceptanceStatus.PASSED }),
    }), context);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "Unable to record human acceptance" });
  });
});
