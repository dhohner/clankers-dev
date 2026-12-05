import { chmod, mkdir, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";

import { expect, onTestFinished, test, vi } from "vitest";

import { SCAN_MS } from "../../hooks/scanner/timing.ts";
import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress, { installTaskProgress } from "../extension.ts";
import { readTaskFolder } from "../read-task-folder.ts";
import { eventually } from "./support/eventually.ts";
import { holdScanClock, startPi, textOf } from "./support/pi-session.ts";
import { project } from "./support/task-folder.ts";

const running = (title: string) => task("running", [], title);

type Listing = Awaited<ReturnType<typeof readTaskFolder>>;

// A session whose scans a test answers by hand, in any order.
function startWithHeldReads() {
  const answers: ((listing: Listing) => void)[] = [];
  const read = () => new Promise<Listing>((resolve) => answers.push(resolve));

  const pi = startPi((api) => installTaskProgress(api, read), { cwd: "/work" });

  return { answers, pi };
}

const found = (title: string): Listing =>
  new Map([["01-a.md", { isRead: true, text: running(title) }]]);

test("when scans overlap, an older scan that ends last never replaces the newer one's tasks", async () => {
  const { answers, pi } = startWithHeldReads();
  await pi.command();
  await pi.command();

  answers[1]?.(found("Newer"));
  await eventually(() => expect(textOf(pi)).toContain("Newer"));
  answers[0]?.(found("Older"));
  await new Promise(setImmediate);
  expect(textOf(pi)).toContain("Newer");
});

test("when the newest of overlapping scans cannot list the folder, an older scan that ends last changes nothing", async () => {
  const { answers, pi } = startWithHeldReads();
  await pi.command();
  answers[0]?.(found("Shown"));
  await eventually(() => expect(textOf(pi)).toContain("Shown"));
  await pi.command();
  await pi.command();

  answers[2]?.(undefined);
  await new Promise(setImmediate);
  answers[1]?.(found("Older"));
  await new Promise(setImmediate);
  expect(textOf(pi)).toContain("Shown");
});

test("a listing that fails while the folder exists keeps the shown tasks, and a removed folder clears them", async () => {
  holdScanClock();
  const { cwd, folder } = await project({ "01-alpha.md": running("Alpha") });
  onTestFinished(() => chmod(folder, 0o700).catch(() => {}));
  const reads: Promise<Listing>[] = [];

  const pi = startPi(
    (api) =>
      installTaskProgress(api, (path) => {
        const reading = readTaskFolder(path);
        reads.push(reading);

        return reading;
      }),
    { cwd },
  );

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));

  await chmod(folder, 0);
  vi.advanceTimersByTime(SCAN_MS);
  expect(reads).toHaveLength(2);
  expect(await reads[1]).toBeUndefined();
  expect(textOf(pi)).toContain("● Alpha");

  await chmod(folder, 0o700);
  await rm(folder, { recursive: true });
  vi.advanceTimersByTime(SCAN_MS);
  await eventually(() => expect(textOf(pi)).toContain("No agent tasks"));
});

test.for(["session_shutdown", "q"])("scanning stops after %s", async (end) => {
  holdScanClock();
  const { answers, pi } = startWithHeldReads();
  await pi.command();
  vi.advanceTimersByTime(SCAN_MS);
  expect(answers).toHaveLength(2);

  if (end === "q") pi.type("q");
  else await pi.emit(end);
  vi.advanceTimersByTime(10_000);
  expect(answers).toHaveLength(2);
});

test("an unreadable task file shows as invalid, an unreadable source map says so, and a link is no task file", async () => {
  const { cwd, folder } = await project({
    "01-alpha.md": running("Alpha"),
    "02-locked.md": running("Locked"),
    "source-map-a.md": sourceMap("Spec A", [["01-alpha.md"]]),
  });

  await chmod(join(folder, "02-locked.md"), 0);
  await chmod(join(folder, "source-map-a.md"), 0);
  await symlink(join(folder, "01-alpha.md"), join(folder, "03-link.md"));
  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
  const screen = textOf(pi);
  expect(screen).toContain("! 02-locked.md");
  expect(screen).toMatch(/unreadable/);
  expect(screen).toContain("0/2");
});

test("a task file that starts with a byte order mark reads as in Claude Code", async () => {
  const { cwd } = await project({ "01-alpha.md": `﻿${running("Alpha")}` });
  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
});

test("the panel leaves the task folder as it is", async () => {
  holdScanClock();
  const { cwd, folder } = await project({ "01-alpha.md": running("Alpha") });
  await mkdir(join(folder, "notes"));

  const state = async () => ({
    names: (await readdir(folder)).toSorted(),
    text: await readFile(join(folder, "01-alpha.md"), "utf8"),
    changed: [(await stat(folder)).mtimeMs, (await stat(join(folder, "01-alpha.md"))).mtimeMs],
  });

  const before = await state();
  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
  vi.advanceTimersByTime(10_000);
  pi.type("\x1b");
  await pi.command();
  pi.type("q");
  expect(await state()).toEqual(before);
});

test("an older scan that ends first changes nothing while the newest one still runs, or after it fails", async () => {
  const { answers, pi } = startWithHeldReads();
  await pi.command();
  answers[0]?.(found("Shown"));
  await eventually(() => expect(textOf(pi)).toContain("Shown"));
  await pi.command();
  await pi.command();

  answers[1]?.(found("Older"));
  await new Promise(setImmediate);
  const during = textOf(pi).includes("Shown");
  answers[2]?.(undefined);
  await new Promise(setImmediate);
  expect({ during, after: textOf(pi).includes("Shown") }).toEqual({ during: true, after: true });
});

test("a read of a folder that a caller has listed reads only the listed files", async () => {
  const { folder } = await project({
    "01-alpha.md": running("Alpha"),
    "02-beta.md": running("Beta"),
  });

  expect([...((await readTaskFolder(folder, ["01-alpha.md"])) ?? []).keys()]).toEqual([
    "01-alpha.md",
  ]);
});
