import { AgentAvailability, AgentId, AgentRunStatus, ExecutionMode, TaskStatus, type AgentRun, type Project, type Task, type Worktree } from "../domain/types";
import type { CodexAdapter, CodexRunCompletion } from "../codex/codex-adapter";
import type { AppServerHumanInputRequest } from "../codex/app-server-adapter";
import type { HumanInputRequestRecord } from "./human-input-service";
import type { RunEventInput } from "./run-event-store";
import { AgentRegistry } from "../agents/agent-registry";

export interface RunLifecycleRepository {
  findTaskWithProject(taskId: string): Promise<{ task: Task; project: Project } | null>;
  /** Atomically transitions an isolated TODO task to CREATING_WORKTREE. */
  claimTaskWorktree?(taskId: string): Promise<{ task: Task; project: Project }>;
  claimTaskRun(
    taskId: string,
    input: Omit<AgentRun, "id" | "startedAt" | "finishedAt" | "taskId">,
  ): Promise<{ run: AgentRun; task: Task; project: Project; startedRecorded?: boolean }>;
  finishRun?(
    runId: string, taskStatus: TaskStatus,
    update: Pick<AgentRun, "status" | "exitCode" | "error"> & {finishedAt: Date},
  ): Promise<void>;
  createRun(input: Omit<AgentRun, "id" | "startedAt" | "finishedAt">): Promise<AgentRun>;
  updateTaskStatus(taskId: string, status: TaskStatus): Promise<void>;
  updateRun(
    runId: string,
    update: Partial<Pick<AgentRun, "pid" | "status" | "exitCode" | "error" | "finishedAt">>,
  ): Promise<void>;
  updateRunSession?(runId: string, update: Partial<Pick<AgentRun, "threadId" | "turnId" | "inputState">>): Promise<void>;
  saveDiff(runId: string, changedPaths: string[], diff: string): Promise<void>;
}

export type RunEventWriter = {
  append(runId: string, event: RunEventInput): Promise<unknown>;
};

export type RunGitService = {
  getChangedPaths(project: Pick<Project, "path" | "gitEnabled">): Promise<string[]>;
  getDiff(project: Pick<Project, "path" | "gitEnabled">): Promise<string>;
};

export type RunHumanInputLifecycle = {
  recordRequest(input: HumanInputRequestRecord): Promise<unknown>;
  markTerminal(runId: string): Promise<boolean>;
};

export type RunWorktreeLifecycle = {
  create(taskId: string): Promise<Pick<Worktree, "worktreePath">>;
};

export type RunReviewLifecycle = {
  getReview(taskId: string): Promise<{ changedPaths: string[]; diff: string }>;
};

type ActiveRun = {
  task: Task;
  project: Project;
  cancelled: boolean;
  completion: Promise<void>;
};

type RunServiceOptions = {
  repository: RunLifecycleRepository;
  adapter: CodexAdapter;
  events: RunEventWriter;
  git: RunGitService;
  humanInput?: RunHumanInputLifecycle;
  worktrees?: RunWorktreeLifecycle;
  reviewService?: RunReviewLifecycle;
  agentRegistry?: AgentRegistry;
  now?: () => Date;
};

/** Coordinates persisted task/run state around a process-only Codex adapter. */
export class RunService {
  private readonly active = new Map<string, ActiveRun>();
  private readonly now: () => Date;

  constructor(private readonly options: RunServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async launch(taskId: string): Promise<AgentRun> {
    const initial = await this.options.repository.findTaskWithProject(taskId);
    if (!initial) throw new Error(`Task ${taskId} was not found`);
    const agent = this.options.agentRegistry?.requireAvailable(initial.task.agentId ?? AgentId.CODEX);
    let isolatedWorktreePath: string | null = null;
    if (initial.task.executionMode === ExecutionMode.ISOLATED_WORKTREE) {
      if (!this.options.repository.claimTaskWorktree || !this.options.worktrees) {
        throw new Error("Isolated worktree launch is not configured");
      }
      await this.options.repository.claimTaskWorktree(taskId);
      try {
        isolatedWorktreePath = (await this.options.worktrees.create(taskId)).worktreePath;
      } catch (error) {
        await this.options.repository.updateTaskStatus(taskId, TaskStatus.WORKTREE_FAILED);
        throw error;
      }
    }
    const context = await this.options.repository.claimTaskRun(taskId, {
      agent: agent?.id ?? initial.task.agentId ?? AgentId.CODEX,
      agentVersion: agent?.version ?? null,
      agentAvailability: agent?.availability ?? AgentAvailability.AVAILABLE,
      status: AgentRunStatus.RUNNING,
      pid: null,
      exitCode: null,
      error: null,
      logPath: "sqlite:run-events",
    });
    const { run } = context;
    if (!context.startedRecorded) {
      await this.options.events.append(run.id, { type: "run/started", params: { taskId } });
    }

    try {
      const handle = await this.options.adapter.launch({
        runId: run.id,
        prompt: context.task.prompt,
        cwd: isolatedWorktreePath ?? context.project.path,
        onSession: async (session) => {
          run.threadId = session.threadId;
          run.turnId = session.turnId;
          await this.options.repository.updateRunSession?.(run.id, session);
        },
        onEvent: async (event) => {
          if (event.type === "human-input/requested") {
            await this.options.humanInput?.recordRequest({
              taskId: context.task.id,
              runId: run.id,
              request: event.params as AppServerHumanInputRequest,
            });
          }
          await this.options.events.append(run.id, event);
        },
        onOutput: async (output) => {
          await this.options.events.append(run.id, { type: `process/${output.stream}`, params: { text: output.text } });
        },
      });
      run.pid = handle.pid;
      await this.options.repository.updateRun(run.id, { pid: handle.pid });
      if (handle.threadId || handle.turnId) {
        run.threadId = handle.threadId ?? run.threadId ?? null;
        run.turnId = handle.turnId ?? run.turnId ?? null;
        await this.options.repository.updateRunSession?.(run.id, { threadId: run.threadId, turnId: run.turnId });
      }
      const active: ActiveRun = {
        ...context,
        cancelled: false,
        completion: Promise.resolve(),
      };
      active.completion = handle.completed.then(
        (result) => this.finalize(run, active, result),
        (error) => this.finalize(run, active, { exitCode: null, error: error instanceof Error ? error.message : String(error) }),
      );
      this.active.set(run.id, active);
    } catch (error) {
      await this.finalize(run, { ...context, cancelled: false, completion: Promise.resolve() }, {
        exitCode: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return run;
  }

  async stop(runId: string): Promise<void> {
    const active = this.active.get(runId);
    if (!active) throw new Error(`Run ${runId} is not active`);
    active.cancelled = true;
    await this.options.humanInput?.markTerminal(runId);
    await this.options.events.append(runId, { type: "run/cancelling", params: {} });
    await this.options.adapter.stop(runId);
  }

  async stopTask(taskId: string, runId: string): Promise<void> {
    const active = this.active.get(runId);
    if (!active || active.task.id !== taskId) {
      throw new Error(`Run ${runId} is not active for task ${taskId}`);
    }
    await this.stop(runId);
  }

  async waitForCompletion(runId: string): Promise<void> {
    const active = this.active.get(runId);
    if (!active) return;
    await active.completion;
  }

  private async finalize(run: AgentRun, active: ActiveRun, result: CodexRunCompletion): Promise<void> {
    const unansweredInput = await this.options.humanInput?.markTerminal(run.id);
    const finishedAt = this.now();
    let runStatus = AgentRunStatus.FAILED;
    let taskStatus = TaskStatus.FAILED;
    let error = result.error ?? null;

    if (active.cancelled) {
      runStatus = AgentRunStatus.CANCELLED;
      taskStatus = TaskStatus.CANCELLED;
      error = null;
    } else if (unansweredInput) {
      error ??= "The run ended before the requested human input was delivered.";
    } else if (result.exitCode === 0) {
      try {
        const isolated = active.task.executionMode === ExecutionMode.ISOLATED_WORKTREE;
        const project = { path: active.project.path, gitEnabled: active.project.gitEnabled };
        const review = isolated ? await this.requireReviewService().getReview(run.taskId) : null;
        const [changedPaths, diff] = review
          ? [review.changedPaths, review.diff]
          : await Promise.all([
            this.options.git.getChangedPaths(project),
            this.options.git.getDiff(project),
          ]);
        await this.options.repository.saveDiff(run.id, changedPaths, diff);
        runStatus = AgentRunStatus.SUCCEEDED;
        taskStatus = TaskStatus.REVIEW;
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
      }
    }

    const terminal = { status: runStatus, exitCode: result.exitCode, error };
    try {
      if (this.options.repository.finishRun) {
        await this.options.repository.finishRun(run.id, taskStatus, { ...terminal, finishedAt });
      } else {
        await this.options.repository.updateRun(run.id, { ...terminal, finishedAt });
        await this.options.repository.updateTaskStatus(run.taskId, taskStatus);
        await this.options.events.append(run.id, { type: "run/finished", params: terminal });
      }
      // The local store returns detached objects. Keep synchronous launch failures
      // consistent with the persisted terminal state returned by the detail API.
      Object.assign(run, terminal, { finishedAt });
    } finally {
      this.active.delete(run.id);
    }
  }

  private requireReviewService(): RunReviewLifecycle {
    if (!this.options.reviewService) throw new Error("Isolated worktree review is not configured");
    return this.options.reviewService;
  }
}
