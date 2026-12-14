import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import ts from "typescript";
import { RunEventStore } from "../src/lib/services/run-event-store";

const baseline = "4ff2c465160f2dc8f662896836656f1602adb2ce";
const temp = mkdtempSync(join(tmpdir(), "agentdeck-benchmark-"));
const count = 10_000;
const cursor = 8_000;

// V1 had only built-in runtime imports. Compile its actual store without changing the checkout.
function legacyStore(): RunEventStore {
  const source = execFileSync("git", ["show", baseline + ":src/lib/services/run-event-store.ts"], { encoding: "utf8" });
  const file = join(temp, "legacy.cjs");
  writeFileSync(file, ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
  const Legacy = createRequire(file)(file).RunEventStore;
  return new Legacy({ runsDirectory: temp });
}

const legacy = process.argv.includes("--baseline");
const store = legacy ? legacyStore() : new RunEventStore({ runsDirectory: temp });
try {
  const timings: number[] = [];
  const start = performance.now();
  for (let index = 0; index < count; index++) {
    const t = performance.now();
    const event = await store.append("run-bench", {
      type: "process/stdout", params: { text: "controlled output " + index },
    });
    timings.push(performance.now() - t);
    if (event.sequence !== index + 1) throw new Error("Sequence gap");
  }
  const totalMs = performance.now() - start;
  const history = await store.replay("run-bench", cursor);
  if (history.length !== count - (legacy ? 0 : cursor)
    || history.some((event, index) => event.sequence !== (legacy ? 0 : cursor) + 1 + index)) {
    throw new Error("Unexpected reconnect result");
  }
  timings.sort((a, b) => a - b);
  console.log(JSON.stringify({
    version: legacy ? baseline : "V2", node: process.version, platform: process.platform,
    count, totalMs: Number(totalMs.toFixed(2)), appendP95Ms: Number(timings[9499].toFixed(4)),
    cursor, replayed: history.length,
  }, null, 2));
} finally {
  if (!legacy) store.close();
  rmSync(temp, { recursive: true, force: true });
}
