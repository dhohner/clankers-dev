import { chmod } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "vitest";

import { sourceMap } from "../../tests/support/task-files.ts";
import taskProgress, { installTaskProgress } from "../extension.ts";
import { readTaskFolder } from "../read-task-folder.ts";
import { eventually } from "./support/eventually.ts";
import { holdScanClock, startPi, textOf } from "./support/pi-session.ts";
import { RUNNING_ALPHA, project } from "./support/task-folder.ts";

const isShown = (pi: { screen: () => string[] }) => textOf(pi).includes("Task progress");

// A session whose start opened the panel by itself in a terminal this wide.
async function startedAt(columns: number) {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, columns });
  await pi.emit("session_start");
  await eventually(() => expect(pi.overlays).toHaveLength(1));

  return pi;
}

test("at session start with a task file and 120 columns the panel shows, and typed text goes to the editor", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, columns: 120 });

  await pi.emit("session_start");
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
});

test.for([
  ["a missing folder", undefined],
  ["an empty folder", {}],
  ["a folder with only a source map", { "source-map-a.md": sourceMap("Spec A", [[]]) }],
  ["a folder with only other Markdown files", { "notes.md": "# Notes\n", "1-short.md": "# One\n" }],
] as const)("at session start with %s no panel opens", async ([, files]) => {
  const { cwd } = await project(files);
  const pi = startPi(taskProgress, { cwd, columns: 120 });

  await pi.emit("session_start");
  expect(pi.overlays).toEqual([]);
});

test("at session start an unreadable task file still opens the panel", async () => {
  const { cwd, folder } = await project(RUNNING_ALPHA);
  await chmod(join(folder, "01-alpha.md"), 0o000);
  const pi = startPi(taskProgress, { cwd, columns: 120 });

  await pi.emit("session_start");
  await eventually(() => expect(isShown(pi)).toBe(true));
});

test("at session start with 119 columns the panel is hidden, a resize to 120 shows it, and a resize back to 119 hides it", async () => {
  const pi = await startedAt(119);

  const shown = [isShown(pi)];
  pi.resize(120);
  shown.push(isShown(pi));
  pi.resize(119);
  shown.push(isShown(pi));
  expect(shown).toEqual([false, true, false]);
});

test("/task-progress shows a panel that 119 columns hid and gives it the keyboard", async () => {
  const pi = await startedAt(119);

  await pi.command();
  pi.type("a");
  expect({ isShown: isShown(pi), editor: pi.editor.getText() }).toEqual({
    isShown: true,
    editor: "",
  });
});

test("after /task-progress the panel stays shown at any width", async () => {
  const pi = await startedAt(120);

  await pi.command();
  pi.type("\u001b");
  pi.resize(80);
  expect(isShown(pi)).toBe(true);
});

test("/task-progress while session start reads the folder leaves one panel with the keyboard", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, columns: 120 });

  const starting = pi.emit("session_start");
  await pi.command();
  await starting;
  pi.type("a");
  expect({ overlays: pi.overlays.length, editor: pi.editor.getText() }).toEqual({
    overlays: 1,
    editor: "",
  });
});

// A session in a project with a task file whose reads of it wait for `release`.
async function startWithHeldRead() {
  const { cwd } = await project(RUNNING_ALPHA);
  let release: (() => void) | undefined;

  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  const pi = startPi(
    (api) =>
      installTaskProgress(api, async (...args: Parameters<typeof readTaskFolder>) => {
        await released;

        return readTaskFolder(...args);
      }),
    { cwd, columns: 120 },
  );

  return { pi, release: () => release?.() };
}

test("q on the /task-progress panel while session start reads the folder leaves no panel", async () => {
  const { pi, release } = await startWithHeldRead();

  const starting = pi.emit("session_start");
  await pi.command();
  pi.type("q");
  release();
  await starting;
  expect(pi.overlays).toEqual([]);
});

test("a session shutdown while session start reads the folder leaves no panel", async () => {
  const { pi, release } = await startWithHeldRead();

  const starting = pi.emit("session_start");
  await pi.emit("session_shutdown");
  release();
  await starting;
  expect(pi.overlays).toEqual([]);
});

// A session whose reads of the task folder a test sees by their arguments.
function startRecordingReads(cwd: string) {
  const reads: Parameters<typeof readTaskFolder>[] = [];

  const pi = startPi(
    (api) =>
      installTaskProgress(api, (...args) => {
        reads.push(args);

        return readTaskFolder(...args);
      }),
    { cwd, columns: 120 },
  );

  return { pi, reads };
}

test("at session start with only a source map no file of the folder is read", async () => {
  const { cwd } = await project({ "source-map-a.md": sourceMap("Spec A", [[]]) });
  const { pi, reads } = startRecordingReads(cwd);

  await pi.emit("session_start");
  expect(reads).toEqual([]);
});

test("at session start with a task file the panel reads the files of the listing that found it", async () => {
  holdScanClock();
  const { cwd, folder } = await project(RUNNING_ALPHA);
  const { pi, reads } = startRecordingReads(cwd);

  await pi.emit("session_start");
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
  expect(reads).toEqual([[folder, ["01-alpha.md"]]]);
});
