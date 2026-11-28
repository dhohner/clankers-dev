import { defineConfig } from "vitest/config";

// Each plugin keeps its own vitest.config.ts, which Vitest loads as a project. One run
// then reports every suite in one place instead of pnpm framing three separate runs.
export default defineConfig({
  test: {
    // A plugin without a Vitest config, such as task-executor, whose mod tests run under
    // `claude plugin test`, is no project.
    projects: ["plugins/*/vitest.config.{ts,mts}"],
  },
});
