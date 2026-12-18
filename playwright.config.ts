import path from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * Drives the real app in a real browser with a pretend microphone. The server
 * runs in local test mode: test sign-in, an offline stand-in for the AI, and a
 * throwaway database, so the run is free and repeatable.
 */
const PORT = 3200;
const dataDir = path.join(process.cwd(), ".data", "e2e");

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 390, height: 844 },
    permissions: ["microphone"],
    trace: "off",
    launchOptions: {
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    },
  },
  webServer: {
    command: `rm -rf "${dataDir}" && pnpm build && pnpm start --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/sign-in`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: {
      NEXT_PUBLIC_AUTH_MODE: "dev",
      IDEAGURU_AI: "fake",
      IDEAGURU_DATA_DIR: dataDir,
      IDEAGURU_MONTHLY_MINUTES_PER_USER: "300",
    },
  },
});
