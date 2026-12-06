import { rm } from "node:fs/promises";
import { join } from "node:path";

import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { expect, test, vi } from "vitest";

import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress from "../extension.ts";
import { eventually } from "./support/eventually.ts";
import { colorCallCount, holdScanClock, startPi, textOf } from "./support/pi-session.ts";
import { project } from "./support/task-folder.ts";

const DOWN = "\u001b[B";

const UP = "\u001b[A";

const ENTER = "\r";

const ESCAPE = "\u001b";

// In a terminal of 100 columns the panel starts at this column.
const PANEL_COL = 52;

// In fullscreen mode with 24 rows the editor and footer take 4 rows, so the panel has 20: its title
// row and 19 rows of the list.
const ROWS = 24;

const LIST_ROWS = 19;

// A column inside a group title of the panel.
const TITLE_COL = PANEL_COL + 4;

type Pi = ReturnType<typeof startPi>;

// The screen row of the first line that shows `text`.
const rowOf = (pi: Pi, text: string) => pi.screen().findIndex((line) => line.includes(text));

// Presses `key` until `isDone` holds, at most 50 times, so that a broken panel fails the test
// instead of hanging it.
function pressUntil(pi: Pi, key: string, isDone: () => boolean): void {
  for (let presses = 0; !isDone() && presses < 50; presses += 1) pi.type(key);
}

function press(pi: Pi, key: string, times: number): void {
  for (let presses = 0; presses < times; presses += 1) pi.type(key);
}

// The title of the group that the panel marks as selected, from a fresh frame. The editor draws its
// cursor as an inverse space.
function selected(pi: Pi): string | undefined {
  pi.screen();

  // oxlint-disable-next-line no-control-regex -- Inverse video starts and ends with escape sequences.
  return [...pi.written().matchAll(/\u001b\[7m(.*?)\u001b\[27m/g)]
    .map((match) => stripTerminalSequences(match[1]!).trim())
    .find((text) => text !== "");
}

// Runs a scan after `change` and holds back the frame it asks for, so that the next input meets the
// layout of the last frame.
async function scanWithoutFrame(pi: Pi, change: () => Promise<void>): Promise<void> {
  const render = vi.spyOn(pi.tui, "requestRender").mockImplementation(() => {});
  await change();
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(render).toHaveBeenCalled());
  render.mockRestore();
}

// A panel with the keyboard that shows three groups of one task each, with the first task running.
async function openThreeGroups(options: { styled?: boolean } = {}) {
  const { cwd, folder } = await project({
    "01-one.md": task("running", [], "One"),
    "02-two.md": task("pending", [], "Two"),
    "03-three.md": task("pending", [], "Three"),
    "source-map-1.md": sourceMap("Spec 1", [["01-one.md"]]),
    "source-map-2.md": sourceMap("Spec 2", [["02-two.md"]]),
    "source-map-3.md": sourceMap("Spec 3", [["03-three.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, ...options });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Spec 3 ▸"));

  return { pi, folder };
}

test("Down selects the second group, and Enter opens it when it is closed and closes it when it is open", async () => {
  const { pi } = await openThreeGroups();
  const first = selected(pi);
  pi.type(DOWN);
  const second = selected(pi);
  pi.type(ENTER);
  const opened = textOf(pi);
  pi.type(ENTER);
  const closed = textOf(pi);

  expect({
    first,
    second,
    opened: ["Spec 1 ▾", "Spec 2 ▾", "○ Two", "Spec 3 ▸"].every((part) => opened.includes(part)),
    closed: ["Spec 1 ▾", "Spec 2 ▸", "Spec 3 ▸"].every((part) => closed.includes(part)),
    hidesTwo: !closed.includes("Two"),
  }).toEqual({
    first: "Spec 1",
    second: "Spec 2",
    opened: true,
    closed: true,
    hidesTwo: true,
  });
});

// The titles whose card row starts with the selection marker instead of the card's left edge.
const markedTitles = (pi: Pi) =>
  pi.screen().flatMap((line) => /▶ (.*?) [▾▸]/.exec(line.slice(PANEL_COL))?.[1] ?? []);

test("in a terminal without styles, Down moves the selection marker to the second group's title", async () => {
  const { pi } = await openThreeGroups({ styled: false });
  const first = markedTitles(pi);
  pi.type(DOWN);

  expect({ first, second: markedTitles(pi) }).toEqual({ first: ["Spec 1"], second: ["Spec 2"] });
});

test("in a terminal without styles, the marker stands beside every row of a wrapped title", async () => {
  const { cwd } = await project({
    "01-one.md": task("pending", [], "One"),
    "source-map-1.md": sourceMap("A spec title that is much longer than one row of the panel", [
      ["01-one.md"],
    ]),
  });

  const pi = startPi(taskProgress, { cwd, styled: false });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("A spec title"));

  expect(
    pi.screen().flatMap((line) => /^▶ (.*?) *│$/.exec(line.slice(PANEL_COL))?.[1] ?? []),
  ).toEqual(["A spec title that is much longer than one", "row of the panel ▸"]);
});

test("the selected title of a group with a running task keeps the warning color of its card edges", async () => {
  const { pi } = await openThreeGroups();
  pi.screen();

  const row = pi
    .written()
    .split("\u001b[2K")
    .find((line) => line.includes("\u001b[7mSpec 1"));

  // The warning color is code 33 in the test theme.
  // oxlint-disable-next-line no-control-regex -- Colors start with escape sequences.
  const edges = [...(row ?? "").matchAll(/\u001b\[(\d+)m│/g)].map((match) => match[1]);

  expect(edges).toEqual(["33", "33"]);
});

test("in a terminal with styles, the selected title shows in inverse video without the marker", async () => {
  const { pi } = await openThreeGroups();

  expect({ inverse: selected(pi), marked: markedTitles(pi) }).toEqual({
    inverse: "Spec 1",
    marked: [],
  });
});

test("Up selects the group above, and neither key leaves the list at its ends", async () => {
  const { pi } = await openThreeGroups();
  const seen: (string | undefined)[] = [];

  for (const key of [UP, DOWN, DOWN, DOWN, UP]) {
    pi.type(key);
    seen.push(selected(pi));
  }

  expect(seen).toEqual(["Spec 1", "Spec 2", "Spec 3", "Spec 3", "Spec 2"]);
});

test("the panel marks a selected group only while it has the keyboard", async () => {
  const { pi } = await openThreeGroups();
  pi.type(ESCAPE);
  expect(selected(pi)).toBeUndefined();
});

const visibleTasks = (pi: Pi) =>
  pi.screen().flatMap((line) => /● (Task \d+)/.exec(line.slice(PANEL_COL))?.[1] ?? []);

const tasksNamed = (count: number, from: number, state: "running" | "pending") => {
  const names = Array.from({ length: count }, (_, at) => `${from + at}-task.md`);

  return {
    names,
    files: Object.fromEntries(
      names.map((name, at) => [name, task(state, [], `Task ${from + at}`)]),
    ),
  };
};

test("the arrow keys show every task of an open group taller than the panel before they select the next group, and Up reaches its first task again", async () => {
  const { names, files } = tasksNamed(40, 10, "running");

  const { cwd } = await project({
    ...files,
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("Spec 1", [names]),
    "source-map-2.md": sourceMap("Spec 2", [["90-last.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));
  expect(pi.overlays[0]?.getBounds()).toMatchObject({ height: LIST_ROWS + 1 });

  const seen = new Set<string>();

  pressUntil(pi, DOWN, () => {
    for (const name of visibleTasks(pi)) seen.add(name);

    return selected(pi) === "Spec 2";
  });

  const missing = Array.from({ length: 40 }, (_, at) => `Task ${10 + at}`).filter(
    (name) => !seen.has(name),
  );

  const down = { missing, selected: selected(pi), showsLast: textOf(pi).includes("Spec 2") };

  pi.type(UP);
  const back = visibleTasks(pi).at(-1);
  pressUntil(pi, UP, () => visibleTasks(pi).includes("Task 10"));

  expect({ down, back, up: { selected: selected(pi), first: visibleTasks(pi)[0] } }).toEqual({
    down: { missing: [], selected: "Spec 2", showsLast: true },
    back: "Task 49",
    up: { selected: "Spec 1", first: "Task 10" },
  });
});

// A card has a top border, a title, a tape, a row for each task, and a bottom border.
test.for([
  ["shorter than", LIST_ROWS - 5, true],
  ["as tall as", LIST_ROWS - 4, true],
  ["taller than", LIST_ROWS - 3, false],
] as const)(
  "with a list %s the panel, Down scrolls only a list that does not fit, and Up scrolls it back",
  async ([, count, fits]) => {
    const { cwd } = await project(tasksNamed(count, 10, "running").files);

    const pi = startPi(taskProgress, { cwd, rows: ROWS });
    await pi.command();
    await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

    const view = () => {
      const panel = pi.screen().map((line) => line.slice(PANEL_COL));

      return {
        top: panel.some((line) => line.startsWith("╭")),
        bottom: panel.some((line) => line.startsWith("╰")),
      };
    };

    const start = view();

    press(pi, DOWN, 3);
    const down = view();

    press(pi, UP, 3);
    const up = view();

    expect({ start, down, up }).toEqual({
      start: { top: true, bottom: fits },
      down: { top: fits, bottom: true },
      up: { top: true, bottom: fits },
    });
  },
);

test("in fullscreen mode a click on a group header toggles that group only, also while the editor has the keyboard, and a click on a task row toggles nothing", async () => {
  const { pi } = await openThreeGroups();
  pi.type(ESCAPE);

  pi.click(TITLE_COL, rowOf(pi, "Spec 2"));
  const afterHeader = textOf(pi);
  pi.click(PANEL_COL + 6, rowOf(pi, "● One"));
  const afterRow = textOf(pi);
  pi.type("a");

  expect({
    header: ["Spec 1 ▾", "Spec 2 ▾", "Spec 3 ▸"].every((part) => afterHeader.includes(part)),
    row: afterRow,
    editor: pi.editor.getText(),
  }).toEqual({ header: true, row: afterHeader, editor: "a" });
});

test("a click toggles the group whose title the last frame showed there, also when a key changed the layout before the next frame", async () => {
  const { pi } = await openThreeGroups();
  const row = rowOf(pi, "Spec 2");
  pi.type(ENTER);
  pi.click(TITLE_COL, row);
  const text = textOf(pi);

  expect(["Spec 1 ▸", "Spec 2 ▾", "Spec 3 ▸"].filter((part) => !text.includes(part))).toEqual([]);
});

test("a click on the second line of a wrapped group title toggles the group", async () => {
  const title = "Spec with a title that is much longer than one row of the panel";

  const { cwd } = await project({
    "01-one.md": task("pending", [], "One"),
    "source-map-1.md": sourceMap(title, [["01-one.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("▸"));
  const row = rowOf(pi, "▸");

  pi.click(TITLE_COL, row);
  expect(textOf(pi)).toContain("▾");
});

test("after you close a group with a running task, it stays closed when another of its tasks changes to failed", async () => {
  holdScanClock();

  const { cwd, write } = await project({
    "01-one.md": task("running", [], "One"),
    "02-two.md": task("pending", [], "Two"),
  });

  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● One"));
  pi.type(ENTER);
  expect(textOf(pi)).toContain("Other tasks ▸");

  await write("02-two.md", task("failed", [], "Two", 'failure:\n  - "gap"\n'));
  vi.advanceTimersByTime(10_000);
  await eventually(() => {
    pi.screen();
    expect(pi.written()).toContain("\u001b[31m╭");
  });
  expect(textOf(pi)).toContain("Other tasks ▸");
});

test("a group that you opened is still open after /reload, and a new session follows the open rule", async () => {
  const { cwd } = await project({ "01-one.md": task("pending", [], "One") });

  const pi = startPi(taskProgress, {
    cwd,
    columns: 120,
    loadAgain: async () => {
      vi.resetModules();

      return (await import("../extension.ts")).default;
    },
  });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Other tasks ▸"));
  pi.type(ENTER);
  expect(textOf(pi)).toContain("Other tasks ▾");

  await pi.reload();
  await eventually(() => expect(textOf(pi)).toContain("○ One"));
  const reloaded = textOf(pi);

  await pi.newSession();
  await eventually(() => expect(textOf(pi)).toContain("Other tasks"));
  expect({ reloaded: reloaded.includes("Other tasks ▾"), next: textOf(pi) }).toEqual({
    reloaded: true,
    next: expect.stringContaining("Other tasks ▸"),
  });
});

test("Enter on a group scrolled past its title closes it and shows its title", async () => {
  const { names, files } = tasksNamed(40, 10, "running");
  const others = Array.from({ length: 10 }, (_, at) => `${60 + at}-other.md`);

  const { cwd } = await project({
    ...files,
    ...Object.fromEntries(others.map((name) => [name, task("pending", [], name)])),
    "source-map-00.md": sourceMap("Spec tall", [names]),
    ...Object.fromEntries(
      others.map((name, at) => [`source-map-${10 + at}.md`, sourceMap(`Spec ${at}`, [[name]])]),
    ),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  press(pi, DOWN, 3);
  const scrolled = textOf(pi).includes("Spec tall");
  pi.type(ENTER);

  expect({ scrolled, closed: textOf(pi).includes("Spec tall ▸") }).toEqual({
    scrolled: false,
    closed: true,
  });
});

test("key presses that come before the next frame each scroll the list", async () => {
  const { cwd } = await project(tasksNamed(40, 10, "running").files);

  const views: string[][] = [];

  for (const renders of [true, false]) {
    const pi = startPi(taskProgress, { cwd, rows: ROWS });
    await pi.command();
    await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

    for (const _ of [1, 2]) {
      pi.type(DOWN);

      if (renders) pi.screen();
    }

    views.push(visibleTasks(pi));
  }

  expect(views[1]).toEqual(views[0]);
});

test("when a scan opens a group above the selected group, the selected group stays where it was", async () => {
  holdScanClock();
  const first = tasksNamed(30, 10, "pending");
  // The list goes on below the selected group, so that the panel can keep it in place.
  const third = tasksNamed(15, 50, "running");

  const { cwd, write } = await project({
    ...first.files,
    ...third.files,
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("First", [first.names]),
    "source-map-2.md": sourceMap("Second", [["90-last.md"]]),
    "source-map-3.md": sourceMap("Third", [third.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Second ▸"));
  pi.type(DOWN);
  const row = () => rowOf(pi, "Second");
  const before = row();

  // The same scan also opens the selected group, which tells when the scan has landed.
  await write("10-task.md", task("running", [], "Task 10"));
  await write("90-last.md", task("running", [], "Last"));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).toContain("Second ▾"));

  expect({ row: row(), selected: selected(pi) }).toEqual({ row: before, selected: "Second" });
});

test("when a scan opens a group above a tall selected group, the panel keeps showing the same tasks of it", async () => {
  holdScanClock();
  const tall = tasksNamed(40, 10, "running");

  const { cwd, write } = await project({
    ...tall.files,
    "01-first.md": task("pending", [], "Above"),
    "source-map-1.md": sourceMap("First", [["01-first.md"]]),
    "source-map-2.md": sourceMap("Second", [tall.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  press(pi, DOWN, 3);
  const named = () => pi.screen().flatMap((line) => /(Task \d+)/.exec(line)?.[1] ?? []);
  const before = named();

  // The same scan also finishes a shown task, which tells when the scan has landed.
  await write("01-first.md", task("running", [], "Above"));
  await write(`${before[0]!.slice(5)}-task.md`, task("done", [], before[0]!));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).not.toContain(`● ${before[0]}`));

  expect(named()).toEqual(before);
});

test("when a scan removes the selected group, the panel shows the title of the first group, which it selects", async () => {
  holdScanClock();
  const tall = tasksNamed(40, 10, "running");

  const { cwd, write } = await project({
    ...tall.files,
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("First", [tall.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  pressUntil(pi, DOWN, () => selected(pi) === "Other tasks");

  await write("source-map-1.md", sourceMap("First", [[...tall.names, "90-last.md"]]));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).not.toContain("Other tasks"));

  expect(selected(pi)).toBe("First");
});

test("a group that you open in one session stays closed in another session of the same process", async () => {
  const one = await project({ "01-one.md": task("pending", [], "One") });
  const two = await project({ "01-two.md": task("pending", [], "Two") });
  const first = startPi(taskProgress, { cwd: one.cwd, columns: 120 });

  await first.command();
  await eventually(() => expect(textOf(first)).toContain("Other tasks ▸"));
  first.type(ENTER);
  expect(textOf(first)).toContain("Other tasks ▾");

  const second = startPi(taskProgress, { cwd: two.cwd, columns: 120 });
  await second.command();
  await eventually(() => expect(textOf(second)).toContain("Other tasks"));

  expect(textOf(second)).toContain("Other tasks ▸");
});

test("when one session of the process ends, a group that you opened in another stays open after its /reload", async () => {
  const one = await project({ "01-one.md": task("pending", [], "One") });
  const two = await project({ "01-two.md": task("pending", [], "Two") });
  const ending = startPi(taskProgress, { cwd: one.cwd, columns: 120 });
  const staying = startPi(taskProgress, { cwd: two.cwd, columns: 120 });

  await staying.command();
  await eventually(() => expect(textOf(staying)).toContain("Other tasks ▸"));
  staying.type(ENTER);
  await ending.newSession();
  await staying.reload();
  await eventually(() => expect(textOf(staying)).toContain("Other tasks"));

  expect(textOf(staying)).toContain("Other tasks ▾");
});

test("a session that you resume after it ended follows the open rule", async () => {
  const { cwd } = await project({ "01-one.md": task("pending", [], "One") });
  const pi = startPi(taskProgress, { cwd, columns: 120 });
  const ended = pi.sessionId();

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Other tasks ▸"));
  pi.type(ENTER);
  await pi.newSession();
  await pi.resume(ended);
  await eventually(() => expect(textOf(pi)).toContain("Other tasks"));

  expect(textOf(pi)).toContain("Other tasks ▸");
});

// The theme color calls of one Down press and its frame, in a panel that shows `readyText`.
async function downCost(files: Record<string, string>, readyText: string): Promise<number> {
  const { cwd } = await project(files);
  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain(readyText));

  const before = colorCallCount();
  pi.type(DOWN);
  pi.screen();

  return colorCallCount() - before;
}

test("Down inside an open group draws as much for a group of 400 tasks as for one of 40", async () => {
  const small = await downCost(tasksNamed(40, 1000, "running").files, "● Task 1000");

  expect(await downCost(tasksNamed(400, 1000, "running").files, "● Task 1000")).toBe(small);
});

// Groups that share one task, so that the folder holds few files for its many groups.
const sharedTaskGroups = (count: number) => ({
  "01-one.md": task("pending", [], "One"),
  ...Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `source-map-${at}.md`,
      sourceMap(`Spec ${at}`, [["01-one.md"]]),
    ]),
  ),
});

test("Down from one closed group to the next draws as much for 400 groups as for 4", async () => {
  const small = await downCost(sharedTaskGroups(4), "Spec 1 ▸");

  expect(await downCost(sharedTaskGroups(400), "Spec 1 ▸")).toBe(small);
});

// A card's top border, title, and tape come before its first task, and one press scrolls by half of
// the 19 list rows, 9 lines, so the first task line 9 shows is the seventh task.
test("one Down press in an open group taller than the panel scrolls by half of the list", async () => {
  const { cwd } = await project(tasksNamed(40, 1000, "running").files);
  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 1000"));

  pi.type(DOWN);

  expect(visibleTasks(pi)[0]).toBe("Task 1006");
});

test("in a scrolled list a click on a shown group title toggles that group", async () => {
  const tall = tasksNamed(40, 1000, "running");

  const { cwd } = await project({
    ...tall.files,
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("First", [tall.names]),
    "source-map-2.md": sourceMap("Second", [["90-last.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 1000"));

  pressUntil(pi, DOWN, () => textOf(pi).includes("Second"));

  pi.click(TITLE_COL, rowOf(pi, "Second"));

  expect(textOf(pi)).toContain("Second ▾");
});

// With 9 terminal rows the list has 4 rows, so one Down press scrolls the list by 2 lines and the
// group title on line 1 sits just above the list, which shows the tape and three tasks.
test("a click on the panel's own title toggles nothing, also when a group title is just above the list", async () => {
  const { cwd } = await project(tasksNamed(10, 1000, "running").files);
  const pi = startPi(taskProgress, { cwd, rows: 9 });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 1000"));
  pi.type(DOWN);
  const before = visibleTasks(pi);

  pi.click(TITLE_COL, 0);

  expect({ before, after: visibleTasks(pi) }).toEqual({
    before: ["Task 1000", "Task 1001", "Task 1002"],
    after: ["Task 1000", "Task 1001", "Task 1002"],
  });
});

test("a click on a group title selects that group", async () => {
  const { pi } = await openThreeGroups();
  pi.click(TITLE_COL, rowOf(pi, "Spec 3"));

  expect(selected(pi)).toBe("Spec 3");
});

test("when a scan adds a group above the first group before an arrow key, Enter toggles the group the panel marked", async () => {
  holdScanClock();

  const { cwd, write } = await project({
    "02-two.md": task("running", [], "Two"),
    "source-map-2.md": sourceMap("Spec B", [["02-two.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Two"));
  const before = selected(pi);

  // The same scan renames the shown task, which tells when the scan has landed.
  await write("01-one.md", task("pending", [], "One"));
  await write("source-map-1.md", sourceMap("Spec A", [["01-one.md"]]));
  await write("02-two.md", task("running", [], "Two again"));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).toContain("● Two again"));
  const after = selected(pi);
  pi.type(ENTER);
  const text = textOf(pi);

  expect({
    before,
    after,
    closed: text.includes("Spec B ▸"),
    other: text.includes("Spec A ▾"),
  }).toEqual({
    before: "Spec B",
    after: "Spec B",
    closed: true,
    other: false,
  });
});

test("when a scan closes a tall selected group scrolled past its title, the panel shows its title", async () => {
  holdScanClock();
  const tall = tasksNamed(40, 10, "running");
  // The list goes on below the selected group, so that the old scroll position stays in the list.
  const next = tasksNamed(30, 50, "running");

  const { cwd, write } = await project({
    ...tall.files,
    ...next.files,
    "source-map-1.md": sourceMap("First", [tall.names]),
    "source-map-2.md": sourceMap("Second", [next.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  press(pi, DOWN, 3);
  const scrolled = textOf(pi).includes("First");

  await Promise.all(tall.names.map((name, at) => write(name, task("done", [], `Task ${10 + at}`))));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).not.toMatch(/● Task [1-4]\d\b/));

  expect({ scrolled, title: textOf(pi).includes("First ▸"), selected: selected(pi) }).toEqual({
    scrolled: false,
    title: true,
    selected: "First",
  });
});

test("when a scan shortens a tall selected group to end just above the shown lines and it is still taller than the panel, the panel shows its tasks", async () => {
  holdScanClock();
  const tall = tasksNamed(40, 10, "running");
  const next = tasksNamed(30, 50, "running");

  const { cwd, write } = await project({
    ...tall.files,
    ...next.files,
    "source-map-1.md": sourceMap("First", [tall.names]),
    "source-map-2.md": sourceMap("Second", [next.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  pressUntil(pi, DOWN, () => visibleTasks(pi).includes("Task 49"));

  // The list shows lines 25 to 43, and 21 tasks make a card of 25 lines, which ends just above them
  // and does not fit the panel.
  await write("source-map-1.md", sourceMap("First", [tall.names.slice(0, 21)]));
  await write("source-map-2.md", sourceMap("Second", [[...tall.names.slice(21), ...next.names]]));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(visibleTasks(pi)).not.toContain("Task 49"));
  const shown = visibleTasks(pi).map((name) => Number(name.slice(5)));

  expect({ some: shown.length > 0, all: shown.every((at) => at >= 10 && at < 31) }).toEqual({
    some: true,
    all: true,
  });
});

test("when a narrower terminal wraps the task titles of a group above the selected group, the panel still shows the selected group", async () => {
  // At 48 columns a task title has 40 columns and these titles fit, while at 36 columns it has 28.
  const names = Array.from({ length: 20 }, (_, at) => `${10 + at}-task.md`);

  const { cwd } = await project({
    ...Object.fromEntries(
      names.map((name, at) => [
        name,
        task("running", [], `Task ${10 + at} has a title of thirty-odd chars`),
      ]),
    ),
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("First", [names]),
    "source-map-2.md": sourceMap("Second", [["90-last.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS, columns: 48 });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  pressUntil(pi, DOWN, () => selected(pi) === "Second");
  const before = selected(pi);
  pi.resize(36);

  expect({ before, after: selected(pi) }).toEqual({ before: "Second", after: "Second" });
});

test("a click on a shown title whose group a scan removed before the next frame keeps the selected group", async () => {
  holdScanClock();
  const { pi, folder } = await openThreeGroups();
  pi.type(DOWN);
  const row = rowOf(pi, "Spec 3");

  // The scan asks for a frame, which this test holds back until after the click.
  await scanWithoutFrame(pi, async () => {
    await rm(join(folder, "source-map-3.md"));
    await rm(join(folder, "03-three.md"));
  });

  pi.click(TITLE_COL, row);
  pi.type(ENTER);
  const text = textOf(pi);

  expect(["Spec 1 ▾", "Spec 2 ▾"].filter((part) => !text.includes(part))).toEqual([]);
});

// With 11 terminal rows the list has 6 rows, so one Down press scrolls by 3 lines, which stay
// inside the 4 lines of the closed card.
test("when a scan closes a selected group scrolled to a line that the closed card still has, the panel shows the whole card", async () => {
  holdScanClock();
  const tall = tasksNamed(10, 10, "running");
  const next = tasksNamed(10, 50, "running");

  const { cwd, write } = await project({
    ...tall.files,
    ...next.files,
    "source-map-1.md": sourceMap("First", [tall.names]),
    "source-map-2.md": sourceMap("Second", [next.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: 11 });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));
  pi.type(DOWN);
  const scrolled = textOf(pi).includes("First");

  await Promise.all(tall.names.map((name, at) => write(name, task("done", [], `Task ${10 + at}`))));
  vi.advanceTimersByTime(10_000);
  await eventually(() => expect(textOf(pi)).not.toMatch(/● Task [1-4]\d\b/));
  const panel = pi.screen().map((line) => line.slice(PANEL_COL));

  expect({
    scrolled,
    top: panel.findIndex((line) => line.startsWith("╭")),
    title: panel.findIndex((line) => line.includes("First ▸")),
  }).toEqual({ scrolled: false, top: 1, title: 2 });
});

// Six closed cards take 24 lines, so selecting the fifth scrolls the 19 list rows by one line, and
// an editor of ten lines leaves 10 list rows, which end above the fifth card.
test("when a taller editor leaves the panel fewer rows, the panel still shows the selected group", async () => {
  const names = Array.from({ length: 6 }, (_, at) => `0${at + 1}-task.md`);

  const { cwd } = await project({
    ...Object.fromEntries(names.map((name, at) => [name, task("pending", [], `Task ${at + 1}`)])),
    ...Object.fromEntries(
      names.map((name, at) => [`source-map-${at + 1}.md`, sourceMap(`Spec ${at + 1}`, [[name]])]),
    ),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Spec 5 ▸"));

  press(pi, DOWN, 4);
  const before = selected(pi);
  pi.type(ESCAPE);
  pi.editor.setText(Array.from({ length: 10 }, (_, at) => `line ${at}`).join("\n"));
  pi.screen();
  await pi.command();

  expect({ before, after: selected(pi) }).toEqual({ before: "Spec 5", after: "Spec 5" });
});

test("when a taller editor leaves the panel fewer rows, a reader inside a tall group keeps the first task they saw", async () => {
  const { cwd } = await project(tasksNamed(40, 1000, "running").files);
  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 1000"));

  pi.type(DOWN);
  const before = visibleTasks(pi)[0];
  pi.type(ESCAPE);
  pi.editor.setText(Array.from({ length: 10 }, (_, at) => `line ${at}`).join("\n"));

  expect({ before, after: visibleTasks(pi)[0] }).toEqual({
    before: "Task 1006",
    after: "Task 1006",
  });
});

// Three closed cards take lines 0 to 11 and the fourth card, with ten tasks, lines 12 to 25, which
// fit the 27 list rows of 32 terminal rows. With 17 terminal rows the list has 12 rows, which end
// right above the fourth card.
test("when a shorter terminal leaves the panel too few rows for the selected group, the panel shows its start", async () => {
  const names = Array.from({ length: 3 }, (_, at) => `0${at + 1}-task.md`);
  const tall = tasksNamed(10, 10, "running");

  const { cwd } = await project({
    ...Object.fromEntries(names.map((name, at) => [name, task("pending", [], `Task ${at + 1}`)])),
    ...tall.files,
    ...Object.fromEntries(
      names.map((name, at) => [`source-map-${at + 1}.md`, sourceMap(`Spec ${at + 1}`, [[name]])]),
    ),
    "source-map-4.md": sourceMap("Spec 4", [tall.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: 32 });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Task 10"));

  press(pi, DOWN, 3);
  const before = selected(pi);
  pi.resize(100, 17);

  expect({ before, after: selected(pi), first: visibleTasks(pi)[0] }).toEqual({
    before: "Spec 4",
    after: "Spec 4",
    first: "Task 10",
  });
});

test("a click on a shown title whose group a scan moved below the list before the next frame shows that group's title", async () => {
  holdScanClock();
  const tall = tasksNamed(20, 10, "pending");

  const { cwd, write } = await project({
    ...tall.files,
    "90-last.md": task("pending", [], "Last"),
    "source-map-1.md": sourceMap("First", [tall.names]),
    "source-map-2.md": sourceMap("Second", [["90-last.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Second ▸"));
  const row = rowOf(pi, "Second");

  // The scan opens the first group, whose 20 tasks move the second title below the 19 list rows.
  await scanWithoutFrame(pi, () => write("10-task.md", task("running", [], "Task 10")));

  pi.click(TITLE_COL, row);

  expect(textOf(pi)).toContain("Second ▾");
});

// With 9 terminal rows the list has 4 rows, so one Down press scrolls the list by 2 lines and the
// second line of the wrapped group title shows on the list's first row.
test("in a scrolled list a click on the shown second line of a wrapped group title toggles the group", async () => {
  const title = "Spec with a title that is much longer than one row of the panel";
  const tasks = tasksNamed(10, 1000, "running");

  const { cwd } = await project({
    ...tasks.files,
    "source-map-1.md": sourceMap(title, [tasks.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: 9 });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("▾"));
  pi.type(DOWN);
  const row = rowOf(pi, "▾");

  pi.click(TITLE_COL, row);

  expect({ row, closed: textOf(pi).includes("▸") }).toEqual({ row: 1, closed: true });
});

// The first card has a top border, a title, a tape, 13 tasks, and a bottom border, 17 lines, so the
// second card's title is the last of the 19 list rows. Opened, the second card takes 5 lines.
test("a click on a closed group title on the last list row opens the group and shows its whole card", async () => {
  const first = tasksNamed(13, 10, "running");

  const { cwd } = await project({
    ...first.files,
    "90-second.md": task("pending", [], "Task in second group"),
    "source-map-1.md": sourceMap("First group", [first.names]),
    "source-map-2.md": sourceMap("Second group", [["90-second.md"]]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Second group ▸"));
  const row = rowOf(pi, "Second group");

  pi.click(TITLE_COL, row);
  const panel = pi.screen().map((line) => line.slice(PANEL_COL));

  expect({
    row,
    task: panel.some((line) => line.includes("○ Task in second group")),
    end: panel.findLastIndex((line) => line.startsWith("╰")),
  }).toEqual({ row: LIST_ROWS, task: true, end: LIST_ROWS });
});

// Opened, the second card of 30 tasks is taller than the 19 list rows, so the list shows it from its
// top border: its title on panel row 2, its tape, and its first 16 tasks.
test("a click on a closed group title on the last list row opens a group taller than the panel and shows its title and first tasks", async () => {
  const first = tasksNamed(13, 10, "running");
  const second = tasksNamed(30, 50, "pending");

  const { cwd } = await project({
    ...first.files,
    ...second.files,
    "source-map-1.md": sourceMap("First group", [first.names]),
    "source-map-2.md": sourceMap("Second group", [second.names]),
  });

  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Second group ▸"));
  const row = rowOf(pi, "Second group");

  pi.click(TITLE_COL, row);
  const screen = pi.screen();

  expect({
    row,
    title: rowOf(pi, "Second group ▾"),
    tasks: screen.flatMap((line) => /○ (Task \d+)/.exec(line.slice(PANEL_COL))?.[1] ?? []),
  }).toEqual({
    row: LIST_ROWS,
    title: 2,
    tasks: Array.from({ length: 16 }, (_, at) => `Task ${50 + at}`),
  });
});

// The theme color calls of one Enter press on the first group and its frame.
async function enterCost(groups: number): Promise<number> {
  const { cwd } = await project(sharedTaskGroups(groups));
  const pi = startPi(taskProgress, { cwd, rows: ROWS });
  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Spec 1 ▸"));

  const before = colorCallCount();
  pi.type(ENTER);
  pi.screen();

  return colorCallCount() - before;
}

test("Enter on one group draws as much with 400 groups below it as with 4", async () => {
  const small = await enterCost(4);

  expect(await enterCost(400)).toBe(small);
});
