import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const e2eDataPath = join(mkdtempSync(join(tmpdir(), "agentdeck-e2e-data-")), "data.json");
const e2eBaseUrl = "http://127.0.0.1:3200";

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  webServer: {
    command: "npm run dev -- --hostname 127.0.0.1 --port 3200",
    env: { AGENTDECK_DATA_PATH: e2eDataPath, AGENTDECK_E2E_STUB: "1", AGENTDECK_E2E_ASYNC_INPUT: "1" },
    url: e2eBaseUrl,
    reuseExistingServer: false,
  },
  use: {
    baseURL: e2eBaseUrl,
  },
});
