import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { RunEventBus } from "./run-event-bus";
import { RunEventStore } from "./run-event-store";

const temporaryDirectories: string[] = [];
const stores: RunEventStore[] = [];
function track(store: RunEventStore) {
  stores.push(store);
  return store;
}

async function createStore() {
  const directory = await mkdtemp(join(tmpdir(), "agentdeck-events-"));
  temporaryDirectories.push(directory);
  return {
    directory,
    store: track(new RunEventStore({
      runsDirectory: directory,
      now: () => new Date("2026-08-09T12:00:00.000Z"),
    })),
  };
}

afterEach(async () => {
  for (const store of stores.splice(0)) store.close?.();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("RunEventStore", () => {
  it("publishes the redacted persisted event to its event bus", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentdeck-events-"));
    temporaryDirectories.push(directory);
    const bus = new RunEventBus();
    const received: unknown[] = [];
    bus.subscribe("run-123", (event) => received.push(event.params));
    const store = track(new RunEventStore({ runsDirectory: directory, bus }));

    await store.append("run-123", {
      type: "run/log",
      params: { token: "do-not-broadcast" },
    });

    expect(received).toEqual([{ token: "[REDACTED]" }]);
  });

  it("rejects a run id that could escape the server-derived run directory", async () => {
    const { store } = await createStore();

    await expect(
      store.append("../outside", { type: "run/started", params: {} }),
    ).rejects.toThrow("Invalid run id");
  });

  it("redacts bearer credentials and token-like values before persistence", async () => {
    const { directory, store } = await createStore();

    await store.append("run-123", {
      type: "run/log",
      params: {
        authorization: "Bearer top-secret-value",
        accessToken: "ghp_1234567890abcdefghijk",
        message: "upstream replied token=do-not-save-this",
      },
    });

    const db = new DatabaseSync(join(directory, "events.sqlite"), { readOnly: true });
    const persisted = String(db.prepare("SELECT params FROM run_events").get()?.params);
    db.close();
    expect(persisted).not.toContain("top-secret-value");
    expect(persisted).not.toContain("ghp_1234567890abcdefghijk");
    expect(persisted).not.toContain("do-not-save-this");
    expect(JSON.parse(persisted)).toMatchObject({
        authorization: "[REDACTED]",
        accessToken: "[REDACTED]",
        message: "upstream replied token=[REDACTED]",
    });
  });

  it("imports JSONL once and allocates sequences across two SQLite writers", async () => {
    const { directory, store } = await createStore();
    const old = { runId: "run-123", sequence: 1, occurredAt: "2026-08-09T10:00:00Z", type: "run/started", params: {} };
    const path = join(directory, "run-123.jsonl");
    await writeFile(path, JSON.stringify(old) + "\n");
    const second = track(new RunEventStore({ runsDirectory: directory }));
    const writes = await Promise.all(Array.from({length: 30}, (_, i) =>
      (i % 2 ? store : second).append("run-123", { type: "run/progress", params: { step: i } })));
    expect(writes.map(e => e.sequence)).toEqual(Array.from({length: 30}, (_, i) => i + 2));
    expect(await readFile(path, "utf8")).toBe(JSON.stringify(old) + "\n");
    expect(await second.replay("run-123")).toEqual([old, ...writes]);
    expect(await second.replay("run-123", 29)).toEqual(writes.slice(-2));
    expect((await second.append("other", {type:"run/started",params:{}})).sequence).toBe(1);
  });

  it("does not partially import a broken history and accepts a repaired source", async () => {
    const {directory,store} = await createStore();
    const row = JSON.stringify({runId:"old",sequence:1,occurredAt:"2026-08-09T10:00:00Z",type:"run/started",params:{}});
    await writeFile(join(directory,"old.jsonl"), row + "\n{");
    await expect(store.replay("old")).rejects.toThrow();
    const db = new DatabaseSync(join(directory, "events.sqlite"), { readOnly: true });
    expect(db.prepare("SELECT count(*) AS n FROM run_events").get()?.n).toBe(0);
    db.close();
    await writeFile(join(directory,"old.jsonl"),row);
    expect(await store.replay("old")).toEqual([JSON.parse(row)]);
  });

  it("replays persisted events in sequence order from a new store instance", async () => {
    const { directory, store } = await createStore();
    await store.append("run-123", { type: "run/started", params: {} });
    await store.append("run-123", { type: "run/finished", params: {} });

    const replayed = await track(new RunEventStore({ runsDirectory: directory })).replay(
      "run-123",
    );

    expect(replayed.map((event) => [event.sequence, event.type])).toEqual([
      [1, "run/started"],
      [2, "run/finished"],
    ]);
  });
});
