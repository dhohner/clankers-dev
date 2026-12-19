import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createProcessFixture } from "../support/process-fixture.ts";

let fixture: ReturnType<typeof createProcessFixture>;

let child: ChildProcess | undefined;

beforeAll(() => {
  fixture = createProcessFixture();
});

afterEach(() => child?.kill("SIGKILL"));

afterAll(() => fixture?.dispose());

async function runHost(mode: "standard" | "none" | "linux") {
  const script = new URL("../fixtures/pi-integration.mjs", import.meta.url);
  child = spawn(process.execPath, [fileURLToPath(script)], {
    env: {
      ...process.env,
      PI_CODING_AGENT_DIR: join(fixture.directory, `agent-${mode}`),
      INSOMNIAC_TEST_TOOLS: mode === "none" ? "none" : "standard",
      INSOMNIAC_TEST_NATIVE: String(mode === "linux"),
      INSOMNIAC_TEST_EXECUTABLE: fixture.executable,
      INSOMNIAC_TEST_LOG: join(fixture.directory, "integration.log"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout!.on("data", (data) => {
    output += data;
  });
  child.stderr!.on("data", (data) => {
    output += data;
  });
  const [code] = await once(child, "exit");
  expect(code, output).toBe(0);

  return output;
}

it.each(["standard", "none"] as const)(
  "loads Pi with %s available and releases fake processes",
  async (tools) => {
    const output = await runHost(tools);

    expect(output).toContain("Pi lifecycle integration passed");
    expect(output).toContain("Pi confirmation integration passed");
  },
  10000,
);

it.runIf(process.platform === "linux")(
  "loads the default extension on Linux without starting macOS tools",
  async () => {
    expect(await runHost("linux")).toContain("Pi Linux integration passed");
  },
  10000,
);
