import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { RunEventStore, type EmitRunEvent } from "../services/run-event-store";
import type { RunEventBus } from "../services/run-event-bus";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import {
  AcceptanceStatus,
  AgentAvailability,
  AgentId,
  AgentRunStatus,
  ExecutionMode,
  HumanInputAction,
  HumanInputDeliveryStatus,
  RunInputState,
  TaskStatus,
  WorktreeStatus,
  type AgentRun,
  type HumanInputAuditEntry,
  type Project,
  type Task,
  type Worktree,
} from "../domain/types";
import { transitionTask } from "../domain/task-state";
import type { ProjectStore } from "../api/project-route-handlers";
import type { TaskApiStore } from "../api/task-route-handlers";
import type { RunLifecycleRepository } from "../services/run-service";
import type { RegisteredProject } from "../services/project-service";

type StoredProject = Omit<Project, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
type StoredTask = Omit<Task, "createdAt" | "updatedAt" | "acceptanceReviewedAt"> & {
  createdAt: string;
  updatedAt: string;
  acceptanceReviewedAt: string | null;
};
type StoredRun = Omit<AgentRun, "startedAt" | "finishedAt"> & { startedAt: string; finishedAt: string | null };
type StoredWorktree = Omit<Worktree, "createdAt" | "cleanupRequestedAt" | "cleanedAt"> & {
  createdAt: string;
  cleanupRequestedAt: string | null;
  cleanedAt: string | null;
};
type StoredHumanInput = Omit<HumanInputAuditEntry, "createdAt"> & { createdAt: string };
type CreateStoredTaskInput = Omit<Task, "id" | "createdAt" | "updatedAt" | "acceptanceCriteria" | "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt"> & Partial<Pick<Task, "acceptanceCriteria" | "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt">>;
type StoredData = {
  projects: StoredProject[];
  tasks: StoredTask[];
  runs: StoredRun[];
  diffs: Record<string, { changedPaths: string[]; diff: string }>;
  worktrees: StoredWorktree[];
  humanInputs: StoredHumanInput[];
};

const emptyData = (): StoredData => ({ projects: [], tasks: [], runs: [], diffs: {}, worktrees: [], humanInputs: [] });
const restartError = "AgentDeck restarted before this run completed; the process cannot be recovered.";

function asProject(project: StoredProject): Project {
  return { ...project, createdAt: new Date(project.createdAt), updatedAt: new Date(project.updatedAt) };
}

function asTask(task: StoredTask): Task {
  return {
    ...task,
    createdAt: new Date(task.createdAt),
    updatedAt: new Date(task.updatedAt),
    acceptanceReviewedAt: task.acceptanceReviewedAt ? new Date(task.acceptanceReviewedAt) : null,
  };
}

function asRun(run: StoredRun): AgentRun {
  return {
    ...run,
    startedAt: new Date(run.startedAt),
    finishedAt: run.finishedAt ? new Date(run.finishedAt) : null,
  };
}

function asWorktree(worktree: StoredWorktree): Worktree {
  return {
    ...worktree,
    createdAt: new Date(worktree.createdAt),
    cleanupRequestedAt: worktree.cleanupRequestedAt ? new Date(worktree.cleanupRequestedAt) : null,
    cleanedAt: worktree.cleanedAt ? new Date(worktree.cleanedAt) : null,
  };
}

function asHumanInput(input: StoredHumanInput): HumanInputAuditEntry {
  return { ...input, createdAt: new Date(input.createdAt) };
}

function asRegisteredProject(project: StoredProject): RegisteredProject {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    isGitRepository: project.gitEnabled,
  };
}

/** Versioned task snapshots share a SQLite transaction with run boundary events. */
export class LocalRepository implements ProjectStore, TaskApiStore, RunLifecycleRepository {
  private readonly filePath: string;
  private data: StoredData;
  private writeQueue: Promise<void> = Promise.resolve();

  readonly events: RunEventStore;
  private revision = 0;

  constructor(filePath = join(process.cwd(), ".agentdeck", "data.json"), bus?: RunEventBus) {
    this.filePath = filePath;
    const siblingLogs = join(dirname(filePath), "runs");
    this.events = new RunEventStore({
      databasePath: filePath + ".sqlite",
      runsDirectory: existsSync(siblingLogs) ? siblingLogs : join(process.cwd(), ".agentdeck", "runs"),
      keepOpen: Boolean(bus),
      bus,
    });
    this.data = this.events.transaction((db, emit) => this.load(db, emit));
  }

  async createProject(input: Omit<RegisteredProject, "id">): Promise<RegisteredProject> {
    return this.mutate(() => {
      const now = new Date().toISOString();
      const project: StoredProject = {
        id: randomUUID(),
        name: input.name,
        path: input.path,
        gitEnabled: input.isGitRepository,
        gitRemote: null,
        gitBranch: null,
        createdAt: now,
        updatedAt: now,
      };
      this.data.projects.push(project);
      return asRegisteredProject(project);
    });
  }

  async listProjects(): Promise<RegisteredProject[]> {
    await this.writeQueue;
    return this.data.projects.map(asRegisteredProject);
  }

  async findProject(id: string): Promise<RegisteredProject | null> {
    await this.writeQueue;
    const project = this.data.projects.find((candidate) => candidate.id === id);
    return project ? asRegisteredProject(project) : null;
  }

  async findTask(id: string): Promise<Task | null> {
    await this.writeQueue;
    const task = this.data.tasks.find((candidate) => candidate.id === id);
    return task ? asTask(task) : null;
  }

  async findLatestRun(taskId: string): Promise<AgentRun | null> {
    await this.writeQueue;
    const run = this.data.runs
      .filter((candidate) => candidate.taskId === taskId)
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0];
    return run ? asRun(run) : null;
  }

  async findDiff(runId: string): Promise<{ changedPaths: string[]; diff: string } | null> {
    await this.writeQueue;
    const review = this.data.diffs[runId];
    return review ? { changedPaths: [...review.changedPaths], diff: review.diff } : null;
  }

  async listTasks(projectId?: string): Promise<Task[]> {
    await this.writeQueue;
    return this.data.tasks
      .filter((task) => !projectId || task.projectId === projectId)
      .map(asTask);
  }

  async enqueueTask(taskId: string): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      task.status = transitionTask(task.status, TaskStatus.QUEUED);
      task.queueOrder = this.data.tasks.reduce((last, item) => Math.max(last, item.queueOrder ?? 0), 0) + 1;
      task.updatedAt = new Date().toISOString();
    });
  }

  async cancelQueuedTask(taskId: string): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((item) => item.id === taskId);
      if (!task || task.status !== TaskStatus.QUEUED) throw new Error("任务已不在队列中，请刷新后查看");
      task.status = transitionTask(task.status, TaskStatus.CANCELLED);
      delete task.queueOrder;
      task.updatedAt = new Date().toISOString();
    });
  }

  // A launch can fail before a run exists (e.g. missing agent or worktree setup).
  async recordLaunchError(taskId: string, message: string): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((item) => item.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      if (task.status === TaskStatus.QUEUED) task.status = TaskStatus.FAILED;
      else if (task.status === TaskStatus.CREATING_WORKTREE) task.status = TaskStatus.WORKTREE_FAILED;
      else if (task.status !== TaskStatus.WORKTREE_FAILED) return;
      task.launchError = message;
      delete task.queueOrder;
      task.updatedAt = new Date().toISOString();
    });
  }

  async createTask(input: CreateStoredTaskInput): Promise<Task> {
    return this.mutate(() => {
      if (!this.data.projects.some((project) => project.id === input.projectId)) {
        throw new Error(`Project ${input.projectId} was not found`);
      }
      const now = new Date().toISOString();
      const task: StoredTask = {
        ...input,
        acceptanceCriteria: input.acceptanceCriteria ?? null,
        acceptanceStatus: input.acceptanceStatus ?? AcceptanceStatus.PENDING,
        acceptanceNote: input.acceptanceNote ?? null,
        acceptanceReviewedAt: input.acceptanceReviewedAt?.toISOString() ?? null,
        executionMode: input.executionMode ?? ExecutionMode.CURRENT_WORKSPACE,
        worktreeId: input.worktreeId ?? null,
        agentId: input.agentId ?? AgentId.CODEX,
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
      };
      this.data.tasks.push(task);
      return asTask(task);
    });
  }

  async findTaskWithProject(taskId: string): Promise<{ task: Task; project: Project } | null> {
    await this.writeQueue;
    const task = this.data.tasks.find((candidate) => candidate.id === taskId);
    if (!task) return null;
    const project = this.data.projects.find((candidate) => candidate.id === task.projectId);
    return project ? { task: asTask(task), project: asProject(project) } : null;
  }

  async claimTaskRun(
    taskId: string,
    input: Omit<AgentRun, "id" | "startedAt" | "finishedAt" | "taskId">,
  ): Promise<{ run: AgentRun; task: Task; project: Project; startedRecorded: true }> {
    return this.mutate((emit) => {
      const task = this.data.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      const isolatedLaunch = task.executionMode === ExecutionMode.ISOLATED_WORKTREE;
      if (task.status !== TaskStatus.TODO && task.status !== TaskStatus.QUEUED && !(isolatedLaunch && task.status === TaskStatus.CREATING_WORKTREE)) {
        throw new Error(`Task ${taskId} is not ready to run`);
      }
      if (isolatedLaunch && (!task.worktreeId || !this.data.worktrees.some((worktree) => worktree.id === task.worktreeId && worktree.status === WorktreeStatus.READY))) {
        throw new Error(`Task ${taskId} does not have a ready worktree`);
      }
      const project = this.data.projects.find((candidate) => candidate.id === task.projectId);
      if (!project) throw new Error(`Project ${task.projectId} was not found`);

      const now = new Date().toISOString();
      const run: StoredRun = {
        ...input,
        threadId: input.threadId ?? null,
        turnId: input.turnId ?? null,
        inputState: input.inputState ?? RunInputState.IDLE,
        agentVersion: input.agentVersion ?? null,
        agentAvailability: input.agentAvailability ?? AgentAvailability.AVAILABLE,
        id: randomUUID(),
        taskId,
        startedAt: now,
        finishedAt: null,
      };
      delete task.queueOrder;
      task.status = TaskStatus.RUNNING;
      task.updatedAt = now;
      this.data.runs.push(run);
      emit(run.id, {type: "run/started", params: { taskId }});
      return { run: asRun(run), task: asTask(task), project: asProject(project), startedRecorded: true as const };
    });
  }

  async createRun(input: Omit<AgentRun, "id" | "startedAt" | "finishedAt">): Promise<AgentRun> {
    return this.mutate(() => {
      const run: StoredRun = {
        ...input,
        threadId: input.threadId ?? null,
        turnId: input.turnId ?? null,
        inputState: input.inputState ?? RunInputState.IDLE,
        agentVersion: input.agentVersion ?? null,
        agentAvailability: input.agentAvailability ?? AgentAvailability.AVAILABLE,
        id: randomUUID(),
        startedAt: new Date().toISOString(),
        finishedAt: null,
      };
      this.data.runs.push(run);
      return asRun(run);
    });
  }

  async finishRun(
    runId: string,
    taskStatus: TaskStatus,
    update: Pick<AgentRun, "status" | "exitCode" | "error"> & {finishedAt: Date},
  ): Promise<void> {
    await this.mutate((emit) => {
      const run = this.data.runs.find(item => item.id === runId);
      const task = this.data.tasks.find(item => item.id === run?.taskId);
      if (!task || !run || run.status !== AgentRunStatus.RUNNING) throw new Error("Run is not active");
      task.status = transitionTask(task.status, taskStatus);
      task.updatedAt = update.finishedAt.toISOString();
      Object.assign(run, update, {finishedAt: task.updatedAt, inputState: RunInputState.IDLE});
      const { status, exitCode, error } = update;
      emit(runId, {type: "run/finished", params: {status, exitCode, error}});
    });
  }

  async updateTaskStatus(taskId: string, status: TaskStatus): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      task.status = transitionTask(task.status, status);
      task.updatedAt = new Date().toISOString();
    });
  }

  async updateTaskAcceptance(
    taskId: string,
    update: Pick<Task, "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt">,
  ): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      task.acceptanceStatus = update.acceptanceStatus;
      task.acceptanceNote = update.acceptanceNote;
      task.acceptanceReviewedAt = update.acceptanceReviewedAt?.toISOString() ?? null;
      task.updatedAt = new Date().toISOString();
    });
  }

  /** Reserve an isolated task before creating its Git worktree. */
  async claimTaskWorktree(taskId: string): Promise<{ task: Task; project: Project }> {
    return this.mutate(() => {
      const task = this.data.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      if (task.executionMode !== ExecutionMode.ISOLATED_WORKTREE) {
        throw new Error(`Task ${taskId} is not configured for an isolated worktree`);
      }
      if (task.status !== TaskStatus.TODO && task.status !== TaskStatus.QUEUED) throw new Error(`Task ${taskId} is not ready to create a worktree`);
      const project = this.data.projects.find((candidate) => candidate.id === task.projectId);
      if (!project) throw new Error(`Project ${task.projectId} was not found`);
      delete task.queueOrder;
      task.status = TaskStatus.CREATING_WORKTREE;
      task.updatedAt = new Date().toISOString();
      return { task: asTask(task), project: asProject(project) };
    });
  }

  async findInputContext(taskId: string, runId: string): Promise<{ task: Task; run: AgentRun } | null> {
    await this.writeQueue;
    const task = this.data.tasks.find((candidate) => candidate.id === taskId);
    const run = this.data.runs.find((candidate) => candidate.id === runId && candidate.taskId === taskId);
    return task && run ? { task: asTask(task), run: asRun(run) } : null;
  }

  /** Bypasses the public state machine for restart recovery and explicit operator repair. */
  async forceTaskStatus(taskId: string, status: TaskStatus): Promise<void> {
    await this.mutate(() => {
      const task = this.data.tasks.find((candidate) => candidate.id === taskId);
      if (!task) throw new Error(`Task ${taskId} was not found`);
      task.status = status;
      task.updatedAt = new Date().toISOString();
    });
  }

  async updateRun(
    runId: string,
    update: Partial<Pick<AgentRun, "pid" | "status" | "exitCode" | "error" | "finishedAt">>,
  ): Promise<void> {
    await this.mutate(() => {
      const run = this.data.runs.find((candidate) => candidate.id === runId);
      if (!run) throw new Error(`Run ${runId} was not found`);
      Object.assign(run, update, {
        finishedAt: update.finishedAt === undefined
          ? run.finishedAt
          : update.finishedAt?.toISOString() ?? null,
      });
    });
  }

  async updateRunSession(
    runId: string,
    update: Partial<Pick<AgentRun, "threadId" | "turnId" | "inputState">>,
  ): Promise<void> {
    await this.mutate(() => {
      const run = this.data.runs.find((candidate) => candidate.id === runId);
      if (!run) throw new Error(`Run ${runId} was not found`);
      Object.assign(run, update);
    });
  }

  async createWorktree(input: Omit<Worktree, "id" | "createdAt">): Promise<Worktree> {
    return this.mutate(() => {
      if (!this.data.tasks.some((task) => task.id === input.taskId)) {
        throw new Error(`Task ${input.taskId} was not found`);
      }
      const task = this.data.tasks.find((candidate) => candidate.id === input.taskId)!;
      if (task.worktreeId || this.data.worktrees.some((worktree) => worktree.taskId === input.taskId)) {
        throw new Error(`Task ${input.taskId} already has a worktree`);
      }
      const worktree: StoredWorktree = {
        ...input,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        cleanupRequestedAt: input.cleanupRequestedAt?.toISOString() ?? null,
        cleanedAt: input.cleanedAt?.toISOString() ?? null,
      };
      this.data.worktrees.push(worktree);
      task.worktreeId = worktree.id;
      task.updatedAt = worktree.createdAt;
      return asWorktree(worktree);
    });
  }

  async findWorktreeByTaskId(taskId: string): Promise<Worktree | null> {
    await this.writeQueue;
    const worktree = this.data.worktrees.find((candidate) => candidate.taskId === taskId);
    return worktree ? asWorktree(worktree) : null;
  }

  async claimWorktreeCleanup(worktreeId: string, requestedAt: Date): Promise<Worktree> {
    return this.mutate(() => {
      const worktree = this.data.worktrees.find((candidate) => candidate.id === worktreeId);
      if (!worktree) throw new Error(`Worktree ${worktreeId} was not found`);
      if (worktree.status !== WorktreeStatus.READY && worktree.status !== WorktreeStatus.CLEANUP_FAILED) {
        throw new Error(`Worktree ${worktreeId} is not ready for cleanup`);
      }
      worktree.status = WorktreeStatus.CLEANING;
      worktree.cleanupRequestedAt = requestedAt.toISOString();
      worktree.cleanupError = null;
      return asWorktree(worktree);
    });
  }

  async updateWorktree(
    worktreeId: string,
    update: Partial<Omit<Worktree, "id" | "taskId" | "projectId" | "projectPath" | "worktreePath" | "taskBranch" | "baselineBranch" | "baselineSha" | "createdAt">>,
  ): Promise<void> {
    await this.mutate(() => {
      const worktree = this.data.worktrees.find((candidate) => candidate.id === worktreeId);
      if (!worktree) throw new Error(`Worktree ${worktreeId} was not found`);
      Object.assign(worktree, update, {
        cleanupRequestedAt: update.cleanupRequestedAt === undefined
          ? worktree.cleanupRequestedAt
          : update.cleanupRequestedAt?.toISOString() ?? null,
        cleanedAt: update.cleanedAt === undefined ? worktree.cleanedAt : update.cleanedAt?.toISOString() ?? null,
      });
    });
  }

  async appendHumanInput(input: Omit<HumanInputAuditEntry, "id" | "sequence" | "createdAt" | "deliveryStatus" | "deliveryError"> & Partial<Pick<HumanInputAuditEntry, "deliveryStatus" | "deliveryError">>): Promise<HumanInputAuditEntry> {
    return this.mutate(() => {
      if (!Object.values(HumanInputAction).includes(input.action)) {
        throw new Error(`Unsupported human input action: ${input.action}`);
      }
      const existing = this.data.humanInputs.find((candidate) => candidate.runId === input.runId && candidate.requestId === input.requestId);
      if (existing) return asHumanInput(existing);
      const entry: StoredHumanInput = {
        ...input,
        deliveryStatus: input.deliveryStatus ?? (input.action === HumanInputAction.REQUEST ? HumanInputDeliveryStatus.PENDING : HumanInputDeliveryStatus.DELIVERED),
        deliveryError: input.deliveryError ?? null,
        id: randomUUID(),
        sequence: (this.data.humanInputs.at(-1)?.sequence ?? 0) + 1,
        createdAt: new Date().toISOString(),
      };
      this.data.humanInputs.push(entry);
      return asHumanInput(entry);
    });
  }

  async updateHumanInputDelivery(runId: string, requestId: string, status: HumanInputDeliveryStatus, error: string | null): Promise<void> {
    await this.mutate(() => {
      const entry = this.data.humanInputs.find((candidate) => candidate.runId === runId && candidate.requestId === requestId);
      if (!entry) throw new Error(`Human input request ${requestId} was not found for run ${runId}`);
      entry.deliveryStatus = status;
      entry.deliveryError = error;
    });
  }

  async listHumanInputs(runId: string): Promise<HumanInputAuditEntry[]> {
    await this.writeQueue;
    return this.data.humanInputs
      .filter((input) => input.runId === runId)
      .sort((left, right) => left.sequence - right.sequence)
      .map(asHumanInput);
  }

  async saveDiff(runId: string, changedPaths: string[], diff: string): Promise<void> {
    await this.mutate(() => {
      this.data.diffs[runId] = { changedPaths: [...changedPaths], diff };
    });
  }

  private load(db: DatabaseSync, emit: EmitRunEvent): StoredData {
    const saved = db.prepare("SELECT revision, data FROM task_state WHERE id = 1").get();
    this.revision = Number(saved?.revision ?? 0);
    if (!saved && !existsSync(this.filePath)) return emptyData();
    try {
      const value: unknown = JSON.parse(saved ? String(saved.data) : readFileSync(this.filePath, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
      const data = value as Partial<StoredData>;
      if (!Array.isArray(data.projects) || !Array.isArray(data.tasks) || !Array.isArray(data.runs) || !data.diffs) {
        throw new Error("missing storage collections");
      }
      const storedWorktrees = Array.isArray(data.worktrees) ? data.worktrees : [];
      const loaded: StoredData = {
        projects: data.projects,
        tasks: data.tasks.map((task) => ({
          ...task,
          executionMode: task.executionMode ?? ExecutionMode.CURRENT_WORKSPACE,
          worktreeId: task.worktreeId ?? storedWorktrees.find((worktree) => worktree.taskId === task.id)?.id ?? null,
          agentId: task.agentId ?? AgentId.CODEX,
          acceptanceCriteria: task.acceptanceCriteria ?? null,
          acceptanceStatus: task.acceptanceStatus ?? AcceptanceStatus.PENDING,
          acceptanceNote: task.acceptanceNote ?? null,
          acceptanceReviewedAt: task.acceptanceReviewedAt ?? null,
        })),
        runs: data.runs.map((run) => ({
          ...run,
          threadId: run.threadId ?? null,
          turnId: run.turnId ?? null,
          inputState: run.inputState ?? RunInputState.IDLE,
          agentVersion: run.agentVersion ?? null,
          agentAvailability: run.agentAvailability ?? AgentAvailability.AVAILABLE,
        })),
        diffs: data.diffs,
        worktrees: storedWorktrees,
        humanInputs: Array.isArray(data.humanInputs) ? data.humanInputs.map((input) => ({
          ...input,
          deliveryStatus: input.deliveryStatus ?? (input.action === HumanInputAction.REQUEST ? HumanInputDeliveryStatus.PENDING : HumanInputDeliveryStatus.DELIVERED),
          deliveryError: input.deliveryError ?? null,
        })) : [],
      };
      const migrated = !Array.isArray(data.worktrees) || !Array.isArray(data.humanInputs)
        || data.tasks.some((task) => task.executionMode === undefined)
        || data.tasks.some((task) => task.worktreeId === undefined)
        || data.tasks.some((task) => task.agentId === undefined)
        || data.tasks.some((task) => task.acceptanceCriteria === undefined || task.acceptanceStatus === undefined || task.acceptanceNote === undefined || task.acceptanceReviewedAt === undefined)
        || data.runs.some((run) => run.threadId === undefined || run.turnId === undefined || run.inputState === undefined || run.agentVersion === undefined || run.agentAvailability === undefined)
        || data.humanInputs?.some((input) => input.deliveryStatus === undefined || input.deliveryError === undefined);
      const interrupted = loaded.runs.filter(run => run.status === AgentRunStatus.RUNNING);
      const reconciled = this.reconcileInterruptedWork(loaded);
      if (!saved || migrated || reconciled) this.save(db, loaded);
      for (const run of interrupted) {
        emit(run.id, {type: "run/finished", params: {status: run.status, exitCode: run.exitCode, error: run.error}});
      }
      return loaded;
    } catch (error) {
      throw new Error(`Unable to read AgentDeck local storage at ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private reconcileInterruptedWork(data: StoredData): boolean {
    const now = new Date().toISOString();
    const interruptedTaskIds = new Set<string>();
    let changed = false;
    for (const run of data.runs) {
      if (run.status !== AgentRunStatus.RUNNING) continue;
      run.status = AgentRunStatus.FAILED;
      run.inputState = RunInputState.IDLE;
      run.error = restartError;
      run.finishedAt = now;
      interruptedTaskIds.add(run.taskId);
    }
    for (const input of data.humanInputs) {
      if (input.deliveryStatus !== HumanInputDeliveryStatus.PENDING) continue;
      input.deliveryStatus = HumanInputDeliveryStatus.FAILED;
      input.deliveryError = restartError;
      interruptedTaskIds.add(input.taskId);
      changed = true;
    }
    changed = changed || interruptedTaskIds.size > 0;
    for (const task of data.tasks) {
      const active = task.status === TaskStatus.RUNNING
        || task.status === TaskStatus.CREATING_WORKTREE
        || task.status === TaskStatus.AWAITING_INPUT;
      if (!active && !interruptedTaskIds.has(task.id)) continue;
      task.status = task.executionMode === ExecutionMode.ISOLATED_WORKTREE
        ? TaskStatus.WORKTREE_FAILED
        : TaskStatus.FAILED;
      task.updatedAt = now;
      changed = true;
    }
    return this.reconcileInterruptedCleanups(data) || changed;
  }

  private reconcileInterruptedCleanups(data: StoredData): boolean {
    let changed = false;
    for (const worktree of data.worktrees) {
      if (worktree.status === WorktreeStatus.CLEANED) {
        changed = this.reconcileCleanedTask(data, worktree) || changed;
        continue;
      }
      if (worktree.status !== WorktreeStatus.CLEANING) continue;
      const project = data.projects.find((candidate) => candidate.id === worktree.projectId);
      const expectedPath = project ? resolve(project.path, ".agentdeck", "worktrees", `task-${safeId(worktree.taskId)}`) : null;
      const managedRecord = project !== undefined && expectedPath !== null
        ? resolve(worktree.projectPath) === resolve(project.path)
          && resolve(worktree.worktreePath) === expectedPath
          && worktree.taskBranch === `agentdeck/task-${safeId(worktree.taskId)}`
        : false;
      const worktreePresent = managedRecord && expectedPath !== null && isGitWorktree(expectedPath);
      const branchPresent = managedRecord && project !== undefined && branchExists(project.path, worktree.taskBranch);
      if (worktreePresent && branchPresent) {
        worktree.status = WorktreeStatus.READY;
        worktree.cleanupError = null;
      } else if (!worktreePresent && !branchPresent) {
        worktree.status = WorktreeStatus.CLEANED;
        worktree.cleanedAt = new Date().toISOString();
        worktree.cleanupError = null;
        this.reconcileCleanedTask(data, worktree);
      } else {
        worktree.status = WorktreeStatus.CLEANUP_FAILED;
        worktree.cleanupError = !managedRecord
          ? "Interrupted cleanup recovery could not verify managed worktree metadata"
          : `Interrupted cleanup recovery found ${[!worktreePresent && "missing worktree", !branchPresent && "missing branch"].filter(Boolean).join(" and ")}`;
      }
      changed = true;
    }
    return changed;
  }

  private reconcileCleanedTask(data: StoredData, worktree: StoredWorktree): boolean {
    const task = data.tasks.find((candidate) => candidate.id === worktree.taskId);
    if (!task || task.status === TaskStatus.CLEANED) return false;
    if (![TaskStatus.REVIEW, TaskStatus.MERGE_READY, TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED, TaskStatus.WORKTREE_FAILED].includes(task.status)) return false;
    task.status = TaskStatus.CLEANED;
    task.updatedAt = new Date().toISOString();
    return true;
  }

  private save(db: DatabaseSync, data: StoredData): void {
    const updated = db.prepare(`
      INSERT INTO task_state(id,revision,data) VALUES (1,1,?)
      ON CONFLICT(id) DO UPDATE SET revision=revision+1,data=excluded.data WHERE revision=?
    `).run(JSON.stringify(data), this.revision);
    if (!updated.changes) throw new Error("Local state changed in another AgentDeck instance. Restart to reload it.");
    this.revision++;
  }

  private async mutate<T>(mutation: (emit: EmitRunEvent) => T): Promise<T> {
    const write = this.writeQueue.then(() => {
      const previous = this.data;
      const revision = this.revision;
      this.data = structuredClone(previous);
      try {
        return this.events.transaction((db, emit) => {
          const result = mutation(emit);
          this.save(db, this.data);
          return result;
        });
      } catch (error) {
        this.data = previous;
        this.revision = revision;
        throw error;
      }
    });
    this.writeQueue = write.then(() => undefined, () => undefined);
    return write;
  }
}

function safeId(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
}

function isGitWorktree(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return resolve(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()) === resolve(path);
  } catch {
    return false;
  }
}

function branchExists(projectPath: string, branch: string): boolean {
  try {
    execFileSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: projectPath, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
