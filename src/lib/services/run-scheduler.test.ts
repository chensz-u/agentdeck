import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CodexAdapter, CodexRunCompletion, CodexRunRequest } from "../codex/codex-adapter";
import { AgentRunStatus, ExecutionMode, HumanInputDeliveryStatus, RunInputState, TaskStatus, type Task } from "../domain/types";
import { LocalRepository } from "../server/local-repository";
import { HumanInputService } from "./human-input-service";
import { RunEventBus } from "./run-event-bus";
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
  vi.restoreAllMocks();
  for (const repo of repositories.splice(0)) repo.events.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function fixture(limit = 3, existingPath?: string) {
  const path = existingPath ?? join(await mkdtemp(join(tmpdir(), "agentdeck-scheduler-")), "data.json");
  if (!existingPath) directories.push(dirname(path));
  const bus = new RunEventBus();
  const repository = new LocalRepository(path, bus);
  repositories.push(repository);
  const tasks = new TaskService(repository);
  const adapter = new ControlledAdapter();
  const humanInput = new HumanInputService({ repository, adapter });
  const runs = new RunService({
    repository, adapter, events: repository.events, humanInput,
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
  return { path, tasks, create, repository, adapter, scheduler, runs, waitForStatus, bus, humanInput };
}

describe("durable run scheduling", () => {
  it("keeps a committed finish visible to other subscribers and starts the next task when one listener throws", async () => {
    const { create, scheduler, repository, adapter, runs, bus, waitForStatus } = await fixture(1);
    const first = await create("first");
    const next = await create("next");
    await scheduler.launch(first.id);
    const runId = (await repository.findLatestRun(first.id))!.id;
    const delivered: string[] = [];
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const disconnect = new Error("stream disconnected");
    bus.subscribe(runId, () => { throw disconnect; });
    bus.subscribe(runId, (event) => delivered.push(event.type));

    adapter.finish(runId);
    await runs.waitForCompletion(runId);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(runId), disconnect);
    expect(delivered).toEqual(["run/finished"]);
    expect((await repository.findTask(first.id))?.status).toBe(TaskStatus.REVIEW);
    expect((await repository.events.replay(runId, 1)).map(event => event.type)).toEqual(delivered);
    await scheduler.launch(next.id);
    await waitForStatus(next, TaskStatus.RUNNING);
    adapter.finish((await repository.findLatestRun(next.id))!.id);
    await waitForStatus(next, TaskStatus.REVIEW);
  });

  it("does not retry a queued launch in a loop if the database cannot record its failure", async () => {
    const { create, scheduler, repository, adapter, waitForStatus } = await fixture(1);
    const task = await create("blocked");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const conflict = new Error("Local state changed");
    vi.spyOn(repository, "claimTaskRun").mockRejectedValueOnce(conflict);
    vi.spyOn(repository, "recordLaunchError").mockRejectedValueOnce(conflict);

    await expect(scheduler.launch(task.id)).rejects.toThrow("Local state changed");
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith("Queue processing failed", conflict));
    expect((await repository.findTask(task.id))?.status).toBe(TaskStatus.QUEUED);
    expect(adapter.starts).toEqual([]);
    await scheduler.restore();
    await waitForStatus(task, TaskStatus.RUNNING);
    adapter.finish((await repository.findLatestRun(task.id))!.id);
    await waitForStatus(task, TaskStatus.REVIEW);
  });

  it("fails a clean process exit with an unanswered question and releases the shared workspace", async () => {
    const { create, scheduler, repository, adapter, runs, humanInput, waitForStatus } = await fixture();
    const first = await create("first", "repo");
    const next = await create("next", "repo");
    await scheduler.launch(first.id);
    const runId = (await repository.findLatestRun(first.id))!.id;
    await humanInput.recordRequest({
      taskId: first.id, runId,
      request: { requestId: "input-1", rpcId: 1, kind: "CONFIRMATION", threadId: "thread", turnId: "turn", prompt: "Continue?" },
    });
    expect((await scheduler.launch(next.id)).status).toBe(TaskStatus.QUEUED);

    adapter.finish(runId, 0);
    await runs.waitForCompletion(runId);
    expect((await repository.findTask(first.id))?.status).toBe(TaskStatus.FAILED);
    expect(await repository.findLatestRun(first.id)).toMatchObject({
      status: AgentRunStatus.FAILED, exitCode: 0, inputState: RunInputState.IDLE, error: expect.stringMatching(/input/i),
    });
    expect(await repository.listHumanInputs(runId)).toMatchObject([{ deliveryStatus: HumanInputDeliveryStatus.FAILED }]);
    expect(await repository.events.replay(runId, 1)).toMatchObject([
      { type: "run/finished", params: { status: AgentRunStatus.FAILED, exitCode: 0 } },
    ]);
    expect(await repository.findDiff(runId)).toBeNull();
    await waitForStatus(next, TaskStatus.RUNNING);
    adapter.finish((await repository.findLatestRun(next.id))!.id);
    await waitForStatus(next, TaskStatus.REVIEW);
  });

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
