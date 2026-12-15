import { resolve } from "node:path";
import { ExecutionMode, TaskStatus, type AgentRun } from "../domain/types";
import type { LocalRepository } from "../server/local-repository";
import type { RunService } from "./run-service";

type QueueRepository = Pick<LocalRepository, "enqueueTask" | "cancelQueuedTask" | "recordLaunchError" | "listTasks" | "findProject">;
type Queued = { taskId: string; status: TaskStatus.QUEUED };

/** Serialize queue decisions only. Starting a process never blocks admission of another task. */
export class RunScheduler {
  private changes = Promise.resolve();
  private readonly slots = new Map<string, string | null>();

  constructor(
    private readonly repository: QueueRepository,
    private readonly runs: RunService,
    readonly limit = 3,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error("AGENTDECK_MAX_CONCURRENCY must be a positive integer");
    }
  }

  async launch(taskId: string): Promise<AgentRun | Queued> {
    const started = await this.serialize(async () => {
      await this.repository.enqueueTask(taskId);
      return this.dispatch();
    });
    return started.get(taskId) ?? { taskId, status: TaskStatus.QUEUED };
  }

  async cancelQueued(taskId: string): Promise<void> {
    await this.serialize(async () => {
      if (this.slots.has(taskId)) throw new Error("任务正在启动，请刷新后查看");
      await this.repository.cancelQueuedTask(taskId);
    });
  }

  async restore(): Promise<void> {
    await this.serialize(() => this.dispatch());
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.changes.then(operation);
    this.changes = result.then(() => undefined, () => undefined);
    return result;
  }

  private async dispatch(): Promise<Map<string, Promise<AgentRun>>> {
    const started = new Map<string, Promise<AgentRun>>();
    if (this.slots.size >= this.limit) return started;
    const queue = (await this.repository.listTasks())
      .filter((task) => task.status === TaskStatus.QUEUED && !this.slots.has(task.id))
      .sort((a, b) => (a.queueOrder ?? 0) - (b.queueOrder ?? 0));

    // FIFO among eligible tasks. A busy shared workspace must not block unrelated work.
    const busy = new Set(this.slots.values());
    for (const task of queue) {
      if (this.slots.size >= this.limit) break;
      let workspace: string | null = null;
      if (task.executionMode !== ExecutionMode.ISOLATED_WORKTREE) {
        const project = await this.repository.findProject(task.projectId);
        if (!project) {
          await this.repository.recordLaunchError(task.id, "Task project not found");
          continue;
        }
        workspace = resolve(project.path);
        if (process.platform === "win32") workspace = workspace.toLowerCase();
        if (busy.has(workspace)) continue;
        busy.add(workspace);
      }
      this.slots.set(task.id, workspace);
      const launching = this.runs.launch(task.id);
      started.set(task.id, launching);
      void this.follow(task.id, launching).catch((error) => console.error("Queue processing failed", error));
    }
    return started;
  }

  private async follow(taskId: string, launching: Promise<AgentRun>): Promise<void> {
    let launchRecorded = false;
    try {
      const run = await launching.catch(async (error) => {
        await this.repository.recordLaunchError(taskId, error instanceof Error ? error.message : String(error));
      });
      launchRecorded = true;
      if (run) await this.runs.waitForCompletion(run.id);
    } finally {
      await this.serialize(async () => {
        this.slots.delete(taskId);
        // A failed error write leaves the task QUEUED. Retrying here would spin indefinitely.
        if (launchRecorded) await this.dispatch();
      });
    }
  }
}
