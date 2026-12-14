import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it("does not migrate storage or restart tasks while Next imports routes at build time", async () => {
  const root = await mkdtemp(join(tmpdir(), "agentdeck-build-"));
  const path = join(root, "data.json");
  vi.stubEnv("AGENTDECK_DATA_PATH", path);
  vi.stubEnv("AGENTDECK_E2E_STUB", "1");
  vi.stubEnv("NEXT_PHASE", "phase-production-build");
  try {
    await import("../../app/api/tasks/route");
    expect(existsSync(path + ".sqlite")).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    const g = globalThis as typeof globalThis & {agentDeckComposition?: {runEventStore:{close():void}}};
    g.agentDeckComposition?.runEventStore.close();
    delete g.agentDeckComposition;
    await rm(root, {recursive:true,force:true});
  }
});
