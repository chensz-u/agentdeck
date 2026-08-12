import { describe, expect, it } from "vitest";

import { AcceptanceStatus, TaskStatus, type Task } from "../domain/types";
import {
  TaskAcceptanceNotFoundError,
  TaskAcceptanceNotReadyError,
  TaskAcceptanceService,
  type TaskAcceptanceRepository,
} from "./task-acceptance-service";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    projectId: "project-1",
    parentTaskId: null,
    title: "验收任务",
    prompt: "完成任务",
    acceptanceCriteria: null,
    acceptanceStatus: AcceptanceStatus.PENDING,
    acceptanceNote: null,
    acceptanceReviewedAt: null,
    status: TaskStatus.REVIEW,
    createdAt: new Date("2026-08-11T00:00:00.000Z"),
    updatedAt: new Date("2026-08-11T00:00:00.000Z"),
    ...overrides,
  };
}

class InMemoryAcceptanceRepository implements TaskAcceptanceRepository {
  constructor(readonly current: Task | null) {}

  async findTask(): Promise<Task | null> {
    return this.current;
  }

  async updateTaskAcceptance(_taskId: string, update: Pick<Task, "acceptanceStatus" | "acceptanceNote" | "acceptanceReviewedAt">): Promise<void> {
    if (!this.current) throw new Error("missing");
    Object.assign(this.current, update);
  }
}

describe("TaskAcceptanceService", () => {
  it("records the latest human acceptance decision, note, and timestamp", async () => {
    const repository = new InMemoryAcceptanceRepository(task({ acceptanceStatus: AcceptanceStatus.PASSED }));
    const reviewedAt = new Date("2026-08-11T01:02:03.000Z");
    const service = new TaskAcceptanceService({ repository, now: () => reviewedAt });

    await service.record("task-1", { status: AcceptanceStatus.FAILED, note: "缺少错误处理说明" });

    expect(repository.current).toMatchObject({
      acceptanceStatus: AcceptanceStatus.FAILED,
      acceptanceNote: "缺少错误处理说明",
      acceptanceReviewedAt: reviewedAt,
    });
  });

  it("rejects a pass while the task is still running", async () => {
    const service = new TaskAcceptanceService({ repository: new InMemoryAcceptanceRepository(task({ status: TaskStatus.RUNNING })) });

    await expect(service.record("task-1", { status: AcceptanceStatus.PASSED })).rejects.toBeInstanceOf(TaskAcceptanceNotReadyError);
  });

  it("throws a typed not-found error for a missing task", async () => {
    const service = new TaskAcceptanceService({ repository: new InMemoryAcceptanceRepository(null) });

    await expect(service.record("task-1", { status: AcceptanceStatus.PASSED })).rejects.toBeInstanceOf(TaskAcceptanceNotFoundError);
  });

  it("rejects whitespace-only and overlong acceptance notes", async () => {
    const service = new TaskAcceptanceService({ repository: new InMemoryAcceptanceRepository(task()) });

    await expect(service.record("task-1", { status: AcceptanceStatus.PASSED, note: "   " })).rejects.toThrow(
      "Acceptance note cannot be blank",
    );
    await expect(service.record("task-1", { status: AcceptanceStatus.PASSED, note: "x".repeat(4_001) })).rejects.toThrow(
      "Acceptance note must be at most 4000 characters",
    );
  });
});
