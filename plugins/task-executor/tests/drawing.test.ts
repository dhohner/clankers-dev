import { expect, mock, test } from "claude-code/testing";

import { PANE, fakeFolder, start } from "./support/session";
import type { Files } from "./support/session";
import { task, sourceMap } from "./support/task-files";
import { cards, words, linesOf, countOf, tapePartsOf } from "./support/drawn";
import type { Node } from "./support/drawn";

// A tape spans the body less the card's border and padding (2 a side), the
// indent (2), the widest count and the gap before it (1).
test("each group's tape fills the pane with one segment per task, open or closed", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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
    widths: [open?.width, closed?.width],
  }).toEqual({
    open: [
      ["heavy", "success", false],
      ["heavy", "warning", false],
      ["light", "inactive", true],
    ],
    closed: [["light", "suggestion", true]],
    widths: [60 - 4 - 2 - "1/3".length - 1, 60 - 4 - 2 - "0/1".length - 1],
  });
  await ui.unmount();
});

test("each count ends its tape in one right-aligned column, and the fold glyph trails the title inside its button", async ($, on) => {
  mock.clock(on);
  const many = Array.from({ length: 12 }, (_, at) => `${String(at + 1).padStart(2, "0")}-t.md`);
  const files: Files = new Map(
    many.map((name, at) => [name, task(at < 10 ? "done" : "pending", [], name)]),
  );
  files.set("20-solo.md", task("pending", [], "Solo"));
  files.set("source-map-a.md", sourceMap("Many", [many]));
  files.set("source-map-b.md", sourceMap("One", [["20-solo.md"]]));
  fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount(PANE);

  const drawn = await cards(ui);
  const counts = drawn.map((card) => {
    const count = countOf(card);
    return [words(count), count?.props?.width, count?.props?.justifyContent];
  });
  const [many_, one] = await tapes(ui);
  const buttons = drawn.map((card) => {
    const [header] = linesOf(card);
    return [header?.props?.key, words(header)];
  });
  expect({ counts, endsTogether: many_?.width === one?.width, buttons }).toEqual({
    counts: [
      ["10/12", 5, "flex-end"],
      ["0/1", 5, "flex-end"],
    ],
    endsTogether: true,
    buttons: [
      ["group:source-map-a.md", "Many\u00a0▸"],
      ["group:source-map-b.md", "One\u00a0▸"],
    ],
  });
  await ui.unmount();
});

test("a tape with too little room for a cell per task holds the first tasks", async ($, on) => {
  mock.clock(on);
  const names = Array.from({ length: 5 }, (_, at) => `0${at + 1}-t.md`);
  const files: Files = new Map(names.map((name) => [name, task("done", [], name)]));
  files.set("05-t.md", task("failed", [], "05-t.md", 'failure:\n  - "gap"\n'));
  fakeFolder(on, files);
  await start($, on);
  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 13 },
  });

  const [tape] = await tapes(ui);
  const [card] = await cards(ui);
  expect({
    segments: tape?.segments.length,
    shown: new Set(tape?.segments.map(([, color]) => color)),
    border: card?.props?.borderColor,
  }).toEqual({
    segments: 13 - 4 - 2 - "4/5".length - 1,
    shown: new Set(["success"]),
    border: "error",
  });
  await ui.unmount();
});

test("a group's card border shows a failure first, then work under way, then a finished group", async ($, on) => {
  mock.clock(on);
  fakeFolder(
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

test("a row's title is dimmed and kept to one line when done or waiting, bold while running, and failure items start under it", async ($, on) => {
  mock.clock(on);
  fakeFolder(
    on,
    new Map([
      ["01-done.md", task("done", [], "Done")],
      ["02-running.md", task("running", [], "Running")],
      ["03-failed.md", task("failed", [], "Failed", 'failure:\n  - "gap"\n')],
      ["04-ready.md", task("pending", [], "Ready")],
      ["05-waiting.md", task("pending", ["02-running.md"], "Waiting")],
      ["06-invalid.md", task("unknown", [], "Invalid")],
    ]),
  );
  await start($, on);
  const ui = await $.ui.mount(PANE);
  const [card] = await cards(ui);
  const [, ...lines] = linesOf(card!);
  const emphasis = lines.map((line) => {
    const text = (line.children ?? []).at(-1) as Node;
    return [
      words(line),
      text.props?.dimColor === true,
      text.props?.bold === true,
      text.props?.wrap ?? "wrap",
    ];
  });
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
      ["✓Done", true, false, "truncate-end"],
      ["●Running", false, true, "wrap"],
      ["✗Failed", false, false, "wrap"],
      ["╰gap", false, false, "wrap"],
      ["○Ready", false, false, "wrap"],
      ["·Waiting", true, false, "truncate-end"],
      ["!Invalid", false, false, "wrap"],
    ],
    itemUnderTitle: 0,
  });
  await ui.unmount();
});

async function tapes(ui: { drawn: () => Promise<unknown> }) {
  return (await cards(ui)).map((box) => {
    const tape = tapePartsOf(box)[0];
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
