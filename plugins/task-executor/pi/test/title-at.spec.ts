import { expect, test } from "vitest";

import { cardLayout, titleAt } from "../title-at.ts";

// Cards of a top border, a title of the given rows, a tape, and a bottom border, one after the
// other.
function stacked(titleRows: number[]) {
  return cardLayout(
    titleRows.map((rows, at) => ({
      key: `group-${at}`,
      lines: Array.from({ length: rows + 3 }, () => ""),
      titleRows: rows,
      color: "muted" as const,
    })),
  );
}

const closed = (count: number) => stacked(Array.from({ length: count }, () => 1));

// The rows of a list of 19 rows that show a title.
const titleRows = (cards: ReturnType<typeof stacked>, top: number) =>
  Object.fromEntries(
    Array.from({ length: 19 }, (_, at) => [at + 1, titleAt(cards, top, at + 1)]).filter(
      ([, key]) => key !== undefined,
    ),
  );

// A list of 19 rows at the end of 4 × count lines starts on line 4 × count - 19, the title of the
// fifth card from the end, so it shows the titles of the last five cards, on rows 1, 5, 9, 13, and
// 17.
test.for([40, 400])("at the end of %i closed cards the shown titles are found", (count) => {
  expect(titleRows(closed(count), count * 4 - 19)).toEqual({
    1: `group-${count - 5}`,
    5: `group-${count - 4}`,
    9: `group-${count - 3}`,
    13: `group-${count - 2}`,
    17: `group-${count - 1}`,
  });
});

// From line 0 a list of 19 rows shows the cards that start on lines 0, 4, 8, 12, and 16, whose
// titles are on lines 1, 5, 9, 13, and 17, which are rows 2, 6, 10, 14, and 18.
test("at the start of the cards the shown titles are found", () => {
  expect(titleRows(closed(40), 0)).toEqual({
    2: "group-0",
    6: "group-1",
    10: "group-2",
    14: "group-3",
    18: "group-4",
  });
});

// A title of 30 rows takes lines 1 onwards, so a list of 19 rows from line 0 shows its lines 1 to
// 18 on rows 2 to 19.
test("a title taller than the list is found on every row that the list shows", () => {
  expect(Object.keys(titleRows(stacked([30]), 0)).map(Number)).toEqual(
    Array.from({ length: 18 }, (_, at) => at + 2),
  );
});

// A title of 3 rows takes lines 1 to 3, so a list from line 2 shows its last two lines on rows 1
// and 2, and the next card's title on line 7, which is row 6.
test("a title that starts above the list is found from the list's first row", () => {
  expect(titleRows(stacked([3, 1]), 2)).toEqual({ 1: "group-0", 2: "group-0", 6: "group-1" });
});

test("the panel's own title row and an empty list show no group title", () => {
  expect([titleAt(closed(3), 0, 0), titleAt(stacked([]), 0, 1)]).toEqual([undefined, undefined]);
});
