import { defineConfig } from "vitest/config";

export default defineConfig({
  // Shared test helpers otherwise inherit Claude Code's optional generated tsconfig.
  tsconfig: "./pi/tsconfig.json",
  test: {
    name: { label: "task-executor", color: "yellow" },
    // `claude plugin test` runs every *.test.ts under the plugin, so the Pi tests end in .spec.ts.
    include: ["pi/test/**/*.spec.ts"],
    allowOnly: false,
    isolate: false,
    expect: { requireAssertions: true },
    sequence: { shuffle: { files: true, tests: true } },
  },
});
