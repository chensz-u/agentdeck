import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodexAdapter, CodexRunCompletion, CodexRunRequest } from "../codex/codex-adapter";
import { AgentRunStatus, ExecutionMode, TaskStatus, type Task } from "../domain/types";
import { LocalRepository } from "../server/local-repository";
import { RunService } from "./run-service";
import { RunScheduler } from "./run-scheduler";
import { TaskService } from "./task-service";

class ControlledAdapter implements CodexAdapter {
  readonly starts: string[] = [];
  readonly live = new Map<string, (result: CodexRunCompletion) => void>();
  peak = 0;

  async launch({ runId, prompt }: CodexRunRequest) {
    this.starts.push(prompt);
    if (prompt === "fail to launch") throw new Error("process unavailable");
    const completed = new Promise<CodexRunCompletion>((resolve) => this.live.set(runId, resolve));
    this.peak = Math.max(this.peak, this.live.size);
    return { pid: null, completed };
  }

  finish(runId: string, exitCode = 0) {
    const resolve = this.live.get(runId);
    if (!resolve) throw new Error("No active run");
    this.live.delete(runId);
    resolve({ exitCode });
  }

  async stop(runId: string) { this.finish(runId, 1); }
  async respondToHumanInput() {}
}

const directories: string[] = [];
const repositories: LocalRepository[] = [];

afterEach(async () => {
  for (const repo of repositories.splice(0)) repo.events.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function fixture(limit = 3, existingPath?: string) {
  const path = existingPath ?? join(await mkdtemp(join(tmpdir(), "agentdeck-scheduler-")), "data.json");
  if (!existingPath) directories.push(dirname(path));
  const repository = new LocalRepository(path);
  repositories.push(repository);
  const tasks = new TaskService(repository);
  const adapter = new ControlledAdapter();
  const runs = new RunService({
    repository, adapter, events: repository.events,
    git: { getChangedPaths: async () => [], getDiff: async () => "" },
    worktrees: { create: async () => { throw new Error("worktree setup failed"); } },
  });
  const scheduler = new RunScheduler(repository, runs, limit);
  async function create(prompt: string, workspace = prompt, mode = ExecutionMode.CURRENT_WORKSPACE) {
    const project = await repository.createProject({ name: prompt, path: workspace, isGitRepository: true });
    return tasks.createTask({ projectId: project.id, title: prompt, prompt, executionMode: mode });
  }
  async function waitForStatus(task: Task, status: TaskStatus) {
    await vi.waitFor(async () => expect((await repository.findTask(task.id))?.status).toBe(status));
  }
  return { path, tasks, create, repository, adapter, scheduler, runs, waitForStatus };
}

describe("durable run scheduling", () => {
  it("returns the persisted failure when an immediate launch cannot start the adapter", async () => {
    const { create, scheduler, repository } = await fixture();
    const task = await create("fail to launch");
    const attempt = await scheduler.launch(task.id);
    expect(attempt).toMatchObject({ status: AgentRunStatus.FAILED, error: "process unavailable" });
    expect(attempt).toEqual(await repository.findLatestRun(task.id));
  });

  it("runs ten simultaneous submissions in FIFO order with at most three active processes", async () => {
    const { create, adapter, scheduler, repository, waitForStatus } = await fixture();
    const tasks = await Promise.all(Array.from({ length: 10 }, (_, i) => create("task-" + i)));
    const results = await Promise.all(tasks.map((task) => scheduler.launch(task.id)));
    expect(adapter.starts).toEqual(["task-0", "task-1", "task-2"]);
    expect(results.slice(3).every((r) => r.status === TaskStatus.QUEUED)).toBe(true);
    await expect(scheduler.launch(tasks[5].id)).rejects.toThrow(/ready|QUEUED/);
    for (const [index, task] of tasks.entries()) {
      await waitForStatus(task, TaskStatus.RUNNING);
      const run = await repository.findLatestRun(task.id);
      adapter.finish(run!.id, index === 1 ? 1 : 0);
      await waitForStatus(task, index === 1 ? TaskStatus.FAILED : TaskStatus.REVIEW);
    }
    expect(adapter.starts).toEqual(tasks.map((task) => task.prompt));
    expect(adapter.peak).toBe(3);
    expect(adapter.live.size).toBe(0);
  });

  it("serializes a shared path even across registrations, allows other paths and cancels without starting a process", async () => {
    const { create, adapter, scheduler, repository, runs, waitForStatus } = await fixture();
    const [first, waiting, cancel, other] = await Promise.all([
      create("first", "repo"), create("waiting", "repo"), create("cancel", "repo"), create("other"),
    ]);
    await Promise.all([first, waiting, cancel, other].map((task) => scheduler.launch(task.id)));
    expect(adapter.starts).toEqual(["first", "other"]);
    await scheduler.cancelQueued(cancel.id);
    expect(await repository.findLatestRun(cancel.id)).toBeNull();
    await waitForStatus(cancel, TaskStatus.CANCELLED);
    await expect(scheduler.cancelQueued(first.id)).rejects.toThrow();
    await runs.stopTask(first.id, (await repository.findLatestRun(first.id))!.id);
    await waitForStatus(first, TaskStatus.CANCELLED);
    await waitForStatus(waiting, TaskStatus.RUNNING);
    expect(adapter.starts).toEqual(["first", "other", "waiting"]);
    for (const runId of adapter.live.keys()) adapter.finish(runId);
    await waitForStatus(waiting, TaskStatus.REVIEW);
    await waitForStatus(other, TaskStatus.REVIEW);
  });

  it("continues after adapter and worktree startup failures and permits an explicit retry", async () => {
    const { create, adapter, scheduler, tasks, waitForStatus } = await fixture(1);
    const first = await create("first");
    const fail = await create("fail to launch");
    const isolated = await create("isolated", "repo", ExecutionMode.ISOLATED_WORKTREE);
    const last = await create("last");
    await Promise.all([first, fail, isolated, last].map((task) => scheduler.launch(task.id)));
    adapter.finish([...adapter.live.keys()][0]);
    await waitForStatus(last, TaskStatus.RUNNING);
    await waitForStatus(fail, TaskStatus.FAILED);
    await waitForStatus(isolated, TaskStatus.WORKTREE_FAILED);
    expect(adapter.starts).toEqual(["first", "fail to launch", "last"]);
    const retry = await tasks.createRetryTask(isolated.id);
    expect(retry).toMatchObject({ parentTaskId: isolated.id, status: TaskStatus.TODO, worktreeId: null });
    adapter.finish([...adapter.live.keys()][0]);
    await waitForStatus(last, TaskStatus.REVIEW);
  });

  it("resumes queued work in submission order without retrying interrupted processes", async () => {
    const original = await fixture(1);
    const [first, second, third] = await Promise.all(["first", "second", "third"].map((title) => original.create(title)));
    await Promise.all([first, third, second].map((task) => original.scheduler.launch(task.id)));
    original.repository.events.close();
    const restarted = await fixture(1, original.path);
    await restarted.scheduler.restore();
    await restarted.waitForStatus(first, TaskStatus.FAILED);
    expect(await restarted.repository.findLatestRun(first.id)).toMatchObject({ status: AgentRunStatus.FAILED });
    await restarted.waitForStatus(third, TaskStatus.RUNNING);
    expect(restarted.adapter.starts).toEqual(["third"]);
    restarted.adapter.finish([...restarted.adapter.live.keys()][0]);
    await restarted.waitForStatus(second, TaskStatus.RUNNING);
    expect(restarted.adapter.starts).toEqual(["third", "second"]);
    restarted.adapter.finish([...restarted.adapter.live.keys()][0]);
    await restarted.waitForStatus(second, TaskStatus.REVIEW);
  });
});
