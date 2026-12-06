import { expect, test, vi } from "vitest";

import { TASK_FOLDER } from "../../hooks/progress/task-folder.ts";
import { FILE_CASES, FRONTMATTER_CASES } from "../../tests/frontmatter-cases.ts";
import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress from "../extension.ts";
import { eventually } from "./support/eventually.ts";
import { holdScanClock, startPi, textOf } from "./support/pi-session.ts";
import { RUNNING_ALPHA, project } from "./support/task-folder.ts";

const NO_TASKS = `No agent tasks in ${TASK_FOLDER}/`;

test("/task-progress shows a group's title, done count, task titles with their markers, and failure items", async () => {
  const { cwd } = await project({
    "01-alpha.md": task("running", [], "Alpha"),
    "02-beta.md": task("done", [], "Beta"),
    "03-gamma.md": task("failed", [], "Gamma", 'failure:\n  - "No test covers an empty list"\n'),
    "source-map-a.md": sourceMap("Spec A", [["01-alpha.md", "02-beta.md", "03-gamma.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => {
    const screen = textOf(pi);

    for (const part of [
      "Spec A",
      "1/3",
      "● Alpha",
      "✓ Beta",
      "✗ Gamma",
      "╰ No test covers an empty list",
    ]) {
      expect(screen).toContain(part);
    }
  });
});

test("a group with a running or failed task is open, and every other group is closed", async () => {
  const { cwd } = await project({
    "01-runs.md": task("running", [], "Task that runs"),
    "02-fails.md": task("failed", [], "Task that failed", 'failure:\n  - "gap"\n'),
    "03-ready.md": task("pending", [], "Task that is ready"),
    "04-invalid.md": task("unknown", [], "Task that is invalid"),
    "source-map-1.md": sourceMap("Spec runs", [["01-runs.md"]]),
    "source-map-2.md": sourceMap("Spec fails", [["02-fails.md"]]),
    "source-map-3.md": sourceMap("Spec waits", [["03-ready.md", "04-invalid.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Spec waits ▸"));
  const screen = textOf(pi);
  expect(
    ["Spec runs ▾", "Spec fails ▾", "Task that runs", "Task that failed"].filter(
      (part) => !screen.includes(part),
    ),
  ).toEqual([]);
  expect(
    ["Task that is ready", "Task that is invalid"].filter((part) => screen.includes(part)),
  ).toEqual([]);
});

const GLYPHS = new Map([
  ["done", "✓"],
  ["running", "●"],
  ["failed", "✗"],
  ["invalid", "!"],
]);

test("each shared frontmatter and file case shows its marker, and its title where it names one", async () => {
  const cases = [
    ...FRONTMATTER_CASES.map(({ name, frontmatter, marker }) => ({
      text: `${frontmatter.join("\n")}\n\n# Case ${name}\n`,
      row: `${GLYPHS.get(marker)} Case ${name}`,
    })),
    ...FILE_CASES.map(({ text, marker, title }) => ({
      text,
      row: `${GLYPHS.get(marker)} ${title}`,
    })),
  ];

  const { cwd } = await project({
    "01-running.md": task("running", [], "Keeps the group open"),
    ...Object.fromEntries(cases.map(({ text }, at) => [`${10 + at}-case.md`, text])),
  });

  const pi = startPi(taskProgress, { cwd, rows: 120 });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Keeps the group open"));
  const rows = pi.screen().flatMap((line) => /│ {3}(\S .*?) *│$/.exec(line)?.[1] ?? []);
  expect(rows.slice(1)).toEqual(cases.map(({ row }) => row));
});

test.for([
  ["missing", undefined],
  ["empty", {}],
] as const)(
  "with a %s task folder the panel says that it holds no agent tasks",
  async ([, files]) => {
    const { cwd } = await project(files);
    const pi = startPi(taskProgress, { cwd });

    await pi.command();
    await eventually(() => expect(textOf(pi)).toContain(NO_TASKS));
  },
);

test("the open panel shows a changed task within 10 seconds", async () => {
  holdScanClock();

  const { cwd, write } = await project({
    "01-alpha.md": task("pending", [], "Alpha"),
    "02-beta.md": task("running", [], "Beta"),
  });

  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("○ Alpha"));

  await write("01-alpha.md", task("done", [], "Alpha"));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).toContain("✓ Alpha"));
});

test("Escape returns the keyboard to the editor and keeps the panel, a second /task-progress takes it back, and q closes the panel", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
  pi.type("a");
  expect(pi.editor.getText()).toBe("");

  pi.type("\x1b");
  pi.type("b");
  expect({ editor: pi.editor.getText(), isShown: textOf(pi).includes("● Alpha") }).toEqual({
    editor: "b",
    isShown: true,
  });

  await pi.command();
  pi.type("c");
  expect({ editor: pi.editor.getText(), overlays: pi.overlays.length }).toEqual({
    editor: "b",
    overlays: 1,
  });

  pi.type("q");
  pi.type("d");
  expect({ editor: pi.editor.getText(), isShown: textOf(pi).includes("● Alpha") }).toEqual({
    editor: "bd",
    isShown: false,
  });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
});

test("after Escape, closing another overlay leaves the keyboard with the editor", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  pi.type("\x1b");

  const other = pi.tui.showOverlay({ render: () => ["other"], invalidate: () => {} });
  other.hide();
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
});

test.for([
  [40, 0, 40],
  [47, 0, 47],
  [48, 0, 48],
  [100, 52, 48],
])(
  "in a terminal of %i columns the panel starts at column %i and is %i wide",
  async ([columns, col, width]) => {
    const { cwd } = await project(RUNNING_ALPHA);
    const pi = startPi(taskProgress, { cwd, columns });

    await pi.command();
    await eventually(() => expect(textOf(pi)).toContain("● Alpha"));
    expect(pi.overlays[0]?.getBounds()).toMatchObject({ row: 0, col, width });
  },
);

const manyRunningTasks = () =>
  Object.fromEntries(
    Array.from({ length: 60 }, (_, at) => [
      `${10 + at}-task.md`,
      task("running", [], `Task ${at}`),
    ]),
  );

test("in fullscreen mode a long panel ends above the editor, also with several lines of text in it", async () => {
  const { cwd } = await project(manyRunningTasks());
  const pi = startPi(taskProgress, { cwd, columns: 48, rows: 24 });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 0"));
  // The editor is a rule, its text and a rule, and the footer takes the last row.
  expect(pi.overlays[0]?.getBounds()).toMatchObject({ row: 0, height: 24 - 4 });

  pi.editor.setText("one\ntwo\nthree\nfour");
  const screen = pi.screen();
  const rule = "─".repeat(48);
  expect(screen.slice(-7)).toEqual([rule, "one", "two", "three", "four", rule, "footer"]);
  expect(pi.overlays[0]?.getBounds()).toMatchObject({ row: 0, height: 24 - 7 });
});

test("in regular mode a long panel is no taller than the terminal", async () => {
  const { cwd } = await project(manyRunningTasks());
  const pi = startPi(taskProgress, { cwd, tuiMode: "regular", rows: 24 });

  await pi.command();
  await eventually(() => {
    pi.tui.renderNow(true);
    expect(pi.overlays[0]?.getBounds()).toMatchObject({ row: 0, height: 24 });
  });
});

test.for(["rpc", "json", "print"] as const)(
  "in %s mode session start and /task-progress open no overlay and raise no error",
  async (mode) => {
    const { cwd } = await project(RUNNING_ALPHA);
    const pi = startPi(taskProgress, { cwd, mode });

    await pi.emit("session_start");
    await pi.command();
    expect(pi.overlays).toEqual([]);
  },
);

test.for([
  ["Escape", "\u001b"],
  ["q", "q"],
])(
  "%s returns the keyboard to an editor that replaced the first one while the panel was open",
  async ([, key]) => {
    const { cwd } = await project(RUNNING_ALPHA);
    const pi = startPi(taskProgress, { cwd });
    await pi.command();
    pi.type("\u001b");

    const typed: string[] = [];

    const replacement = {
      render: () => ["new editor"],
      invalidate: () => {},
      handleInput: (data: string) => void typed.push(data),
    };

    pi.tui.children.splice(pi.tui.children.indexOf(pi.editor), 1, replacement);
    pi.tui.setFocus(replacement);

    await pi.command();
    pi.type(key);
    pi.type("a");
    expect({ typed, old: pi.editor.getText() }).toEqual({ typed: ["a"], old: "" });
  },
);

test("once another component takes the keyboard from the panel, the panel never takes it back by itself", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd });
  const typed: string[] = [];

  // As Pi does for a replaced editor, a settings list, and the editor after it: each one takes the
  // place of the one before it and the keyboard.
  const mount = async (name: string) => {
    const component = {
      render: () => [name],
      invalidate: () => {},
      handleInput: (data: string) => void typed.push(`${name} ${data}`),
    };

    pi.tui.children.splice(1, 1, component);
    pi.tui.setFocus(component);
    await new Promise(setImmediate);
    pi.type("a");
  };

  await pi.command();
  await mount("new editor");
  await mount("settings");
  await mount("editor again");
  expect(typed).toEqual(["new editor a", "settings a", "editor again a"]);
});

// The title takes 13 columns, the full key hint 31, and the short one 18, each after a space.
test.for([
  [45, "Task progress ↑↓ enter · esc editor · q close"],
  [44, `Task progress${" ".repeat(13)}↑↓ enter · esc · q`],
  [32, "Task progress ↑↓ enter · esc · q"],
  [31, "Task progress"],
] as const)(
  "a panel %i columns wide shows the key hint that fits beside its title",
  async ([columns, header]) => {
    const { cwd } = await project(RUNNING_ALPHA);
    const pi = startPi(taskProgress, { cwd, columns });
    await pi.command();
    await eventually(() => expect(textOf(pi)).toContain("Alpha"));

    expect(pi.screen()[0]).toBe(header);
  },
);
