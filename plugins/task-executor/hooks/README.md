# Task progress pane: code layout

The pane is a Claude Code hooks module, which `claude.json` names.
It lists `action-items/agent-tasks/`, reads the task files and source maps, stores the result in session state, and draws it.

## Folders

| Path                  | Holds                                                                                | Side effects                                |
| --------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------- |
| `register.tsx`        | The hooks: session start, `/task-progress`, and the pane's render.                   | Calls the parts below.                      |
| `progress/`           | Parsing and grouping: file texts in, `TaskProgress` out.                             | None.                                       |
| `scanner/`            | Folder listing, chunked file reads, scan timing, and the order of overlapping scans. | Reads files and writes the stored progress. |
| `state.ts`            | The two session values and every read and write of them.                             | Session state.                              |
| `pane/`               | The pane's components, the style of each task marker, and the tape's measures.       | None.                                       |
| `../types/index.d.ts` | The types of the stored values, declared for `claude plugin validate`.               | None.                                       |

Data flows one way: `scanner/` reads files, `progress/` builds groups from their text, `state.ts` stores them, and `pane/` draws what is stored.
Besides `register.tsx`, only `scanner/` and `state.ts` use the engine's `$`, and `progress/` and `pane/` take plain values.

## Where a change goes

- A new frontmatter key or rule goes in `progress/frontmatter.ts`, with a case in `tests/frontmatter-cases.ts` that `tests/check_frontmatter_cases.py` checks against the to-agent-tasks validator.
- A new task marker needs `TaskMarker` in `types/index.d.ts`, a rule in `progress/build-progress.ts`, and a style in `pane/marks.ts`.
- A change to a stored value's type needs a new `shape` tag in `state.ts`.
- A change to the scan interval or the staleness bound goes in `scanner/timing.ts`.

## Engine rules the layout follows

`claude plugin validate` reads the module's source without running it, so the code keeps to these rules:

- `$` is passed only to plain functions, never to methods, so the scanner is functions over a `Scanner` record.
- A state `read` or `update` sits in the file that declares its `atom`, so all state access stays in `state.ts`.
- Hook matchers and the command's name are written in `register.tsx` itself, or the validator cannot read them.
- No file uses `import()`, since Claude Code does not load a module that holds one.

## Checks

Run these from this plugin's folder:

```sh
claude plugin validate .
claude plugin test .
tsc -p .
```

`tsc` checks `hooks/`, `types/` and `tests/` through the tsconfig that Claude Code writes in `.claude-plugin/types/`, so Claude Code has to have loaded the plugin once first.
The tests in `tests/` drive the module through the engine with a fake folder from `tests/support/session.ts`, and read the drawn tree with `tests/support/drawn.ts`.
