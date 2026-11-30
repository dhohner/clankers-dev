import { expect, mock, test } from "claude-code/testing";

import { PANE, fakeFolder, runCommand, start } from "./support/session";
import type { Files } from "./support/session";
import { task, sourceMap } from "./support/task-files";
import { texts } from "./support/drawn";

test("a group with a running or failed task is open, and a group with only pending and done tasks is closed", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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
  fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const shows = async (title: string) => (await texts(ui)).some((t) => t.includes(title));

  await ui.press({ key: "group:source-map-a.md" });
  await ui.press({ key: "group:source-map-c.md" });
  expect([await shows("Alpha"), await shows("Gamma")]).toEqual([true, false]);

  files.set("01-alpha.md", task("running", [], "Alpha"));
  files.set("03-gamma.md", task("failed", [], "Gamma", 'failure:\n  - "gap"\n'));
  files.set("02-beta.md", task("running", [], "Beta"));
  await clock.advance(10_000);
  expect([await shows("Alpha"), await shows("Gamma"), await shows("Beta")]).toEqual([
    true,
    false,
    true,
  ]);

  await ui.press({ key: "group:source-map-a.md" });
  expect(await shows("Alpha")).toBe(false);
  await ui.unmount();
});

test("with no task files the pane says the folder holds none", async ($, on) => {
  mock.clock(on);
  fakeFolder(on, undefined);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  expect(await texts(ui)).toEqual(["No agent tasks in action-items/agent-tasks/"]);
  await ui.unmount();
});

test("at session start the pane opens when the folder's only task file is unreadable", async ($, on) => {
  mock.clock(on);
  const state = fakeFolder(on, new Map([["01-alpha.md", task("pending", [], "Alpha")]]));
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
    fakeFolder(on, files);
    const opened = await start($, on);
    expect(opened).toEqual([]);

    const ran = await runCommand($);
    expect(opened).toEqual(["task-progress"]);
    expect(ran).toMatchObject({ text: expect.any(String) });
  });
}
