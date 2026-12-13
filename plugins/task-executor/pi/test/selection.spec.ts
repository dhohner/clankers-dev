import { stripTerminalSequences, Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { expect, test } from "vitest";

import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress from "../extension.ts";
import { eventually } from "./support/eventually.ts";
import { startPi, textOf } from "./support/pi-session.ts";
import { project, RUNNING_ALPHA } from "./support/task-folder.ts";

const DOWN = "\u001b[B";

const ENTER = "\r";

const ESCAPE = "\u001b";

const BLANK_ROW = 10;

// The chat's rows, which run on under the panel, except for a blank one.
const rows = Array.from({ length: 30 }, (_, i) =>
  i === BLANK_ROW ? "" : `row ${i}`.padEnd(100, ".") + "underneath",
);

async function open(files: Record<string, string> = RUNNING_ALPHA) {
  const { cwd } = await project(files);

  const pi = startPi(taskProgress, {
    cwd,
    columns: 120,
    styled: false,
    chat: rows.join("\n"),
  });

  await pi.emit("session_start");
  await eventually(() => expect(textOf(pi)).toContain("Alpha"));
  const { tui } = pi;

  if (!(tui instanceof TuiAltScreen)) throw new Error("Expected fullscreen");

  return { pi, tui };
}

// The text that Pi copied to the clipboard since the last frame that the test drew.
function copied(pi: ReturnType<typeof startPi>) {
  const encoded = pi.written().split("\u001b]52;c;")[1]?.split("\u0007")[0];

  return encoded && Buffer.from(encoded, "base64").toString();
}

test("a chat drag reveals and copies the rows behind the panel", async () => {
  const { pi } = await open();
  pi.press(0, 0);
  pi.drag(109, 2);
  expect(pi.screen().slice(0, 3)).toEqual(rows.slice(0, 3));
  pi.release(109, 2);
  expect(copied(pi)).toBe(rows.slice(0, 3).join("\n"));
});

test("a blank selection hides the panel until Pi replaces the chat", async () => {
  const { pi, tui } = await open();
  pi.press(3, BLANK_ROW);
  expect(pi.screen()[0]).toContain("Task progress");
  pi.drag(4, BLANK_ROW);
  expect(pi.screen()[0]).toBe(rows[0]);
  tui.resetTextSelection();
  expect(pi.screen()[0]).toContain("Task progress");
});

test("release, typing and Escape keep the panel hidden until a chat click", async () => {
  const { pi } = await open();
  pi.press(0, 0);
  pi.drag(4, 0);
  pi.screen();
  pi.release(4, 0);
  expect(pi.screen()[0]).not.toContain("Task progress");
  pi.type("a");
  expect(pi.screen()[0]).not.toContain("Task progress");
  pi.type(ESCAPE);
  expect(pi.screen()[0]).not.toContain("Task progress");
  pi.click(10, 4);
  expect(pi.screen()[0]).toContain("Task progress");
});

test("a drag across another overlay copies that overlay and the exposed chat", async () => {
  const { pi, tui } = await open();
  tui.showOverlay(new Text("Other overlay", 0, 0), { row: 1, col: 5, width: 13 });
  expect(pi.screen()[1]).toContain("Other overlay");
  pi.press(0, 0);
  pi.drag(109, 2);
  expect(pi.screen()[2]).toBe(rows[2]);
  pi.release(109, 2);
  expect(copied(pi)).toBe(
    [rows[0], rows[1]?.replace(".............", "Other overlay"), rows[2]].join("\n"),
  );
});

test("a drag from a group title copies only the chat and leaves the group open", async () => {
  const { pi } = await open();
  expect(pi.screen()[2]).toContain("Other tasks ▾");
  pi.press(76, 2);
  pi.drag(109, 3);
  expect(pi.screen()[2]).toBe(rows[2]);
  pi.release(109, 3);
  expect(copied(pi)).toBe([rows[2]?.slice(76), rows[3]].join("\n"));
  pi.click(10, 5);
  expect(pi.screen()[2]).toContain("Other tasks ▾");
});

test("a chat click restores the selected group and the user's open groups at 119 columns", async () => {
  const { pi } = await open({
    ...RUNNING_ALPHA,
    "02-beta.md": task("pending", [], "Beta"),
    "source-map-a.md": sourceMap("First", [["01-alpha.md"]]),
  });

  await pi.command();
  pi.resize(119);
  pi.screen();
  pi.type(ENTER);
  pi.type(DOWN);
  pi.type(ENTER);
  const before = textOf(pi);
  expect(before).toContain("First ▸");
  expect(before).toContain("▶ Other tasks ▾");
  pi.press(0, 1);
  pi.drag(8, 3);
  expect(pi.screen()[2]).toBe(rows[2]);
  pi.release(8, 3);
  pi.click(10, 5);
  expect(textOf(pi)).toContain("First ▸");
  await pi.command();
  expect(textOf(pi)).toContain("▶ Other tasks ▾");
});

test("a startup panel stays hidden at 119 columns after a click and returns at 120", async () => {
  const { pi } = await open();
  pi.press(0, 1);
  pi.drag(8, 3);
  expect(pi.screen()[2]).toBe(rows[2]);
  pi.release(8, 3);
  pi.resize(119);
  pi.click(10, 5);
  expect(pi.screen()[2]).toBe(rows[2]);
  pi.resize(120);
  expect(pi.screen()[2]).toContain("Other tasks ▾");
});

test("regular mode shows groups", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, tuiMode: "regular", columns: 120 });
  await pi.emit("session_start");
  await eventually(() => {
    pi.tui.renderNow(true);
    expect(stripTerminalSequences(pi.written())).toContain("● Alpha");
  });
});

test("a fullscreen renderer without the public selection check shows groups at startup", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, columns: 120, styled: false });
  Object.assign(pi.tui, { hasActiveSelection: undefined });
  await pi.emit("session_start");
  await eventually(() => {
    const text = textOf(pi);
    expect(text).toContain("Other tasks ▾");
    expect(text).toContain("● Alpha");
  });
});

test("without private bounds, visibility follows the public selection check if Pi has one", async () => {
  const { pi, tui } = await open();
  // Probe only the visibility callback: Pi 1.7 itself needs the private method to draw a frame.
  Object.assign(tui, { getSelectionBounds: undefined, hasActiveSelection: undefined });
  expect(pi.overlays[0]?.getBounds()).toBeDefined();

  let selected = false;
  Object.assign(tui, { hasActiveSelection: () => selected });
  expect(pi.overlays[0]?.getBounds()).toBeDefined();
  selected = true;
  expect(pi.overlays[0]?.getBounds()).toBeUndefined();
});
