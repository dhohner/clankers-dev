import { expect, mock, test } from "claude-code/testing";

import {
  CWD,
  PANE,
  PROGRESS,
  SUBDIRECTORY,
  fakeFolder,
  progressWrites,
  runCommand,
  start,
} from "./support/session";
import type { Files } from "./support/session";
import { task } from "./support/task-files";
import { texts, rowsByGroup, firstGroupRows, markerOf } from "./support/drawn";

// The shown task titles, for tests whose edit turns Alpha into Bravo.
const titles = async (ui: Parameters<typeof texts>[0]) =>
  (await texts(ui)).filter((text) => /^(Alpha|Bravo)$/.test(text));

test("after one refused progress write in a timed scan, a later scan shows the change", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Before")]]);
  fakeFolder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-alpha.md", task("running", [], "After"));
  writes.refuse(1);
  await clock.advance(10_000);
  expect({ refusals: writes.refusals, rows: await rowsByGroup(ui) }).toEqual({
    refusals: 0,
    rows: { "Other tasks 0/1": [expect.stringMatching(/running.*After$/)] },
  });
  await ui.unmount();
});

test("after a refused first progress write at session start, the pane opens and a timed scan shows the change", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Before")]]);
  fakeFolder(on, files);
  const writes = progressWrites(on);
  writes.refuse(1);
  const opened = await start($, on);

  files.set("01-alpha.md", task("running", [], "After"));
  await clock.advance(10_000);
  const ui = await $.ui.mount(PANE);
  const titles = (await texts(ui)).filter((text) => /^(Before|After)$/.test(text));
  expect({ refusals: writes.refusals, opened, titles }).toEqual({
    refusals: 0,
    opened: ["task-progress"],
    titles: ["After"],
  });
  await ui.unmount();
});

const DEPENDENT_FILES = () =>
  new Map([
    ["01-first.md", task("done", [], "First")],
    ["02-after.md", task("pending", ["01-first.md"], "Dependent")],
    ["03-running.md", task("running", [], "Running")],
  ]);

async function dependentMarker(ui: { drawn: () => Promise<unknown> }) {
  return markerOf(await firstGroupRows(ui), "Dependent");
}

test("a timed scan that started before /task-progress never shows its older reading", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  const state = fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("03-running.md", task("running", [], "Running again"));
  const held = state.pause("03-running.md");
  const timed = clock.advance(2_000);
  await held.reached;
  files.set("01-first.md", task("pending", [], "First"));
  await runCommand($);
  held.release();
  await timed;
  const after = await dependentMarker(ui);

  files.set("01-first.md", task("done", [], "First"));
  await clock.advance(2_000);
  const back = await dependentMarker(ui);
  expect({ after, back }).toEqual({
    after: "waiting",
    back: "ready",
  });
  await ui.unmount();
});

test("a timed scan whose write lands after /task-progress never leaves its older progress", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  fakeFolder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const timed = clock.advance(2_000);
  await held.reached;
  files.set("01-first.md", task("done", [], "First"));
  await runCommand($);
  held.release();
  await timed;
  expect(await dependentMarker(ui)).toBe("ready");
  await ui.unmount();
});

test("a scan of unchanged files while an older write waits shows the files as soon as that write lands", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  fakeFolder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const ran = runCommand($);
  await held.reached;
  files.set("01-first.md", task("done", [], "First"));
  await clock.advance(2_000);
  held.release();
  await ran;
  expect(await dependentMarker(ui)).toBe("ready");
  await ui.unmount();
});

test("after a refused newer write, an older write that lands late is replaced", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  fakeFolder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const older = runCommand($);
  await held.reached;
  files.set("01-first.md", task("done", [], "First"));
  writes.refuse(1);
  await runCommand($).catch(() => undefined);
  held.release();
  await older;
  await clock.advance(10_000);
  expect(await dependentMarker(ui)).toBe("ready");
  await ui.unmount();
});

test("a newer scan whose read of the stored progress arrives after an older write lands still shows the files", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  fakeFolder(on, files);
  const writes = progressWrites(on);
  let whileAnswered: (() => Promise<void>) | undefined;
  on("state.get", PROGRESS, async (_, e, next) => {
    const hold = whileAnswered;
    whileAnswered = undefined;
    const answer = await next(e);

    if (hold !== undefined) await hold();

    return answer;
  });
  await start($, on);

  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const older = runCommand($);
  await held.reached;
  files.set("01-first.md", task("done", [], "First"));
  whileAnswered = async () => {
    held.release();
    await held.landed;
  };

  await Promise.all([older, runCommand($)]);
  await clock.advance(10_000);
  const ui = await $.ui.mount(PANE);
  expect(await dependentMarker(ui)).toBe("ready");
  await ui.unmount();
});

test("scans of unchanged files after a write leave the stored progress unread", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  fakeFolder(on, files);
  let gets = 0;
  on("state.get", PROGRESS, (_, e, next) => {
    gets += 1;

    return next(e);
  });
  await start($, on);
  files.set("01-first.md", task("pending", [], "First"));
  await clock.advance(2_000);
  const before = gets;
  await clock.advance(10_000);
  expect({ written: before > 0, idle: gets - before }).toEqual({
    written: true,
    idle: 0,
  });
});

test("/task-progress shows the files after another hook rewrote the stored progress", async ($, on) => {
  mock.clock(on);
  fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  let rewrites = 1;
  on("state.set", PROGRESS, (_, e, next) => {
    if (rewrites === 0) return next(e);
    rewrites -= 1;

    return next({ ...e, value: { shape: "progress-2", value: { groups: [] } } });
  });
  await start($, on);

  await runCommand($);
  const ui = await $.ui.mount(PANE);
  expect(await texts(ui)).toContain("Alpha");
  await ui.unmount();
});

test("a timed scan whose working copy lookup answers after /task-progress leaves the next timed scan on the folder the command found", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.copy = null;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.root = SUBDIRECTORY;
  const held = state.pauseDetect();
  const timed = clock.advance(2_000);
  await held.reached;
  state.copy = { root: CWD, mainRoot: CWD };
  await runCommand($);
  held.release();
  await timed;
  const landed = (await texts(ui)).includes("Alpha");
  await clock.advance(2_000);
  expect({ landed, next: (await texts(ui)).includes("Alpha") }).toEqual({
    landed: true,
    next: true,
  });
  await ui.unmount();
});

test("a timed scan that reuses the folder while /task-progress looks up the working copy leaves the command's folder in place", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.copy = null;
  state.root = SUBDIRECTORY;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.copy = { root: CWD, mainRoot: CWD };
  const held = state.pauseDetect();
  const ran = runCommand($);
  await held.reached;
  await clock.advance(2_000);
  held.release();
  await ran;
  const commanded = (await texts(ui)).includes("Alpha");
  await clock.advance(10_000);
  expect({ commanded, timed: (await texts(ui)).includes("Alpha") }).toEqual({
    commanded: true,
    timed: true,
  });
  await ui.unmount();
});

test("a timed scan that reuses the folder and answers after /task-progress moved it leaves the command's folder in place", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.copy = null;
  state.root = SUBDIRECTORY;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const held = state.pauseRoot();
  const timed = clock.advance(2_000);
  await held.reached;
  state.copy = { root: CWD, mainRoot: CWD };
  await runCommand($);
  held.release();
  await timed;
  const landed = (await texts(ui)).includes("Alpha");
  await clock.advance(10_000);
  expect({ landed, timed: (await texts(ui)).includes("Alpha") }).toEqual({
    landed: true,
    timed: true,
  });
  await ui.unmount();
});

test("a timed scan that started before /task-progress and finds its folder while the command reads leaves the command's reading of an edit that kept size and time", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Alpha")]]);
  const state = fakeFolder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const lookup = state.pauseRoot();
  const timed = clock.advance(2_000);
  await lookup.reached;
  files.set("01-alpha.md", task("running", [], "Bravo"));
  const read = state.pause("01-alpha.md");
  const ran = runCommand($);
  await read.reached;
  lookup.release();
  await timed;
  read.release();
  await ran;
  const commanded = await titles(ui);
  await clock.advance(2_000);
  expect({ commanded, timed: await titles(ui) }).toEqual({
    commanded: ["Bravo"],
    timed: ["Bravo"],
  });
  await ui.unmount();
});

test("a timed scan while the write of /task-progress waits leaves the command's reading of an edit that kept size and time", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Alpha")]]);
  const state = fakeFolder(on, files);
  state.keepsMtime = true;
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-alpha.md", task("running", [], "Bravo"));
  const held = writes.pause();
  const ran = runCommand($);
  await held.reached;
  await clock.advance(2_000);
  held.release();
  await ran;
  expect(await titles(ui)).toEqual(["Bravo"]);
  await ui.unmount();
});
