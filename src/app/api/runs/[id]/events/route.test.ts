import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { RunEventBus } from "../../../../../lib/services/run-event-bus";
import { RunEventStore } from "../../../../../lib/services/run-event-store";

import { createRunEventsHandler } from "../../../../../lib/services/run-events-sse";

const temporaryDirectories: string[] = [];
const stores: RunEventStore[] = [];
function createStore(directory: string, bus?: RunEventBus) {
  const store = new RunEventStore({runsDirectory: directory, bus});
  stores.push(store);
  return store;
}

afterEach(async () => {
  for (const store of stores.splice(0)) store.close?.();
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("GET /api/runs/[id]/events", () => {
  it("closes an aborted connection and lets a new reader resume from the last delivered frame", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentdeck-resume-"));
    temporaryDirectories.push(directory);
    const bus = new RunEventBus();
    const store = createStore(directory, bus);
    const handler = createRunEventsHandler({ store, bus });
    const context = { params: Promise.resolve({ id: "run-123" }) };
    const url = "http://localhost/api/runs/run-123/events";
    const controller = new AbortController();
    await store.append("run-123", { type: "run/started", params: {} });
    const first = await handler(new Request(url, { signal: controller.signal }), context);
    const reader = first.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("id: 1\n");
    controller.abort();
    await store.append("run-123", { type: "run/finished", params: {} });
    expect((await reader.read()).done).toBe(true);

    const resumed = await handler(new Request(url, { headers: { "Last-Event-ID": "1" } }), context);
    const resumedReader = resumed.body!.getReader();
    expect(new TextDecoder().decode((await resumedReader.read()).value)).toMatch(/run\/finished.*\nid: 2\n\n/);
    await resumedReader.cancel();
  });

  it("resumes after Last-Event-ID and streams only newer records with their ids", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentdeck-resume-"));
    temporaryDirectories.push(directory);
    const bus = new RunEventBus();
    const store = createStore(directory,bus);
    const handler = createRunEventsHandler({ store, bus });
    const context = {params: Promise.resolve({id:"run-123"})};
    const request = (id: string) => new Request("http://localhost/api/runs/run-123/events", {headers: {"Last-Event-ID": id}});
    for (let i=0;i<3;i++) await store.append("run-123",{type:"run/log",params:{i}});
    const response=await handler(request("2"),context);
    const reader=response.body!.getReader();
    const frame=async () => new TextDecoder().decode((await reader.read()).value);
    expect(await frame()).toMatch(/"sequence":3.*\nid: 3\n\n/);
    await store.append("run-123",{type:"run/log",params:{}});
    expect(await frame()).toMatch(/"sequence":4.*\nid: 4\n\n/);
    await reader.cancel();
    expect((await handler(request("-3"),context)).status).toBe(400);
  });

  it("replays persisted events as read-only SSE frames", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentdeck-sse-"));
    temporaryDirectories.push(directory);
    const store = createStore(directory);
    await store.append("run-123", { type: "run/started", params: { source: "test" } });
    const handler = createRunEventsHandler({ store, bus: new RunEventBus() });

    const response = await handler(new Request("http://localhost/api/runs/run-123/events"), {
      params: Promise.resolve({ id: "run-123" }),
    });

    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    const firstChunk = await reader?.read();
    const frame = new TextDecoder().decode(firstChunk?.value);
    expect(frame).toMatch(/^data: \{"sequence":1/);
    expect(frame).not.toContain("event:");
    await reader?.cancel();
  });

  it("does not lose or duplicate an event published while replay is in progress", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agentdeck-sse-"));
    temporaryDirectories.push(directory);
    const bus = new RunEventBus();
    const store = createStore(directory);
    let liveDeliveries = 0;
    const subscribe = bus.subscribe.bind(bus);
    vi.spyOn(bus, "subscribe").mockImplementation((runId, subscriber) =>
      subscribe(runId, (event) => {
        liveDeliveries += 1;
        subscriber(event);
      }),
    );
    const liveEvent = {
      sequence: 1,
      occurredAt: "2026-08-09T12:00:00.000Z",
      runId: "run-123",
      type: "run/started",
      params: { source: "live" },
    };
    vi.spyOn(store, "replay").mockImplementation(async () => {
      bus.publish(liveEvent);
      return [liveEvent];
    });
    const handler = createRunEventsHandler({ store, bus });

    const response = await handler(new Request("http://localhost/api/runs/run-123/events"), {
      params: Promise.resolve({ id: "run-123" }),
    });
    const reader = response.body?.getReader();
    const read = reader?.read();
    const firstChunk = await Promise.race([
      read,
      new Promise<undefined>((resolve) => setTimeout(resolve, 50)),
    ]);
    await reader?.cancel();

    const payload = new TextDecoder().decode(firstChunk?.value);
    expect(liveDeliveries).toBe(1);
    expect(payload.match(/data: \{"sequence":1/g)).toHaveLength(1);
  });
});
