import { expect, mock, test } from "claude-code/testing";

import { FILE_CASES, FRONTMATTER_CASES } from "./frontmatter-cases";
import { PANE, fakeFolder, start } from "./support/session";
import type { Files } from "./support/session";
import { task, raw } from "./support/task-files";
import { firstGroupRows, markerOf, rowsByGroup } from "./support/drawn";

test("a row shows the first # heading, and the file name for a file without one", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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
  fakeFolder(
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
  const rows = await firstGroupRows(ui);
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

test("a # line inside fenced code is no heading", async ($, on) => {
  mock.clock(on);
  const fenced = "```sh\n# prepare directory\nmkdir out\n```\n";
  const nested =
    "````md\n```\n# shorter\n````\n```sh\n```js\n# info\n```\n~~~\n```\n# tilde\n~~~\n";
  fakeFolder(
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
  fakeFolder(
    on,
    new Map([
      ["01-done.md", task("done", [], "Done one")],
      ["02-pending.md", task("pending", [], "Pending one")],
      ["04-done.md", task("done", [], "Done two")],
      ["03-running.md", task("running", [], "Running one")],
      ["10-after-done.md", raw(`[01-done.md, "04-done.md"]`, "pending", "After done")],
      ["11-after-pending.md", raw(`[01-done.md, '02-pending.md']`, "pending", "After pending")],
      ["12-after-plain.md", raw(`[02-pending.md]`, "pending", "After plain")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = await firstGroupRows(ui);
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
  fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = await firstGroupRows(ui);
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
  fakeFolder(
    on,
    new Map([
      ...FILE_CASES.map(({ text }, index) => [`${10 + index}-case.md`, text] as const),
      ["99-running.md", task("running", [], "Running")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const rows = await firstGroupRows(ui);
  expect(rows.slice(0, FILE_CASES.length)).toEqual(
    FILE_CASES.map(({ marker, title }) =>
      expect.stringMatching(new RegExp(`${marker}.* ${title}$`)),
    ),
  );
  await ui.unmount();
});

test("a failed task shows each failure item below its row", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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

test("a listed task file whose read fails shows an invalid row with its file name", async ($, on) => {
  mock.clock(on);
  const state = fakeFolder(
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
