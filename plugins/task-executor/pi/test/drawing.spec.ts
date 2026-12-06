import { expect, test } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";

import { sourceMap, task } from "../../tests/support/task-files.ts";
import taskProgress from "../extension.ts";
import { eventually } from "./support/eventually.ts";
import { startPi, textOf } from "./support/pi-session.ts";
import { project } from "./support/task-folder.ts";

const LONG = "A title that is much longer than one row of the panel can hold";

test("a running task wraps its long title, and a done one keeps to one row", async () => {
  const { cwd } = await project({
    "01-runs.md": task("running", [], `Runs ${LONG}`),
    "02-done.md": task("done", [], `Done ${LONG}`),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("● Runs"));
  const rows = pi.screen().flatMap((line) => /│ (.*?) *│$/.exec(line)?.[1] ?? []);
  expect(rows.slice(2)).toEqual([
    "  ● Runs A title that is much longer than",
    "    one row of the panel can hold",
    "  ✓ Done A title that is much longer than o…",
  ]);
});

test("the done counts of all groups end in one column", async () => {
  const names = Array.from({ length: 10 }, (_, at) => `${10 + at}-t.md`);

  const { cwd } = await project({
    ...Object.fromEntries(names.map((name) => [name, task("done", [], name)])),
    "30-solo.md": task("pending", [], "Solo"),
    "source-map-a.md": sourceMap("Many", [names]),
    "source-map-b.md": sourceMap("One", [["30-solo.md"]]),
    "source-map-c.md": sourceMap("None", []),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("10/10"));
  const ends = pi.screen().flatMap((line) => /^.*\d+\/\d+/.exec(line)?.[0].length ?? []);
  expect(ends).toEqual([98, 98, 98]);
});

test("control characters in titles and failure items never reach the terminal", async () => {
  const { cwd } = await project({
    "01-alpha.md": task("failed", [], "Al\u001b[2Jpha", 'failure:\n  - "Ga\u001b[2Jp"\n'),
    "source-map-a.md": sourceMap("Sp\u001b[2Jec", [["01-alpha.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("✗ Al"));
  expect(["Al", "Ga", "Sp"].filter((text) => pi.written().includes(`${text}\u001b[2J`))).toEqual(
    [],
  );
});

test("a card's border and tape show a failure, running work, a finished group, and waiting work", async () => {
  const { cwd } = await project({
    "01-fails.md": task("failed", [], "Fails", 'failure:\n  - "gap"\n'),
    "02-runs.md": task("running", [], "Runs"),
    "03-done.md": task("done", [], "Done"),
    "04-ready.md": task("pending", [], "Ready"),
    "source-map-1.md": sourceMap("Spec 1", [["01-fails.md"]]),
    "source-map-2.md": sourceMap("Spec 2", [["02-runs.md"]]),
    "source-map-3.md": sourceMap("Spec 3", [["03-done.md"]]),
    "source-map-4.md": sourceMap("Spec 4", [["04-ready.md"]]),
  });

  const pi = startPi(taskProgress, { cwd });

  await pi.command();
  await eventually(() => expect(textOf(pi)).toContain("Spec 4"));

  const colored = (glyph: string) =>
    pi
      .written()
      .split("\u001b[")
      .flatMap((part) => new RegExp(`^(\\d+)m${glyph}`).exec(part)?.[1] ?? []);

  expect({ borders: colored("╭"), heavy: colored("━"), light: colored("─") }).toEqual({
    borders: ["31", "33", "32", "90"],
    heavy: ["31", "33", "32"],
    light: ["34"],
  });
});

test.for([1, 3, 5, 10])("in a terminal of %i columns every row fits", async (columns) => {
  const { cwd } = await project({
    "01-alpha.md": task("failed", [], LONG, 'failure:\n  - "gap 漢字"\n'),
  });

  const pi = startPi(taskProgress, { cwd, columns });

  await pi.command();
  await eventually(() => expect(pi.overlays[0]?.getBounds()?.height).toBeGreaterThan(1));
  expect(pi.screen().filter((row) => visibleWidth(row) > columns)).toEqual([]);
});

test("the panel names its keys while it has the keyboard", async () => {
  const { cwd } = await project({});
  const pi = startPi(taskProgress, { cwd, columns: 48 });

  await pi.command();
  const focused = pi.screen()[0];
  pi.type("\x1b");
  expect([focused, pi.screen()[0]]).toEqual([
    "Task progress    ↑↓ enter · esc editor · q close",
    "Task progress",
  ]);
});
