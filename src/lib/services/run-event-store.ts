import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";

import type { RunEventBus } from "./run-event-bus";

export type RunEventInput = {
  type: string;
  params: unknown;
};

export type RunEvent = RunEventInput & {
  sequence: number;
  occurredAt: string;
  runId: string;
};

type RunEventStoreOptions = {
  runsDirectory?: string;
  databasePath?: string;
  keepOpen?: boolean;
  now?: () => Date;
  bus?: Pick<RunEventBus, "publish">;
};

const sensitiveKey = /(authorization|token|secret|api[_-]?key|password|credential)/i;
const bearerValue = /(\bBearer\s+)[^\s,;]+/gi;
const namedValue = /(\b(?:token|access[_-]?token|api[_-]?key|apikey|secret)\s*[=:]\s*)[^\s,;]+/gi;
const githubToken = /\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g;

function redactString(value: string): string {
  return value
    .replace(bearerValue, "$1[REDACTED]")
    .replace(namedValue, "$1[REDACTED]")
    .replace(githubToken, "[REDACTED]");
}

function redact(value: unknown, key?: string): unknown {
  if (key && sensitiveKey.test(key)) {
    return "[REDACTED]";
  }

  if (typeof value === "string") {
    return redactString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }

  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([property, item]) => [property, redact(item, property)]),
    );
  }

  return value;
}

export function assertRunId(runId: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(runId)) {
    throw new TypeError("Invalid run id");
  }
}

export type EmitRunEvent = (runId: string, input: RunEventInput) => RunEvent;

/** A single SQLite transaction can change the run state and record its boundary event. */
export class RunEventStore {
  private readonly runsDirectory: string;
  private readonly path: string;
  private connection?: DatabaseSync;

  constructor(private readonly options: RunEventStoreOptions = {}) {
    this.runsDirectory = resolve(options.runsDirectory ?? join(process.cwd(), ".agentdeck", "runs"));
    this.path = options.databasePath ?? join(this.runsDirectory, "events.sqlite");
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
  }

  private open(): DatabaseSync {
    if (this.connection) return this.connection;
    mkdirSync(dirname(this.path), { recursive: true });
    const db = new DatabaseSync(this.path);
    try {
      db.exec(`
        PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS task_state (
          id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS run_events (
          run_id TEXT NOT NULL, sequence INTEGER NOT NULL CHECK(sequence > 0),
          occurred_at TEXT NOT NULL, type TEXT NOT NULL, params TEXT NOT NULL,
          PRIMARY KEY (run_id, sequence)
        ) WITHOUT ROWID;
      `);
      this.connection = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  // Legacy files remain untouched. A failed import rolls back the whole run.
  private lastSequence(db: DatabaseSync, runId: string): number {
    const row = db.prepare(
      "SELECT sequence FROM run_events WHERE run_id=? ORDER BY sequence DESC LIMIT 1",
    ).get(runId);
    if (row) return Number(row.sequence);
    const file = join(this.runsDirectory, runId + ".jsonl");
    if (!existsSync(file)) return 0;
    const insert = db.prepare("INSERT INTO run_events VALUES (?, ?, ?, ?, ?)");
    let last = 0;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const ev: RunEvent = JSON.parse(line);
      if (ev.runId !== runId || !Number.isSafeInteger(ev.sequence) || ev.sequence <= 0
        || typeof ev.type !== "string" || typeof ev.occurredAt !== "string") {
        throw new Error("Invalid legacy event for " + runId);
      }
      insert.run(runId, ev.sequence, ev.occurredAt, ev.type, JSON.stringify(redact(ev.params ?? null)));
      last = Math.max(last, ev.sequence);
    }
    return last;
  }

  transaction<T>(action: (db: DatabaseSync, emit: EmitRunEvent) => T): T {
    const db = this.open();
    const changes: RunEvent[] = [];
    let result: T;
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        result = action(db, (runId, input) => {
          assertRunId(runId);
          const event: RunEvent = {
            sequence: this.lastSequence(db, runId) + 1,
            occurredAt: (this.options.now?.() ?? new Date()).toISOString(),
            runId, type: input.type, params: redact(input.params ?? null),
          };
          db.prepare("INSERT INTO run_events VALUES (?, ?, ?, ?, ?)").run(
            runId, event.sequence, event.occurredAt, event.type, JSON.stringify(event.params),
          );
          changes.push(event);
          return event;
        });
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } finally {
      if (this.options.keepOpen === false) this.close();
    }
    for (const event of changes) this.options.bus?.publish(event);
    return result;
  }

  async append(runId: string, input: RunEventInput): Promise<RunEvent> {
    return this.transaction((_db, emit) => emit(runId, input));
  }

  async replay(runId: string, after = 0): Promise<RunEvent[]> {
    assertRunId(runId);
    if (!Number.isSafeInteger(after) || after < 0) throw new TypeError("Invalid event cursor");
    return this.transaction((db) => {
      this.lastSequence(db, runId);
      return db.prepare(`
        SELECT sequence, occurred_at, type, params FROM run_events
        WHERE run_id=? AND sequence>? ORDER BY sequence
      `).all(runId, after).map(row => ({
        sequence: Number(row.sequence), occurredAt: String(row.occurred_at), runId,
        type: String(row.type), params: JSON.parse(String(row.params)),
      }));
    });
  }
}
