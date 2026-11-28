import { expect, mock, test } from "claude-code/testing";
import type { Engine } from "claude-code/testing";
import type { On } from "claude-code";

import { FILE_CASES, FRONTMATTER_CASES } from "./frontmatter-cases";

const CWD = "/work";
const FOLDER = `${CWD}/action-items/agent-tasks`;

const PANE = {
  plugin: "task-executor",
  component: "Pane",
  requestId: "task-progress",
  props: {
    title: "Task progress",
    isFocused: false,
    bodyColumns: 60,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
  surface: "terminal",
} as const;

const PROGRESS = { plugin: "task-executor", key: "progress" } as const;

type Files = Map<string, string>;

const MAX_READ = 4 * 1024 * 1024;
const utf8 = new TextEncoder();

// Answers `$.fs` beneath the plugin from a folder in memory, which a test
// changes between reads. A missing file or folder rejects, as the host does,
// and so does a read of a file the test names in `unreadable`. As on the host,
// a range is of UTF-8 bytes, a text range that cuts a character gives U+FFFD
// at that edge, and a read without `length` rejects past 4 MiB. A file's `mtimeMs` advances when its text changes, as
// a write on disk moves it, unless `keepsMtime`, and `reads` lists each path read.
function folder(on: On, files: Files | undefined) {
  const state = {
    files,
    // The session's directory, which a shell `cd` moves; the project root stays CWD.
    cwd: CWD,
    // When true, a listing of the existing folder rejects, as a refused call does.
    refusesList: false,
    // When true, `$.fs.exists` rejects, as a refused call does.
    refusesExists: false,
    unreadable: new Set<string>(),
    reads: [] as string[],
    // When true, a changed text keeps its file's `mtimeMs`, as a write within
    // the file system's time resolution can.
    keepsMtime: false,
    // Holds the next read of `name` until `release`; `reached` settles once
    // that read waits.
    pause(name: string) {
      const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
      const { promise: released, resolve: release } = Promise.withResolvers<void>();
      paused.set(name, { reach, released });
      return { reached, release };
    },
  };
  const paused = new Map<string, { reach: () => void; released: Promise<void> }>();
  const stamps = new Map<string, { text: string; mtimeMs: number }>();
  let clock = 0;
  const mtimeOf = (name: string, text: string) => {
    const stamp = stamps.get(name);
    if (stamp !== undefined && (stamp.text === text || state.keepsMtime)) return stamp.mtimeMs;
    stamps.set(name, { text, mtimeMs: ++clock });
    return clock;
  };
  on("session.cwd", () => ({ value: state.cwd }));
  on("session.root", () => ({ value: CWD }));
  on("fs.list", (_, e) => {
    if (e.path !== FOLDER || state.files === undefined) {
      throw new Error(`ENOENT: ${e.path}`);
    }
    if (state.refusesList) throw new Error(`EACCES: ${e.path}`);
    return {
      value: [...state.files.keys()].map((name) => ({
        name,
        kind: "file" as const,
        size: utf8.encode(state.files!.get(name)!).length,
        mtimeMs: mtimeOf(name, state.files!.get(name)!),
        isLink: false,
      })),
    };
  });
  on("fs.exists", (_, e) => {
    if (state.refusesExists) throw new Error(`EACCES: ${e.path}`);
    return { value: e.path === FOLDER && state.files !== undefined };
  });
  on("fs.read", async (_, e) => {
    state.reads.push(e.path);
    const name = e.path.slice(FOLDER.length + 1);
    const pause = paused.get(name);
    if (pause !== undefined) {
      paused.delete(name);
      pause.reach();
      await pause.released;
    }
    const text = e.path.startsWith(`${FOLDER}/`) ? state.files?.get(name) : undefined;
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`);
    if (state.unreadable.has(name)) throw new Error(`EACCES: ${e.path}`);
    const bytes = utf8.encode(text);
    const offset = e.offset ?? 0;
    if (e.length === undefined && bytes.length - offset > MAX_READ) {
      throw new Error(`EFBIG: ${e.path}`);
    }
    const range = bytes.slice(offset, e.length === undefined ? undefined : offset + e.length);
    return {
      value: e.as === "bytes" ? { base64: range.toBase64() } : new TextDecoder().decode(range),
    };
  });
  return state;
}

function task(state: string, depends: string[] = [], title?: string, extra = "") {
  const dependsOn =
    depends.length === 0
      ? "depends_on: []"
      : `depends_on:\n${depends.map((d) => `  - ${d}`).join("\n")}`;
  const heading = title === undefined ? "" : `# ${title}\n`;
  return `---\n${dependsOn}\nstate: ${state}\n${extra}---\n\n${heading}\nBody.\n`;
}

function sourceMap(title: string, rows: string[][]) {
  const body = rows.map(
    (tasks) => `| REQ | implementation | ${tasks.map((t) => `\`${t}\``).join(", ")} |  |`,
  );
  return [
    `# Source map: ${title}`,
    "",
    "| Source item | Disposition | Tasks | Note |",
    "| --- | --- | --- | --- |",
    ...body,
    "",
  ].join("\n");
}

// Controls the plugin's progress writes: `pause` holds the next one until
// `release`, and `landed` settles once it is stored; `refuse` denies the next
// `count`, and `refusals` is how many of them are still to come.
function progressWrites(on: On) {
  let held: { reach: () => void; released: Promise<void>; land: () => void } | undefined;
  let refusals = 0;
  on("state.set", PROGRESS, async (_, e, next) => {
    if (refusals > 0) {
      refusals -= 1;
      return { deny: "simulated transient refusal" };
    }
    const hold = held;
    held = undefined;
    if (hold === undefined) return next(e);
    hold.reach();
    await hold.released;
    const stored = await next(e);
    hold.land();
    return stored;
  });
  return {
    pause() {
      const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
      const { promise: released, resolve: release } = Promise.withResolvers<void>();
      const { promise: landed, resolve: land } = Promise.withResolvers<void>();
      held = { reach, released, land };
      return { reached, landed, release };
    },
    refuse(count: number) {
      refusals = count;
    },
    get refusals() {
      return refusals;
    },
  };
}

function runCommand($: Engine) {
  return $.command.run({
    command: "task-progress",
    args: "",
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns: 160 },
  });
}

async function start($: Engine, on: On) {
  on("command.register", () => ({ value: { command: "task-progress" } }));
  const opened: string[] = [];
  on("ui.open", (_, e) => {
    opened.push(e.id);
    return { value: { isPlaced: true } };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  await $.session.start({ cwd: CWD, surface: "terminal", isInteractive: true });
  return opened;
}

// A group header's title and count, without the fold glyph before them.
const headerOf = (text = "") => text.replace(/^[▾▸] /, "");

async function headers(ui: { findAll: (q: { type: string }) => Promise<{ text?: string }[]> }) {
  return (await ui.findAll({ type: "Button" })).map((b) => headerOf(b.text));
}

async function texts(ui: { findAll: (q: { type: string }) => Promise<{ text?: string }[]> }) {
  return (await ui.findAll({ type: "Text" })).map((t) => t.text ?? "");
}

test("one group per source map shows its spec title and done count", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-alpha.md", task("done", [], "Alpha")],
      ["02-beta.md", task("pending", [], "Beta")],
      ["03-gamma.md", task("done", [], "Gamma")],
      ["source-map-first.md", sourceMap("First spec", [["01-alpha.md", "02-beta.md"]])],
      ["source-map-second.md", sourceMap("Second spec", [["03-gamma.md"]])],
    ]),
  );
  await start($, on);

  const ui = await $.ui.mount(PANE);
  expect(await headers(ui)).toEqual(["First spec 1/2", "Second spec 1/1"]);
  await ui.unmount();
});

test("a group with a running or failed task is open, and a group with only pending and done tasks is closed", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-alpha.md", task("running", [], "Alpha")],
      ["02-beta.md", task("failed", [], "Beta", 'failure:\n  - "gap"\n')],
      ["03-gamma.md", task("pending", [], "Gamma")],
      ["04-delta.md", task("done", [], "Delta")],
      ["source-map-a.md", sourceMap("Runs", [["01-alpha.md"]])],
      ["source-map-b.md", sourceMap("Fails", [["02-beta.md"]])],
      ["source-map-c.md", sourceMap("Quiet", [["03-gamma.md", "04-delta.md"]])],
    ]),
  );
  await start($, on);

  const ui = await $.ui.mount(PANE);
  const shown = await texts(ui);
  expect(shown.some((t) => t.includes("Alpha"))).toBe(true);
  expect(shown.some((t) => t.includes("Beta"))).toBe(true);
  expect(shown.some((t) => t.includes("Gamma") || t.includes("Delta"))).toBe(false);
  await ui.unmount();
});

test("a toggled group keeps its choice when a state changes, and an untoggled group follows the open rule", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("pending", [], "Alpha")],
    ["02-beta.md", task("pending", [], "Beta")],
    ["03-gamma.md", task("running", [], "Gamma")],
    ["source-map-a.md", sourceMap("First", [["01-alpha.md"]])],
    ["source-map-b.md", sourceMap("Second", [["02-beta.md"]])],
    ["source-map-c.md", sourceMap("Third", [["03-gamma.md"]])],
  ]);
  folder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const shows = async (title: string) => (await texts(ui)).some((t) => t.includes(title));

  // Open a closed group, and close an open one.
  await ui.press({ key: "group:source-map-a.md" });
  await ui.press({ key: "group:source-map-c.md" });
  expect([await shows("Alpha"), await shows("Gamma")]).toEqual([true, false]);

  // Alpha starts to run, Gamma ends, and Beta starts to run.
  files.set("01-alpha.md", task("running", [], "Alpha"));
  files.set("03-gamma.md", task("failed", [], "Gamma", 'failure:\n  - "gap"\n'));
  files.set("02-beta.md", task("running", [], "Beta"));
  await clock.advance(10_000);
  expect([await shows("Alpha"), await shows("Gamma"), await shows("Beta")]).toEqual([
    true,
    false,
    true,
  ]);

  // Pressing again flips the kept choice.
  await ui.press({ key: "group:source-map-a.md" });
  expect(await shows("Alpha")).toBe(false);
  await ui.unmount();
});

const GLYPHS: Record<string, string> = {
  "✓": "done",
  "●": "running",
  "✗": "failed",
  "○": "ready",
  "·": "waiting",
  "!": "invalid",
};

const MARKER = /\b(done|running|failed|ready|waiting|invalid)\b/;

// The marker a row shows, which comes before its title.
const markerIn = (row = "") => MARKER.exec(row)?.[1];

const markerOf = (rows: string[], title: string) =>
  markerIn(rows.find((row) => row.endsWith(title)));

type Node = { props?: Record<string, unknown>; children?: unknown[] };

// The drawn pane's group cards, in order.
async function cards(ui: { drawn: () => Promise<unknown> }) {
  return (((await ui.drawn()) as Node).children ?? []) as Node[];
}

const isTape = (node: Node) => String(node.props?.key).startsWith("tape:");

// A drawn node's text.
const words = (node: unknown): string =>
  typeof node === "string" ? node : ((node as Node).children ?? []).map(words).join("");

// A group card holds its header Button, its keyed tape, and then one element
// per line; this gives the header followed by the lines.
const linesOf = (card: Node) => ((card.children ?? []) as Node[]).filter((child) => !isTape(child));

async function rowsByGroup(ui: { drawn: () => Promise<unknown> }) {
  // A row draws its marker as a glyph; read it back as the marker's name.
  const named = (row: string) => {
    const glyph = [...row][0] ?? "";
    return glyph in GLYPHS ? `${GLYPHS[glyph]} ${row.slice(glyph.length)}` : row;
  };
  const groups: Record<string, string[]> = {};
  for (const box of await cards(ui)) {
    const [header, ...rows] = linesOf(box);
    groups[headerOf(words(header))] = rows.map((row) => named(words(row)));
  }
  return groups;
}

test("a group holds each existing task its source map names, once, in file name order", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-shared.md", task("done", [], "Shared")],
      ["02-first.md", task("running", [], "First only")],
      ["03-second.md", task("running", [], "Second only")],
      ["04-loose.md", task("running", [], "Loose")],
      [
        "source-map-a.md",
        sourceMap("Spec A", [
          ["02-first.md", "01-shared.md"],
          ["01-shared.md", "09-missing.md"],
        ]),
      ],
      ["source-map-b.md", sourceMap("Spec B", [["03-second.md"], ["01-shared.md"]])],
      ["notes.md", "# Notes\n"],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const groups = await rowsByGroup(ui);

  expect(Object.keys(groups)).toEqual(["Spec A 1/2", "Spec B 1/2", "Other tasks 0/1"]);
  expect(groups).toEqual({
    "Spec A 1/2": [expect.stringMatching(/ Shared$/), expect.stringMatching(/ First only$/)],
    "Spec B 1/2": [expect.stringMatching(/ Shared$/), expect.stringMatching(/ Second only$/)],
    "Other tasks 0/1": [expect.stringMatching(/ Loose$/)],
  });
  await ui.unmount();
});

test("only the Tasks column of a source map names its tasks", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-alpha.md", task("running", [], "Alpha")],
      ["02-beta.md", task("running", [], "Beta")],
      [
        "source-map-a.md",
        [
          "# Source map: Spec A",
          "",
          "Intro naming `02-beta.md` outside the table.",
          "",
          "| Source item | Disposition | Tasks | Note |",
          "| --- | --- | --- | --- |",
          "| `02-beta.md` | implementation | `01-alpha.md` | Unlike `02-beta.md`. |",
          "| REQ-02 | deferred |  |  |",
          "",
        ].join("\n"),
      ],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await headers(ui)).toEqual(["Spec A 0/1", "Other tasks 0/1"]);
  await ui.unmount();
});

test("a row shows the first # heading, and the file name for a file without one", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-headed.md", task("running", [], "First heading", "") + "\n# Second heading\n"],
      [
        "02-plain.md",
        `---\ndepends_on: []\nstate: running\n---\n\n## Only a subheading\n\n#Not a heading\n`,
      ],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = (await rowsByGroup(ui))["Other tasks 0/2"] ?? [];
  expect(rows).toEqual([
    expect.stringMatching(/ First heading$/),
    expect.stringMatching(/ 02-plain\.md$/),
  ]);
  await ui.unmount();
});

test("a pending task is ready when every predecessor exists and is done, and waiting otherwise", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-done.md", task("done", [], "Done one")],
      ["02-done.md", task("done", [], "Done two")],
      ["03-pending.md", task("pending", [], "Pending one")],
      ["04-failed.md", task("failed", [], "Failed one", 'failure:\n  - "gap"\n')],
      ["05-invalid.md", task("blocked", [], "Invalid one")],
      ["10-no-predecessor.md", task("pending", [], "No predecessor")],
      ["11-after-done.md", task("pending", ["01-done.md", "02-done.md"], "After done")],
      ["12-after-pending.md", task("pending", ["01-done.md", "03-pending.md"], "After pending")],
      ["13-after-failed.md", task("pending", ["04-failed.md"], "After failed")],
      ["14-after-missing.md", task("pending", ["99-missing.md"], "After missing")],
      ["15-after-invalid.md", task("pending", ["05-invalid.md"], "After invalid")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = Object.values(await rowsByGroup(ui))[0] ?? [];
  expect({
    none: markerOf(rows, "No predecessor"),
    done: markerOf(rows, "After done"),
    pending: markerOf(rows, "After pending"),
    failed: markerOf(rows, "After failed"),
    missing: markerOf(rows, "After missing"),
    invalid: markerOf(rows, "After invalid"),
  }).toEqual({
    none: "ready",
    done: "ready",
    pending: "waiting",
    failed: "waiting",
    missing: "waiting",
    invalid: "waiting",
  });
  await ui.unmount();
});

// Frontmatter with the given `depends_on` value and `state` line, and a heading
// when `title` is given.
const raw = (depends: string, state: string, title?: string) =>
  `---\ndepends_on: ${depends}\nstate: ${state}\n---\n\n${title === undefined ? "" : `# ${title}\n`}`;

test("a # line inside fenced code is no heading", async ($, on) => {
  mock.clock(on);
  const fenced = "```sh\n# prepare directory\nmkdir out\n```\n";
  // Only a fence of the same marker, at least as long and without an info
  // string, closes one.
  const nested =
    "````md\n```\n# shorter\n````\n```sh\n```js\n# info\n```\n~~~\n```\n# tilde\n~~~\n";
  folder(
    on,
    new Map([
      ["01-no-title.md", `${raw("[]", "running")}${fenced}`],
      ["02-later-title.md", `${raw("[]", "running")}${fenced}${nested}\n# Real title\n`],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect((await rowsByGroup(ui))["Other tasks 0/2"]).toEqual([
    expect.stringMatching(/ 01-no-title\.md$/),
    expect.stringMatching(/ Real title$/),
  ]);
  await ui.unmount();
});

test("an inline depends_on list names predecessors, quoted or plain", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-done.md", task("done", [], "Done one")],
      ["02-pending.md", task("pending", [], "Pending one")],
      ["04-done.md", task("done", [], "Done two")],
      // A running task opens the group.
      ["03-running.md", task("running", [], "Running one")],
      ["10-after-done.md", raw(`[01-done.md, "04-done.md"]`, "pending", "After done")],
      ["11-after-pending.md", raw(`[01-done.md, '02-pending.md']`, "pending", "After pending")],
      ["12-after-plain.md", raw(`[02-pending.md]`, "pending", "After plain")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = Object.values(await rowsByGroup(ui))[0] ?? [];
  expect([
    markerOf(rows, "After done"),
    markerOf(rows, "After pending"),
    markerOf(rows, "After plain"),
  ]).toEqual(["ready", "waiting", "waiting"]);
  await ui.unmount();
});

test("each shared frontmatter case shows the validator's reading, and a task after it is ready only after done", async ($, on) => {
  mock.clock(on);
  const files: Files = new Map();
  FRONTMATTER_CASES.forEach(({ name, frontmatter }, index) => {
    const body = `\n# Case ${name}\n`;
    files.set(
      `${10 + index}-case.md`,
      frontmatter.length === 0 ? body : `${frontmatter.join("\n")}\n${body}`,
    );
    files.set(
      `${100 + index}-after.md`,
      task("pending", [`${10 + index}-case.md`], `After ${name}`),
    );
  });
  folder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = Object.values(await rowsByGroup(ui))[0] ?? [];
  const shown = Object.fromEntries(
    FRONTMATTER_CASES.map(({ name }) => [
      name,
      [markerOf(rows, `Case ${name}`), markerOf(rows, `After ${name}`)],
    ]),
  );
  const expected = Object.fromEntries(
    FRONTMATTER_CASES.map(({ name, marker }) => [
      name,
      [marker, marker === "done" ? "ready" : "waiting"],
    ]),
  );
  expect(shown).toEqual(expected);
  await ui.unmount();
});

test("each shared file case shows the validator's reading and its heading, whatever its line endings", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ...FILE_CASES.map(({ text }, index) => [`${10 + index}-case.md`, text] as const),
      // A running task opens the group.
      ["99-running.md", task("running", [], "Running")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = Object.values(await rowsByGroup(ui))[0] ?? [];
  expect(rows.slice(0, FILE_CASES.length)).toEqual(
    FILE_CASES.map(({ marker, title }) =>
      expect.stringMatching(new RegExp(`${marker}.* ${title}$`)),
    ),
  );
  await ui.unmount();
});

test("a source map with CR line endings names its tasks", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-alpha.md", task("done", [], "Alpha")],
      ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]]).replaceAll("\n", "\r")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await headers(ui)).toEqual(["Spec A 1/1"]);
  await ui.unmount();
});

test("a failed task shows each failure item below its row", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      [
        "01-failed.md",
        task(
          "failed",
          [],
          "Failed task",
          'failure:\n  - "Acceptance 2: no test covers an empty tag list"\n  - "Says \\"no\\" at C:\\\\tmp"\n',
        ),
      ],
      ["02-after.md", task("pending", [], "After")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = (await rowsByGroup(ui))["Other tasks 0/2"] ?? [];
  expect(rows.map((row) => row.trim())).toEqual([
    expect.stringMatching(/failed.*Failed task$/),
    expect.stringContaining("Acceptance 2: no test covers an empty tag list"),
    expect.stringContaining('Says "no" at C:\\tmp'),
    expect.stringMatching(/ready.*After$/),
  ]);
  await ui.unmount();
});

test("a source map whose read fails keeps a group under its file name until a read succeeds", async ($, on) => {
  const clock = mock.clock(on);
  const state = folder(
    on,
    new Map([
      ["01-alpha.md", task("running", [], "Alpha")],
      ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]])],
    ]),
  );
  state.unreadable.add("source-map-a.md");
  await start($, on);
  const ui = await $.ui.mount(PANE);
  // Its tasks are unknown, so a task no other source map names stays in Other tasks.
  const unread = await headers(ui);

  state.unreadable.delete("source-map-a.md");
  await clock.advance(10_000);
  expect({ unread, read: await rowsByGroup(ui) }).toEqual({
    unread: ["source-map-a.md unreadable", "Other tasks 0/1"],
    read: { "Spec A 0/1": [expect.stringMatching(/running.*Alpha$/)] },
  });
  await ui.unmount();
});

// Each change the pane must outlast: a shell `cd`, which moves the session's
// directory but not its root, and a listing that tells nothing of the files.
const KEEPING_CASES: [string, (state: ReturnType<typeof folder>) => void][] = [
  ["a shell cd into a subdirectory", (state) => (state.cwd = `${CWD}/plugins/task-executor`)],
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
    const state = folder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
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

test("once the folder is removed, the pane says it holds no tasks", async ($, on) => {
  const clock = mock.clock(on);
  const state = folder(on, new Map([["01-alpha.md", task("running", [], "Alpha")]]));
  await start($, on);
  const ui = await $.ui.mount(PANE);

  state.files = undefined;
  await clock.advance(10_000);
  expect(await texts(ui)).toEqual(["No agent tasks in action-items/agent-tasks/"]);
  await ui.unmount();
});

test("a listed task file whose read fails shows an invalid row with its file name", async ($, on) => {
  mock.clock(on);
  const state = folder(
    on,
    new Map([
      ["01-locked.md", task("done", [], "Locked")],
      ["02-running.md", task("running", [], "Running")],
    ]),
  );
  state.unreadable.add("01-locked.md");
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await rowsByGroup(ui)).toEqual({
    "Other tasks 0/2": [
      expect.stringMatching(/invalid.*01-locked\.md$/),
      expect.stringMatching(/running.*Running$/),
    ],
  });
  await ui.unmount();
});

test("the pane shows a changed, new, or removed task file or source map within 10 seconds", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  folder(on, files);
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
  const state = folder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  state.reads.length = 0;

  // `pending` is as long as `running`, so only the modification time changes.
  // The next scan reuses the other readings, which are fresh.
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
  const state = folder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  files.set("01-alpha.md", task("failed", [], "Alpha", 'failure:\n  - "gap"\n'));
  // One scan, before the reuse budget would force a reread anyway.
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
    // A running task keeps the group open.
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  const state = folder(on, files);
  state.keepsMtime = true;
  await start($, on);
  const ui = await $.ui.mount(PANE);

  // `pending` is as long as `running`.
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
    // A running task keeps the group open.
    ["01-alpha.md", task("running", [], "Alpha")],
    ["02-beta.md", task("running", [], "Beta")],
  ]);
  const state = folder(on, files);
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

test("after one refused progress write in a timed scan, a later scan shows the change", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([["01-alpha.md", task("running", [], "Before")]]);
  folder(on, files);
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
  folder(on, files);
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

async function dependentRow(ui: { drawn: () => Promise<unknown> }) {
  return (Object.values(await rowsByGroup(ui))[0] ?? []).find((row) => row.endsWith("Dependent"));
}

test("a timed scan that started before /task-progress never shows its older reading", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  const state = folder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  // The timed scan reuses the done first task and waits in its read of the changed third.
  files.set("03-running.md", task("running", [], "Running again"));
  const held = state.pause("03-running.md");
  const timed = clock.advance(2_000);
  await held.reached;
  files.set("01-first.md", task("pending", [], "First"));
  await runCommand($);
  held.release();
  await timed;
  const after = await dependentRow(ui);

  // The files return to what the older scan read, which a later scan still shows.
  files.set("01-first.md", task("done", [], "First"));
  await clock.advance(2_000);
  const back = await dependentRow(ui);
  expect({ after, back }).toEqual({
    after: expect.stringMatching(/waiting/),
    back: expect.stringMatching(/ready/),
  });
  await ui.unmount();
});

test("a timed scan whose write lands after /task-progress never leaves its older progress", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  folder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  // The timed scan reads the first task as pending, and its write waits.
  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const timed = clock.advance(2_000);
  await held.reached;
  files.set("01-first.md", task("done", [], "First"));
  await runCommand($);
  held.release();
  await timed;
  expect(await dependentRow(ui)).toMatch(/ready/);
  await ui.unmount();
});

test("a scan of unchanged files while an older write waits shows the files once that write lands", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  folder(on, files);
  const writes = progressWrites(on);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  // /task-progress reads the first task as pending, and its write waits.
  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const ran = runCommand($);
  await held.reached;
  // A timed scan finds the files as the last stored scan read them.
  files.set("01-first.md", task("done", [], "First"));
  await clock.advance(2_000);
  held.release();
  await ran;
  await clock.advance(10_000);
  expect(await dependentRow(ui)).toMatch(/ready/);
  await ui.unmount();
});

test("after a refused newer write, an older write that lands late is replaced", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  folder(on, files);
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
  expect(await dependentRow(ui)).toMatch(/ready/);
  await ui.unmount();
});

test("a newer scan whose read of the stored progress arrives after an older write lands still shows the files", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  folder(on, files);
  const writes = progressWrites(on);
  // Once armed, the next read of the stored progress is answered at once, and
  // its answer arrives after `whileAnswered` settles.
  let whileAnswered: (() => Promise<void>) | undefined;
  on("state.get", PROGRESS, async (_, e, next) => {
    const hold = whileAnswered;
    whileAnswered = undefined;
    const answer = await next(e);
    if (hold !== undefined) await hold();
    return answer;
  });
  await start($, on);

  // The older /task-progress reads the first task as pending, and its write waits.
  files.set("01-first.md", task("pending", [], "First"));
  const held = writes.pause();
  const older = runCommand($);
  await held.reached;
  // The newer one reads the stored progress before the older write lands, and
  // gets the answer after.
  files.set("01-first.md", task("done", [], "First"));
  whileAnswered = async () => {
    held.release();
    await held.landed;
  };
  await Promise.all([older, runCommand($)]);
  await clock.advance(10_000);
  const ui = await $.ui.mount(PANE);
  expect(await dependentRow(ui)).toMatch(/ready/);
  await ui.unmount();
});

test("scans of unchanged files after a write leave the stored progress unread", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = DEPENDENT_FILES();
  folder(on, files);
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

test("the pane never writes a file", async ($, on) => {
  const clock = mock.clock(on);
  const files: Files = new Map([
    ["01-alpha.md", task("running", [], "Alpha")],
    ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]])],
  ]);
  folder(on, files);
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
  folder(on, new Map());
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
  // Answers the stored value until the plugin's first write, as a reload finds it.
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

test("with no task files the pane says the folder holds none", async ($, on) => {
  mock.clock(on);
  folder(on, undefined);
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
  folder(on, new Map([["01-large.md", large]]));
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
  folder(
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
  // `ö` takes two bytes, the first of them the last byte of the first 4 MiB.
  const filler = "x".repeat(MAX_READ - 1 - utf8.encode(`${head}\n# Gr`).length);
  folder(on, new Map([["01-wide.md", `${head}${filler}\n# Größe\n`]]));
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await rowsByGroup(ui)).toEqual({
    "Other tasks 0/1": [expect.stringMatching(/running.*Größe$/)],
  });
  await ui.unmount();
});

test("at session start the pane opens when the folder's only task file is unreadable", async ($, on) => {
  mock.clock(on);
  const state = folder(on, new Map([["01-alpha.md", task("pending", [], "Alpha")]]));
  state.unreadable.add("01-alpha.md");
  expect(await start($, on)).toEqual(["task-progress"]);
});

const CLOSED_CASES: [string, Files | undefined][] = [
  ["an empty folder", new Map()],
  ["a missing folder", undefined],
  [
    "a folder without task files",
    new Map([
      ["source-map-a.md", sourceMap("Spec A", [])],
      ["notes.md", "# Notes\n"],
    ]),
  ],
];

for (const [name, files] of CLOSED_CASES) {
  test(`at session start the pane stays closed with ${name}, and /task-progress opens it`, async ($, on) => {
    mock.clock(on);
    folder(on, files);
    const opened = await start($, on);
    expect(opened).toEqual([]);

    const ran = await runCommand($);
    expect(opened).toEqual(["task-progress"]);
    expect(ran).toMatchObject({ text: expect.any(String) });
  });
}

// Each group's tape: its drawn width, and one segment per task in row order,
// as its stroke, color, and whether it is dimmed.
async function tapes(ui: { drawn: () => Promise<unknown> }) {
  return (await cards(ui)).map((box) => {
    const tape = ((box.children ?? []) as Node[]).find(isTape);
    const segments = ((tape?.children ?? []) as Node[]).map(words);
    const gap = Number(tape?.props?.columnGap ?? 0);
    return {
      width: segments.join("").length + gap * Math.max(segments.length - 1, 0),
      segments: ((tape?.children ?? []) as Node[]).map((segment, at) => [
        /^━+$/.test(segments[at]!) ? "heavy" : /^─+$/.test(segments[at]!) ? "light" : "mixed",
        segment.props?.color,
        segment.props?.dimColor === true,
      ]),
    };
  });
}

test("each group's tape fills the pane with one segment per task, open or closed", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-alpha.md", task("done", [], "Alpha")],
      ["02-beta.md", task("running", [], "Beta")],
      ["03-gamma.md", task("pending", ["02-beta.md"], "Gamma")],
      ["04-delta.md", task("pending", [], "Delta")],
      ["source-map-a.md", sourceMap("Open", [["01-alpha.md", "02-beta.md", "03-gamma.md"]])],
      ["source-map-b.md", sourceMap("Closed", [["04-delta.md"]])],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const [open, closed] = await tapes(ui);
  expect({
    open: open?.segments,
    closed: closed?.segments,
    endsTogether: open?.width === closed?.width,
  }).toEqual({
    open: [
      ["heavy", "success", false],
      ["heavy", "warning", false],
      ["light", "inactive", true],
    ],
    closed: [["light", "suggestion", true]],
    endsTogether: true,
  });
  await ui.unmount();
});

test("a tape with too little room for a cell per task holds the first tasks", async ($, on) => {
  mock.clock(on);
  const names = Array.from({ length: 5 }, (_, at) => `0${at + 1}-t.md`);
  const files: Files = new Map(names.map((name) => [name, task("done", [], name)]));
  // The last task, which the tape has no room for, failed.
  files.set("05-t.md", task("failed", [], "05-t.md", 'failure:\n  - "gap"\n'));
  folder(on, files);
  await start($, on);
  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 9 },
  });

  const [tape] = await tapes(ui);
  const [card] = await cards(ui);
  expect({
    isShort: (tape?.segments.length ?? 0) < names.length,
    shown: new Set(tape?.segments.map(([, color]) => color)),
    border: card?.props?.borderColor,
  }).toEqual({ isShort: true, shown: new Set(["success"]), border: "error" });
  await ui.unmount();
});

test("a group's card border shows a failure first, then work under way, then a finished group", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-a.md", task("failed", [], "A", 'failure:\n  - "gap"\n')],
      ["02-b.md", task("running", [], "B")],
      ["03-c.md", task("running", [], "C")],
      ["04-d.md", task("done", [], "D")],
      ["05-e.md", task("done", [], "E")],
      ["06-f.md", task("pending", [], "F")],
      ["source-map-1.md", sourceMap("Fails", [["01-a.md", "02-b.md"]])],
      ["source-map-2.md", sourceMap("Runs", [["03-c.md", "04-d.md"]])],
      ["source-map-3.md", sourceMap("Done", [["05-e.md"]])],
      ["source-map-4.md", sourceMap("Waits", [["06-f.md"]])],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect((await cards(ui)).map((card) => card.props?.borderColor)).toEqual([
    "error",
    "warning",
    "success",
    "inactive",
  ]);
  await ui.unmount();
});

test("a row's title is dimmed when done or waiting and bold while running, and failure items start under it", async ($, on) => {
  mock.clock(on);
  folder(
    on,
    new Map([
      ["01-done.md", task("done", [], "Done")],
      ["02-running.md", task("running", [], "Running")],
      ["03-failed.md", task("failed", [], "Failed", 'failure:\n  - "gap"\n')],
      ["04-ready.md", task("pending", [], "Ready")],
      ["05-waiting.md", task("pending", ["02-running.md"], "Waiting")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const [card] = await cards(ui);
  const [, ...lines] = linesOf(card!);
  // Each line's text and how its last part, the title or the failure item, is
  // emphasized.
  const emphasis = lines.map((line) => {
    const text = (line.children ?? []).at(-1) as Node;
    return [words(line), text.props?.dimColor === true, text.props?.bold === true];
  });
  // A failure item's line starts where its row's title does: past the row's
  // indent and glyph column.
  const indentOf = (line?: Node) => Number(line?.props?.paddingLeft ?? 0);
  const glyphWidthOf = (line?: Node) =>
    Number(((line?.children ?? [])[0] as Node | undefined)?.props?.width ?? 0);
  const failed = lines.findIndex((line) => words(line).endsWith("Failed"));
  expect({
    emphasis,
    itemUnderTitle:
      indentOf(lines[failed + 1]) - indentOf(lines[failed]) - glyphWidthOf(lines[failed]),
  }).toEqual({
    emphasis: [
      ["✓Done", true, false],
      ["●Running", false, true],
      ["✗Failed", false, false],
      ["╰gap", false, false],
      ["○Ready", false, false],
      ["·Waiting", true, false],
    ],
    itemUnderTitle: 0,
  });
  await ui.unmount();
});
