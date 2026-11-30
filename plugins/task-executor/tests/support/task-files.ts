// Task file and source map texts in the formats to-agent-tasks writes.

export function task(state: string, depends: string[] = [], title?: string, extra = "") {
  const dependsOn =
    depends.length === 0
      ? "depends_on: []"
      : `depends_on:\n${depends.map((d) => `  - ${d}`).join("\n")}`;
  const heading = title === undefined ? "" : `# ${title}\n`;
  return `---\n${dependsOn}\nstate: ${state}\n${extra}---\n\n${heading}\nBody.\n`;
}

export function sourceMap(title: string, rows: string[][]) {
  const body = rows.map(
    (tasks) => `| REQ | implementation | ${tasks.map((t) => `\`${t}\``).join(", ")} |  |`,
  );
  return [
    `# Source map: ${title}`,
    "",
    "| Source item | Disposition | Tasks | Note |",
    "| --- | --- | --- | --- |",
    ...body,
    "",
  ].join("\n");
}

export const raw = (depends: string, state: string, title?: string) =>
  `---\ndepends_on: ${depends}\nstate: ${state}\n---\n\n${title === undefined ? "" : `# ${title}\n`}`;
