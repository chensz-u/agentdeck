import { AcceptanceStatus, TaskStatus, type Task } from "../domain/types";

const reviewableStatuses = new Set<TaskStatus>([
  TaskStatus.REVIEW,
  TaskStatus.MERGE_READY,
  TaskStatus.DONE,
  TaskStatus.CLEANED,
  TaskStatus.FAILED,
  TaskStatus.WORKTREE_FAILED,
  TaskStatus.CANCELLED,
]);
const MAX_NOTE_LENGTH = 4_000;

export class TaskAcceptanceNotFoundError extends Error {
  constructor(taskId: string) {
    super(`Task ${taskId} was not found`);
    this.name = "TaskAcceptanceNotFoundError";
  }
}

export class TaskAcceptanceNotReadyError extends Error {
  constructor(taskId: string) {
    super(`Task ${taskId} is not ready for human acceptance`);
    this.name = "TaskAcceptanceNotReadyError";
  }
}

export type HumanAcceptanceInput = {
  status: AcceptanceStatus.PASSED | AcceptanceStatus.FAILED;
  note?: string;
};

export interface TaskAcceptanceRepository {
  findTask(taskId: string): Promise<Task | null>;
  updateTaskAcceptance(taskId: string, update: Pick<Task, "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt">): Promise<void>;
}

/** Records an operator's review decision without changing task lifecycle state. */
export class TaskAcceptanceService {
  private readonly now: () => Date;

  constructor(private readonly options: { repository: TaskAcceptanceRepository; now?: () => Date }) {
    this.now = options.now ?? (() => new Date());
  }

  async record(taskId: string, input: HumanAcceptanceInput): Promise<void> {
    const task = await this.options.repository.findTask(taskId);
    if (!task) throw new TaskAcceptanceNotFoundError(taskId);
    if (!reviewableStatuses.has(task.status)) throw new TaskAcceptanceNotReadyError(taskId);
    if (input.status !== AcceptanceStatus.PASSED && input.status !== AcceptanceStatus.FAILED) {
      throw new Error("Acceptance status must be PASSED or FAILED");
    }

    const note = this.normalizeNote(input.note);
    await this.options.repository.updateTaskAcceptance(taskId, {
      acceptanceStatus: input.status,
      acceptanceNote: note,
      acceptanceReviewedAt: this.now(),
    });
  }

  private normalizeNote(note: string | undefined): string | null {
    if (note === undefined) return null;
    const normalized = note.trim();
    if (!normalized) throw new Error("Acceptance note cannot be blank");
    if (normalized.length > MAX_NOTE_LENGTH) throw new Error("Acceptance note must be at most 4000 characters");
    return normalized;
  }
}
