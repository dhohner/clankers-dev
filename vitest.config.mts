import { defineConfig } from "vitest/config";

// Vitest loads each plugin's own config as a project, so one run reports every suite in one place.
export default defineConfig({
  test: {
    // The Claude Code tests of task-executor run under `claude plugin test` instead.
    projects: ["plugins/*/vitest.config.{ts,mts}"],
  },
});
