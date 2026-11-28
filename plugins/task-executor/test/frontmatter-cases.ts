// Task frontmatter examples and the marker each shows in the pane; `invalid`
// marks a frontmatter the to-agent-tasks validator rejects.
// check_frontmatter_cases.py reads the JSON in the template below and checks
// every case against the validator, so keep it plain JSON.
type FileCase = { name: string; text: string; marker: string; title: string };

type FrontmatterCase = { name: string; frontmatter: string[]; marker: string };

export const FRONTMATTER_CASES: FrontmatterCase[] = JSON.parse(String.raw`[
  {"name": "block-list", "frontmatter": ["---", "depends_on:", "  - 00-root.md", "state: done", "---"], "marker": "done"},
  {"name": "block-list-in-column-one", "frontmatter": ["---", "depends_on:", "- 00-root.md", "state: done", "---"], "marker": "done"},
  {"name": "inline-list", "frontmatter": ["---", "depends_on: [00-root.md, \"01-base.md\", '02-other.md']", "state: done", "---"], "marker": "done"},
  {"name": "empty-inline-list", "frontmatter": ["---", "depends_on: []", "state: done", "---"], "marker": "done"},
  {"name": "double-quoted-state", "frontmatter": ["---", "depends_on: []", "state: \"done\"", "---"], "marker": "done"},
  {"name": "single-quoted-state", "frontmatter": ["---", "depends_on: []", "state: 'running'", "---"], "marker": "running"},
  {"name": "failed-with-escaped-item", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "  - \"Says \\\"no\\\" at C:\\\\tmp\"", "---"], "marker": "failed"},
  {"name": "blank-line-between-keys", "frontmatter": ["---", "depends_on: []", "", "state: done", "---"], "marker": "done"},
  {"name": "nested-bracket", "frontmatter": ["---", "depends_on: [[x]", "state: done", "---"], "marker": "invalid"},
  {"name": "unclosed-bracket", "frontmatter": ["---", "depends_on: [", "state: done", "---"], "marker": "invalid"},
  {"name": "scalar-depends-on", "frontmatter": ["---", "depends_on: 00-root.md", "state: done", "---"], "marker": "invalid"},
  {"name": "unclosed-quote-inline", "frontmatter": ["---", "depends_on: [\"unfinished]", "state: done", "---"], "marker": "invalid"},
  {"name": "unclosed-quote-block", "frontmatter": ["---", "depends_on:", "  - \"unfinished", "state: done", "---"], "marker": "invalid"},
  {"name": "empty-inline-entry", "frontmatter": ["---", "depends_on: [00-root.md, ]", "state: done", "---"], "marker": "invalid"},
  {"name": "path-entry", "frontmatter": ["---", "depends_on: [sub/00-root.md]", "state: done", "---"], "marker": "invalid"},
  {"name": "not-a-task-name", "frontmatter": ["---", "depends_on: [notes.md]", "state: done", "---"], "marker": "invalid"},
  {"name": "repeated-entry", "frontmatter": ["---", "depends_on: [00-root.md, 00-root.md]", "state: done", "---"], "marker": "invalid"},
  {"name": "depends-on-without-items", "frontmatter": ["---", "depends_on:", "state: done", "---"], "marker": "invalid"},
  {"name": "uneven-item-indent", "frontmatter": ["---", "depends_on:", "  - 00-root.md", "    - 01-base.md", "state: done", "---"], "marker": "invalid"},
  {"name": "tab-item-indent", "frontmatter": ["---", "depends_on:", "\t- 00-root.md", "state: done", "---"], "marker": "invalid"},
  {"name": "repeated-key", "frontmatter": ["---", "depends_on: []", "state: pending", "state: done", "---"], "marker": "invalid"},
  {"name": "unknown-key", "frontmatter": ["---", "depends_on: []", "state: done", "title: Extra", "---"], "marker": "invalid"},
  {"name": "unknown-key-with-list", "frontmatter": ["---", "depends_on: []", "state: done", "notes: []", "---"], "marker": "invalid"},
  {"name": "depends-on-value-and-items", "frontmatter": ["---", "depends_on: 00-root.md", "  - 01-base.md", "state: done", "---"], "marker": "invalid"},
  {"name": "failure-value-and-items", "frontmatter": ["---", "depends_on: []", "state: failed", "failure: gap", "  - \"gap\"", "---"], "marker": "invalid"},
  {"name": "comment-line", "frontmatter": ["---", "# a YAML comment", "depends_on: []", "state: done", "---"], "marker": "invalid"},
  {"name": "indented-key", "frontmatter": ["---", "depends_on: []", "  state: done", "---"], "marker": "invalid"},
  {"name": "no-space-after-colon", "frontmatter": ["---", "depends_on: []", "state:done", "---"], "marker": "invalid"},
  {"name": "unknown-state", "frontmatter": ["---", "depends_on: []", "state: blocked", "---"], "marker": "invalid"},
  {"name": "missing-state", "frontmatter": ["---", "depends_on: []", "---"], "marker": "invalid"},
  {"name": "missing-depends-on", "frontmatter": ["---", "state: done", "---"], "marker": "invalid"},
  {"name": "unclosed-frontmatter", "frontmatter": ["---", "depends_on: []", "state: done"], "marker": "invalid"},
  {"name": "no-frontmatter", "frontmatter": [], "marker": "invalid"},
  {"name": "keys-without-fence", "frontmatter": ["depends_on: []", "state: done"], "marker": "invalid"},
  {"name": "mismatched-quote-state", "frontmatter": ["---", "depends_on: []", "state: \"done'", "---"], "marker": "invalid"},
  {"name": "stray-item-under-scalar", "frontmatter": ["---", "depends_on: []", "state: done", "  - stray: [", "---"], "marker": "invalid"},
  {"name": "line-without-colon", "frontmatter": ["---", "depends_on: []", "state: done", "not a key", "---"], "marker": "invalid"},
  {"name": "failed-without-failure", "frontmatter": ["---", "depends_on: []", "state: failed", "---"], "marker": "invalid"},
  {"name": "failure-on-done-task", "frontmatter": ["---", "depends_on: []", "state: done", "failure:", "  - \"gap\"", "---"], "marker": "invalid"},
  {"name": "failure-unclosed-quote", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "  - \"gap", "---"], "marker": "invalid"},
  {"name": "failure-unquoted-item", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "  - gap", "---"], "marker": "invalid"},
  {"name": "failure-unknown-escape", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "  - \"a \\n b\"", "---"], "marker": "invalid"},
  {"name": "failure-blank-item", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "  - \"  \"", "---"], "marker": "invalid"},
  {"name": "failure-deeper-indent", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "   - \"gap\"", "---"], "marker": "invalid"},
  {"name": "failure-inline-list", "frontmatter": ["---", "depends_on: []", "state: failed", "failure: [\"gap\"]", "---"], "marker": "invalid"},
  {"name": "failure-empty-list", "frontmatter": ["---", "depends_on: []", "state: failed", "failure: []", "---"], "marker": "invalid"},
  {"name": "failure-without-items", "frontmatter": ["---", "depends_on: []", "state: failed", "failure:", "---"], "marker": "invalid"}
]`);

// Whole task files, whose bytes become lines as the validator splits them.
export const FILE_CASES: FileCase[] = JSON.parse(String.raw`[
  {"name": "lf", "text": "---\ndepends_on: []\nstate: done\n---\n\n# Line title\n", "marker": "done", "title": "Line title"},
  {"name": "crlf", "text": "---\r\ndepends_on: []\r\nstate: done\r\n---\r\n\r\n# Line title\r\n", "marker": "done", "title": "Line title"},
  {"name": "cr", "text": "---\rdepends_on: []\rstate: done\r---\r\r# Line title\r", "marker": "done", "title": "Line title"}
]`);
