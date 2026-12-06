// Readers of the drawn pane tree: cards, their header, tape and rows, as text.

import { MARKS } from "../../hooks/pane/marks";

export async function headers(ui: { drawn: () => Promise<unknown> }) {
  return (await cards(ui)).map(headerOf);
}

export async function texts(ui: {
  findAll: (q: { type: string }) => Promise<{ text?: string }[]>;
}) {
  return (await ui.findAll({ type: "Text" })).map((t) => t.text ?? "");
}

const GLYPHS: Record<string, string> = Object.fromEntries(
  Object.entries(MARKS).map(([marker, { glyph }]) => [glyph, marker]),
);

const MARKER = new RegExp(`\\b(${Object.keys(MARKS).join("|")})\\b`);

const markerIn = (row = "") => MARKER.exec(row)?.[1];

export const markerOf = (rows: string[], title: string) =>
  markerIn(rows.find((row) => row.endsWith(title)));

export type Node = { props?: Record<string, unknown>; children?: unknown[] };

// The no-tasks message draws a lone Text whose only child is a string: no card.
export async function cards(ui: { drawn: () => Promise<unknown> }) {
  return (((await ui.drawn()) as Node).children ?? []).filter(
    (child): child is Node => typeof child === "object" && child !== null,
  );
}

const isTape = (node: Node) => String(node.props?.key).startsWith("tape:");

export const words = (node: unknown): string =>
  typeof node === "string" ? node : ((node as Node).children ?? []).map(words).join("");

export const linesOf = (card: Node) =>
  ((card.children ?? []) as Node[]).filter((child) => !isTape(child));

export const tapePartsOf = (card: Node) =>
  (((card.children ?? []) as Node[]).find(isTape)?.children ?? []) as Node[];
export const countOf = (card: Node) => tapePartsOf(card)[1];

function headerOf(card: Node): string {
  const [header] = linesOf(card);
  return `${words(header).replace(/\u00a0[▾▸]$/, "")} ${words(countOf(card))}`;
}

export async function rowsByGroup(ui: { drawn: () => Promise<unknown> }) {
  const named = (row: string) => {
    const glyph = [...row][0] ?? "";
    return glyph in GLYPHS ? `${GLYPHS[glyph]} ${row.slice(glyph.length)}` : row;
  };
  const groups: Record<string, string[]> = {};
  for (const box of await cards(ui)) {
    const [, ...rows] = linesOf(box);
    groups[headerOf(box)] = rows.map((row) => named(words(row)));
  }
  return groups;
}

export async function firstGroupRows(ui: { drawn: () => Promise<unknown> }) {
  return Object.values(await rowsByGroup(ui))[0] ?? [];
}
