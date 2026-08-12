import { AcceptanceStatus, AgentId, ExecutionMode, TaskStatus, type Task } from "../domain/types";

export type TaskCreateInput = Omit<Task, "id" | "createdAt" | "updatedAt" | "parentTaskId" | "status" | "worktreeId" | "acceptanceCriteria" | "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt"> & {
  acceptanceCriteria?: string;
};

export interface TaskRepository {
  findTask(id: string): Promise<Task | null>;
  createTask(input: Omit<Task, "id" | "createdAt" | "updatedAt">): Promise<Task>;
}

export class TaskService {
  constructor(private readonly repository: TaskRepository) {}

  async createTask(input: TaskCreateInput): Promise<Task> {
    return this.repository.createTask({
      ...input,
      parentTaskId: null,
      acceptanceCriteria: normalizeCriteria(input.acceptanceCriteria),
      acceptanceStatus: AcceptanceStatus.PENDING,
      acceptanceNote: null,
      acceptanceReviewedAt: null,
      status: TaskStatus.TODO,
      executionMode: input.executionMode ?? ExecutionMode.CURRENT_WORKSPACE,
      worktreeId: null,
      agentId: input.agentId ?? AgentId.CODEX,
    });
  }

  async createRetryTask(originalTaskId: string): Promise<Task> {
    const original = await this.repository.findTask(originalTaskId);

    if (!original) {
      throw new Error(`Task ${originalTaskId} was not found`);
    }

    return this.repository.createTask({
      projectId: original.projectId,
      parentTaskId: original.id,
      title: original.title,
      prompt: original.prompt,
      acceptanceCriteria: original.acceptanceCriteria,
      acceptanceStatus: AcceptanceStatus.PENDING,
      acceptanceNote: null,
      acceptanceReviewedAt: null,
      status: TaskStatus.TODO,
      executionMode: original.executionMode,
      worktreeId: null,
      agentId: original.agentId ?? AgentId.CODEX,
    });
  }
}

function normalizeCriteria(value: string | undefined): string | null {
  if (value === undefined) return null;
  const normalized = value.trim();
  if (normalized.length > 4_000) throw new Error("Acceptance criteria must be at most 4000 characters");
  return normalized || null;
}
