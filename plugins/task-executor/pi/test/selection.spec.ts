import { stripTerminalSequences, Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { expect, test } from "vitest";

import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress from "../extension.ts";
import { eventually } from "./support/eventually.ts";
import { DOWN, ENTER, ESCAPE, startPi, textOf } from "./support/pi-session.ts";
import type { Pi } from "./support/pi-session.ts";
import { project, RUNNING_ALPHA } from "./support/task-folder.ts";

const BLANK_ROW = 10;

// The chat's rows, which run on under the panel, except for a blank one.
const rows = Array.from({ length: 30 }, (_, i) =>
  i === BLANK_ROW ? "" : `row ${i}`.padEnd(100, ".") + "underneath",
);

async function startChat(files: Record<string, string>, columns?: number) {
  const { cwd } = await project(files);
  const pi = startPi(taskProgress, { cwd, columns, styled: false, chat: rows.join("\n") });
  const { tui } = pi;

  if (!(tui instanceof TuiAltScreen)) throw new Error("Expected fullscreen");

  return { pi, tui };
}

async function open(files: Record<string, string> = RUNNING_ALPHA) {
  const session = await startChat(files, 120);

  await session.pi.emit("session_start");
  await eventually(() => expect(textOf(session.pi)).toContain("Alpha"));

  return session;
}

const twoGroups = {
  ...RUNNING_ALPHA,
  "02-beta.md": task("pending", [], "Beta"),
  "source-map-a.md": sourceMap("First", [["01-alpha.md"]]),
};

async function focusedPanel() {
  const session = await open(twoGroups);

  await session.pi.command();
  expect(textOf(session.pi)).toContain("▶ First");

  return session;
}

function selectChat(pi: Pi) {
  pi.press(0, 0);
  pi.drag(4, 0);
  pi.release(4, 0);
  pi.tui.renderNow();
}

function clearSelection(pi: Pi) {
  pi.click(10, 5);
  pi.tui.renderNow();
}

// The text that Pi copied to the clipboard since the last frame that the test drew.
function copied(pi: Pi) {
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
  const { pi } = await focusedPanel();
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

test("typing during a selection goes to the editor and Down after a click moves the panel", async () => {
  const { pi } = await focusedPanel();
  selectChat(pi);
  expect(pi.editor.focused).toBe(true);
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
  clearSelection(pi);
  pi.type(DOWN);
  expect(textOf(pi)).toContain("▶ Other tasks");
});

test("focusing the editor again during a selection still lets the panel take the keyboard back", async () => {
  const { pi, tui } = await focusedPanel();
  selectChat(pi);
  pi.type("a");
  tui.setFocus(pi.editor);
  pi.type("b");
  expect(pi.editor.getText()).toBe("ab");
  clearSelection(pi);
  pi.type(DOWN);
  expect(textOf(pi)).toContain("▶ Other tasks");
});

test("a selection leaves Pi's focus method in place", async () => {
  const { pi, tui } = await focusedPanel();
  const { setFocus } = tui;
  selectChat(pi);
  expect(tui.setFocus).toBe(setFocus);
  clearSelection(pi);
  expect(tui.setFocus).toBe(setFocus);
  expect(Object.hasOwn(tui, "setFocus")).toBe(false);
});

// A component that reads keys, as an extension mounts in place of the editor.
function keyReader() {
  const keys: string[] = [];

  const component = {
    render: () => ["Settings"],
    invalidate: () => {},
    handleInput: (data: string) => void keys.push(data),
  };

  return { component, keys };
}

test.for([
  { when: "with a key and a frame", key: "a", clear: clearSelection },
  { when: "with a click and no frame", key: "", clear: (pi: Pi) => pi.click(10, 5) },
  {
    when: "without a frame or a click",
    key: "",
    clear: (_pi: Pi, tui: TuiAltScreen) => tui.resetTextSelection(),
  },
])(
  "a component focused through an earlier bound method keeps the keyboard $when",
  async ({ key, clear }) => {
    const { pi, tui } = await focusedPanel();
    const focus = tui.setFocus.bind(tui);
    const { component, keys } = keyReader();
    selectChat(pi);
    focus(component);

    if (key) pi.type(key);
    clear(pi, tui);
    pi.type("b");
    expect(keys.join("")).toBe(key + "b");
    expect(textOf(pi)).toContain("Task progress");
    pi.type("c");
    expect(keys.join("")).toBe(key + "bc");
  },
);

test.for(["component", "dialog"])(
  "the panel shows again without further input when a %s has the keyboard",
  async (kind) => {
    const { pi, tui } = await focusedPanel();
    selectChat(pi);

    if (kind === "dialog") showDialog(tui);
    else tui.setFocus(keyReader().component);
    tui.resetTextSelection();
    tui.renderNow();
    await eventually(() => expect(tui.getScreenLines().join("\n")).toContain("Other tasks"));
  },
);

test.for(["component", "dialog", "nothing", "dialog, then component"])(
  "%s focused and left through an earlier bound method cancels panel focus",
  async (kind) => {
    const { pi, tui } = await focusedPanel();
    const focus = tui.setFocus.bind(tui);
    selectChat(pi);
    const dialog = kind.startsWith("dialog") ? showDialog(tui).dialog : undefined;

    if (kind.endsWith("component")) focus(keyReader().component);

    if (kind === "nothing") focus(null);
    dialog?.hide();
    focus(pi.editor);
    clearSelection(pi);
    pi.type("a");
    expect(pi.editor.getText()).toBe("a");
  },
);

test("the panel takes the keyboard back even without typing during the selection", async () => {
  const { pi } = await focusedPanel();
  selectChat(pi);
  pi.click(10, 5);
  expect(textOf(pi)).toContain("▶ First");
});

function showDialog(tui: TuiAltScreen) {
  const keys: string[] = [];

  const dialog = tui.showOverlay({
    render: () => ["Dialog"],
    invalidate: () => {},
    handleInput: (data) => void keys.push(data),
  });

  return { dialog, keys };
}

test("a dialog keeps the keyboard when the selection clears", async () => {
  const { pi, tui } = await focusedPanel();
  selectChat(pi);
  const { keys } = showDialog(tui);
  pi.type("a");
  pi.click(10, 5);
  expect(textOf(pi)).toContain("Task progress");
  pi.type("b");
  expect(keys).toEqual(["a", "b"]);
});

test.for(["", "a"])(
  "closing a dialog during selection leaves keys with the editor after typing %j",
  async (before) => {
    const { pi, tui } = await focusedPanel();
    selectChat(pi);

    if (before) pi.type(before);
    const { dialog } = showDialog(tui);
    tui.renderNow();
    dialog.hide();
    pi.type("b");
    expect(pi.editor.getText()).toBe(before + "b");
    clearSelection(pi);
    pi.type("c");
    expect(pi.editor.getText()).toBe(before + "bc");
  },
);

test("a dialog can receive input and close between frames without restoring panel focus", async () => {
  const { pi, tui } = await focusedPanel();
  selectChat(pi);
  const { dialog, keys } = showDialog(tui);
  pi.type("x");
  expect(keys).toEqual(["x"]);
  dialog.hide();
  clearSelection(pi);
  pi.type("b");
  expect(pi.editor.getText()).toBe("b");
});

test("after Escape a selection and chat click leave keys with the editor", async () => {
  const { pi } = await focusedPanel();
  pi.type(ESCAPE);
  selectChat(pi);
  clearSelection(pi);
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
});

test("a forced redraw during selection leaves the keyboard with the editor", async () => {
  const { pi, tui } = await focusedPanel();
  selectChat(pi);
  tui.renderNow(true);
  expect(pi.editor.focused).toBe(true);
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
});

test.for(["dialog", "component"])(
  "a %s that takes and returns focus between frames cancels panel focus",
  async (kind) => {
    const { pi, tui } = await focusedPanel();
    selectChat(pi);

    if (kind === "dialog") showDialog(tui).dialog.hide();
    else {
      tui.setFocus(new Text("Settings", 0, 0));
      tui.setFocus(pi.editor);
    }

    clearSelection(pi);
    pi.type("a");
    expect(pi.editor.getText()).toBe("a");
  },
);

test("typing before the first hidden frame still lets the panel take the keyboard back", async () => {
  const { pi, tui } = await focusedPanel();
  pi.press(0, 0);
  pi.drag(4, 0);
  pi.release(4, 0);
  pi.type("a");
  expect(pi.editor.getText()).toBe("a");
  tui.renderNow();
  pi.click(10, 5);
  expect(textOf(pi)).toContain("▶ First");
});

test.for([
  { when: "before clearing", steps: ["select", "close", "clear"] },
  { when: "after clearing", steps: ["select", "clear", "close"] },
  { when: "without selecting", steps: ["close"] },
] as const)(
  "closing a dialog opened over the focused panel $when leaves keys with the editor",
  async ({ steps }) => {
    const { pi, tui } = await focusedPanel();
    const { dialog } = showDialog(tui);

    const run = {
      select: () => selectChat(pi),
      clear: () => clearSelection(pi),
      close: () => dialog.hide(),
    };

    for (const step of steps) run[step]();
    pi.type("a");
    expect(pi.editor.getText()).toBe("a");
  },
);

test("/task-progress clears a drag and focuses the hidden panel", async () => {
  const { pi, tui } = await focusedPanel();
  selectChat(pi);
  expect(tui.hasActiveSelection()).toBe(true);
  expect(tui.getScreenLines().join("\n")).not.toContain("Task progress");
  await pi.command();
  expect(tui.hasActiveSelection()).toBe(false);
  tui.renderNow();
  expect(tui.getScreenLines().join("\n")).toContain("▶ First");
  pi.type(DOWN);
  expect(textOf(pi)).toContain("▶ Other tasks");
});

test("/task-progress clears a drag before opening the first panel", async () => {
  const { pi, tui } = await startChat(twoGroups);
  tui.renderNow();
  selectChat(pi);
  expect(tui.hasActiveSelection()).toBe(true);
  expect(pi.overlays).toHaveLength(0);
  await pi.command();
  expect(tui.hasActiveSelection()).toBe(false);
  expect(pi.overlays).toHaveLength(1);
  tui.renderNow();
  expect(tui.getScreenLines()[0]).toContain("Task progress");
  await eventually(() => expect(textOf(pi)).toContain("▶ First"));
  pi.type(DOWN);
  expect(textOf(pi)).toContain("▶ Other tasks");
});

test("/task-progress shows a startup panel during a selection at 119 columns", async () => {
  const { pi, tui } = await open();
  pi.resize(119);
  tui.renderNow();
  selectChat(pi);
  expect(tui.hasActiveSelection()).toBe(true);
  expect(tui.getScreenLines()[0]).not.toContain("Task progress");
  await pi.command();
  tui.renderNow();
  expect(tui.getScreenLines()[0]).toContain("Task progress");
  expect(pi.overlays).toHaveLength(1);
});

test("/task-progress opens the panel in regular mode", async () => {
  const { cwd } = await project(RUNNING_ALPHA);
  const pi = startPi(taskProgress, { cwd, tuiMode: "regular", styled: false });
  await pi.command();
  await eventually(() => {
    pi.tui.renderNow(true);
    expect(stripTerminalSequences(pi.written())).toContain("▶ Other tasks");
  });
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
