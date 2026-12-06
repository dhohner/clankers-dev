import { expect, mock, test } from "claude-code/testing";
import type { Engine } from "claude-code/testing";

import {
  CWD,
  FOLDER,
  PANE,
  PROGRESS,
  MAX_READ,
  SUBDIRECTORY,
  utf8,
  fakeFolder,
  runCommand,
  start,
} from "./support/session";
import type { Files } from "./support/session";
import { task, sourceMap, raw } from "./support/task-files";
import { headers, texts, rowsByGroup } from "./support/drawn";
import { TASK_FOLDER } from "../hooks/progress/task-folder";

const KEEPING_CASES: [string, (state: ReturnType<typeof fakeFolder>) => void][] = [
  ["a shell cd into a subdirectory", (state) => (state.cwd = SUBDIRECTORY)],
  [
    "a shell cd into a subdirectory outside a working copy",
    (state) => {
      state.copy = null;
      state.cwd = SUBDIRECTORY;
    },
  ],
  [
    "a move of the session root into a subdirectory of the working copy",
    (state) => (state.root = SUBDIRECTORY),
  ],
  [
    "a move of the session root into a subdirectory of a linked worktree",
    (state) => {
      state.copy = { root: CWD, mainRoot: "/main" };
      state.root = SUBDIRECTORY;
    },
  ],
  ["a failed listing of a folder that still exists", (state) => (state.refusesList = true)],
  [
    "a failed listing whose existence check fails too",
    (state) => {
      state.refusesList = true;
      state.refusesExists = true;
    },
  ],
];

for (const [name, change] of KEEPING_CASES) {
  test(`after ${name}, a timed scan and /task-progress keep the shown tasks`, async ($, on) => {
    const clock = mock.clock(on);
    const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
    await start($, on);
    const ui = await $.ui.mount(PANE);

    change(state);
    await clock.advance(10_000);
    const timed = await headers(ui);
    const ran = await runCommand($);
    expect({ timed, ran, commanded: await headers(ui) }).toEqual({
      timed: ["Other tasks 0/1"],
      ran: { text: "Task progress pane opened." },
      commanded: ["Other tasks 0/1"],
    });
    await ui.unmount();
  });
}

test("when the working copy cannot be detected, the pane shows the tasks under the session root", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.refusesDetect = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const started = await headers(ui);
  state.files?.set("02-beta.md", task("pending", [], "Beta"));
  await clock.advance(10_000);
  expect({ started, timed: await headers(ui) }).toEqual({
    started: ["Other tasks 0/1"],
    timed: ["Other tasks 0/2"],
  });
  await ui.unmount();
});

test("a working copy lookup that rejects at /task-progress keeps the folder found earlier for the same session root", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.root = SUBDIRECTORY;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.refusesDetect = true;
  await runCommand($);
  const commanded = await headers(ui);
  await clock.advance(10_000);
  expect({ commanded, timed: await headers(ui) }).toEqual({
    commanded: ["Other tasks 0/1"],
    timed: ["Other tasks 0/1"],
  });
  await ui.unmount();
});

test("after a working copy lookup rejects for a new session root, a timed scan finds the copy within 10 seconds of detection recovering", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.root = SUBDIRECTORY;
  state.refusesDetect = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const started = await texts(ui);
  state.refusesDetect = false;
  await clock.advance(10_000);
  expect({ started, timed: await headers(ui) }).toEqual({
    started: ["No agent tasks in action-items/agent-tasks/"],
    timed: ["Other tasks 0/1"],
  });
  await ui.unmount();
});

test("while working copy lookups keep rejecting, timed scans retry the lookup at most once every 8 seconds", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.refusesDetect = true;
  await start($, on);

  state.detections = 0;
  await clock.advance(20_000);
  expect(state.detections).toBe(2);
});

test("a working copy that appears around an unchanged session root moves the folder at /task-progress", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  state.copy = null;
  state.root = SUBDIRECTORY;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.copy = { root: CWD, mainRoot: CWD };
  await clock.advance(10_000);
  const timed = await texts(ui);
  await runCommand($);
  expect({ timed, commanded: await headers(ui) }).toEqual({
    timed: ["No agent tasks in action-items/agent-tasks/"],
    commanded: ["Other tasks 0/1"],
  });
  await ui.unmount();
});

// Each case moves the task folder from the session root to the working copy's
// root while the edit to the file keeps its size and modification time.
type Move = (state: ReturnType<typeof fakeFolder>, $: Engine) => Promise<void>;

const MOVING_CASES: [string, Move][] = [
  [
    "/task-progress moves to a folder whose listing fails",
    async (state, $) => {
      state.refusesList = true;
      await runCommand($);
      state.refusesList = false;
    },
  ],
  [
    "a move of the session root to the working copy's root",
    async (state) => {
      state.root = CWD;
    },
  ],
];

for (const [name, move] of MOVING_CASES) {
  test(`after ${name}, a timed scan shows the new folder's text, not the earlier folder's`, async ($, on) => {
    const clock = mock.clock(on);
    const files: Files = new Map([["01-alpha.md", task("running", [], "Alpha")]]);
    const state = fakeFolder(on, files);
    state.copy = null;
    state.root = SUBDIRECTORY;
    state.folder = `${SUBDIRECTORY}/${TASK_FOLDER}`;
    state.keepsMtime = true;
    await start($, on);
    const ui = await $.ui.mount(PANE);

    state.copy = { root: CWD, mainRoot: CWD };
    state.folder = FOLDER;
    files.set("01-alpha.md", task("running", [], "Bravo"));
    await move(state, $);
    await clock.advance(2_000);
    expect(await rowsByGroup(ui)).toEqual({
      "Other tasks 0/1": [expect.stringMatching(/running.*Bravo$/)],
    });
    await ui.unmount();
  });
}

test("once the folder is removed, the pane says it holds no tasks", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.files = undefined;
  await clock.advance(10_000);
  expect(await texts(ui)).toEqual(["No agent tasks in action-items/agent-tasks/"]);
  await ui.unmount();
});

test("the pane shows a changed, new, or removed task file or source map within 10 seconds", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await headers(ui)).toEqual(["Other tasks 0/2"]);

  files.set("01-alpha.md", task("done", [], "Alpha"));
  files.set("03-gamma.md", task("running", [], "Gamma"));
  files.delete("02-beta.md");
  await clock.advance(10_000);
  expect(await rowsByGroup(ui)).toEqual({
    "Other tasks 1/2": [
      expect.stringMatching(/done.*Alpha$/),
      expect.stringMatching(/running.*Gamma$/),
    ],
  });

  files.set("source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]]));
  await clock.advance(10_000);
  expect(await headers(ui)).toEqual(["Spec A 1/1", "Other tasks 0/1"]);

  files.set("source-map-a.md", sourceMap("Spec A renamed", [["01-alpha.md", "03-gamma.md"]]));
  await clock.advance(10_000);
  expect(await headers(ui)).toEqual(["Spec A renamed 1/2"]);

  files.delete("source-map-a.md");
  await clock.advance(10_000);
  expect(await headers(ui)).toEqual(["Other tasks 1/2"]);
  await ui.unmount();
});

test("a scan reads only the task files and source maps whose size or modification time changed", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
    ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md", "02-beta.md"]])],
  ]);
  const state = fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  state.reads.length = 0;

  files.set("02-beta.md", task("pending", [], "Beta"));
  await clock.advance(2_000);
  expect({ changed: state.reads, rows: await rowsByGroup(ui) }).toEqual({
    changed: [`${FOLDER}/02-beta.md`],
    rows: {
      "Spec A 0/2": [
        expect.stringMatching(/running.*Alpha$/),
        expect.stringMatching(/ready.*Beta$/),
      ],
    },
  });
  await ui.unmount();
});

test("a scan reads a file whose size changed under the same modification time", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Alpha")]]);
  const state = fakeFolder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-alpha.md", task("failed", [], "Alpha", 'failure:\n  - "gap"\n'));
  await clock.advance(2_000);
  expect((await rowsByGroup(ui))["Other tasks 0/1"]).toEqual([
    expect.stringMatching(/failed.*Alpha$/),
    expect.stringContaining("gap"),
  ]);
  await ui.unmount();
});

test("a change that keeps both size and modification time shows within 10 seconds", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  const state = fakeFolder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("02-beta.md", task("pending", [], "Beta"));
  await clock.advance(10_000);
  expect((await rowsByGroup(ui))["Other tasks 0/2"]).toEqual([
    expect.stringMatching(/running.*Alpha$/),
    expect.stringMatching(/ready.*Beta$/),
  ]);
  await ui.unmount();
});

test("/task-progress shows a change that keeps both size and modification time at once", async ($, on) => {
  mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  const state = fakeFolder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("02-beta.md", task("pending", [], "Beta"));
  await runCommand($);
  expect((await rowsByGroup(ui))["Other tasks 0/2"]).toEqual([
    expect.stringMatching(/running.*Alpha$/),
    expect.stringMatching(/ready.*Beta$/),
  ]);
  await ui.unmount();
});

test("the pane never writes a file", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]])],
  ]);
  fakeFolder(on, files);
  const writes: string[] = [];
  on("fs.write", (_, e) => {
    writes.push(e.path);
    return { value: undefined };
  });
  await start($, on);
  const ui = await $.ui.mount(PANE);
  await ui.press({ key: "group:source-map-a.md" });
  files.set("01-alpha.md", task("done", [], "Alpha"));
  await clock.advance(10_000);
  expect(writes).toEqual([]);
  await ui.unmount();
});

test("at session start the pane replaces progress stored by an earlier load", async ($, on) => {
  mock.clock(on);
  fakeFolder(on, new Map());
  const stale = {
    groups: [
      {
        key: "other-tasks",
        title: "Other tasks",
        rows: [],
        done: 0,
        hasActivity: false,
        isUnreadable: false,
      },
    ],
  };
  let isStored = true;
  on("state.set", PROGRESS, (_, e, next) => {
    isStored = false;
    return next(e);
  });
  on("state.get", PROGRESS, (_, e, next) =>
    isStored ? { value: { value: { shape: "progress-2", value: stale }, version: 1 } } : next(e),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await texts(ui)).toEqual(["No agent tasks in action-items/agent-tasks/"]);
  await ui.unmount();
});

test("a task file shows a first heading that lies past the first 4 MiB", async ($, on) => {
  mock.clock(on);
  const large = raw("[]", "running", "Large").replace(
    "# Large",
    `${"x".repeat(MAX_READ)}\n\n# Large`,
  );
  fakeFolder(on, new Map([["01-large.md", large]]));
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await rowsByGroup(ui)).toEqual({
    "Other tasks 0/1": [expect.stringMatching(/running.*Large$/)],
  });
  await ui.unmount();
});

test("a source map names tasks in rows that lie past the first 4 MiB", async ($, on) => {
  mock.clock(on);
  const map = sourceMap("Spec A", [["01-alpha.md"], ["02-beta.md"]]).replace(
    "| `01-alpha.md` |  |",
    `| \`01-alpha.md\` | ${"x".repeat(MAX_READ)} |`,
  );
  fakeFolder(
    on,
    new Map([
      ["01-alpha.md", task("done", [], "Alpha")],
      ["02-beta.md", task("done", [], "Beta")],
      ["source-map-a.md", map],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await headers(ui)).toEqual(["Spec A 2/2"]);
  await ui.unmount();
});

test("a character that straddles the 4 MiB edge reads intact", async ($, on) => {
  mock.clock(on);
  const head = raw("[]", "running");
  const straddlingFiller = "x".repeat(MAX_READ - 1 - utf8.encode(`${head}\n# Gr`).length);
  fakeFolder(on, new Map([["01-wide.md", `${head}${straddlingFiller}\n# Größe\n`]]));
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await rowsByGroup(ui)).toEqual({
    "Other tasks 0/1": [expect.stringMatching(/running.*Größe$/)],
  });
  await ui.unmount();
});
