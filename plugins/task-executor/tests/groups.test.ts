import { expect, mock, test } from "claude-code/testing";

import { PANE, fakeFolder, start } from "./support/session";
import { task, sourceMap } from "./support/task-files";
import { headers, rowsByGroup } from "./support/drawn";

test("one group per source map shows its spec title and done count", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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

test("a group holds each existing task its source map names, once, in file name order", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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
  fakeFolder(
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

test("a source map with CR line endings names its tasks", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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

test("a source map whose read fails keeps a group under its file name until a read succeeds", async ($, on) => {
  const clock = mock.clock(on);
  const state = fakeFolder(
    on,
    new Map([
      ["01-alpha.md", task("running", [], "Alpha")],
      ["source-map-a.md", sourceMap("Spec A", [["01-alpha.md"]])],
    ]),
  );
  state.unreadable.add("source-map-a.md");
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const unread = await headers(ui);

  state.unreadable.delete("source-map-a.md");
  await clock.advance(10_000);
  expect({ unread, read: await rowsByGroup(ui) }).toEqual({
    unread: ["source-map-a.md unreadable", "Other tasks 0/1"],
    read: { "Spec A 0/1": [expect.stringMatching(/running.*Alpha$/)] },
  });
  await ui.unmount();
});
