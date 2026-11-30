// A session with a fake task folder: the engine's file reads, listings and
// progress writes answer from an in-memory folder that a test can change,
// slow down or make fail.

import type { Engine } from "claude-code/testing";
import type { On } from "claude-code";

import { TASK_FOLDER } from "../../hooks/progress/task-folder";

export const CWD = "/work";
export const FOLDER = `${CWD}/${TASK_FOLDER}`;

export const PANE = {
  plugin: "task-executor",
  component: "Pane",
  requestId: "task-progress",
  props: {
    title: "Task progress",
    isFocused: false,
    bodyColumns: 60,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
  surface: "terminal",
} as const;

export const PROGRESS = { plugin: "task-executor", key: "progress" } as const;

export type Files = Map<string, string>;

export const MAX_READ = 4 * 1024 * 1024;
export const utf8 = new TextEncoder();

// The host has `Promise.withResolvers`, which the generated TypeScript lib predates.
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => (resolve = settle));
  return { promise, resolve };
}

// The host has `Uint8Array.prototype.toBase64`, which the generated TypeScript lib predates.
function toBase64(bytes: Uint8Array): string {
  return (bytes as unknown as { toBase64(): string }).toBase64();
}

export function fakeFolder(on: On, files: Files | undefined) {
  const state = {
    files,
    cwd: CWD,
    refusesList: false,
    refusesExists: false,
    unreadable: new Set<string>(),
    reads: [] as string[],
    keepsMtime: false,
    pause(name: string) {
      const { promise: reached, resolve: reach } = deferred();
      const { promise: released, resolve: release } = deferred();
      paused.set(name, { reach, released });
      return { reached, release };
    },
  };
  const paused = new Map<string, { reach: () => void; released: Promise<void> }>();
  const stamps = new Map<string, { text: string; mtimeMs: number }>();
  let clock = 0;
  const mtimeOf = (name: string, text: string) => {
    const stamp = stamps.get(name);
    if (stamp !== undefined && (stamp.text === text || state.keepsMtime)) return stamp.mtimeMs;
    stamps.set(name, { text, mtimeMs: ++clock });
    return clock;
  };
  on("session.cwd", () => ({ value: state.cwd }));
  on("session.root", () => ({ value: CWD }));
  on("fs.list", (_, e) => {
    if (e.path !== FOLDER || state.files === undefined) {
      throw new Error(`ENOENT: ${e.path}`);
    }
    if (state.refusesList) throw new Error(`EACCES: ${e.path}`);
    return {
      value: [...state.files.keys()].map((name) => ({
        name,
        kind: "file" as const,
        size: utf8.encode(state.files!.get(name)!).length,
        mtimeMs: mtimeOf(name, state.files!.get(name)!),
        isLink: false,
      })),
    };
  });
  on("fs.exists", (_, e) => {
    if (state.refusesExists) throw new Error(`EACCES: ${e.path}`);
    return { value: e.path === FOLDER && state.files !== undefined };
  });
  on("fs.read", async (_, e) => {
    state.reads.push(e.path);
    const name = e.path.slice(FOLDER.length + 1);
    const pause = paused.get(name);
    if (pause !== undefined) {
      paused.delete(name);
      pause.reach();
      await pause.released;
    }
    const text = e.path.startsWith(`${FOLDER}/`) ? state.files?.get(name) : undefined;
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`);
    if (state.unreadable.has(name)) throw new Error(`EACCES: ${e.path}`);
    const bytes = utf8.encode(text);
    const offset = e.offset ?? 0;
    if (e.length === undefined && bytes.length - offset > MAX_READ) {
      throw new Error(`EFBIG: ${e.path}`);
    }
    const range = bytes.slice(offset, e.length === undefined ? undefined : offset + e.length);
    return {
      value: e.as === "bytes" ? { base64: toBase64(range) } : new TextDecoder().decode(range),
    };
  });
  return state;
}

export function progressWrites(on: On) {
  let held: { reach: () => void; released: Promise<void>; land: () => void } | undefined;
  let refusals = 0;
  on("state.set", PROGRESS, async (_, e, next) => {
    if (refusals > 0) {
      refusals -= 1;
      return { deny: "simulated transient refusal" };
    }
    const hold = held;
    held = undefined;
    if (hold === undefined) return next(e);
    hold.reach();
    await hold.released;
    const stored = await next(e);
    hold.land();
    return stored;
  });
  return {
    pause() {
      const { promise: reached, resolve: reach } = deferred();
      const { promise: released, resolve: release } = deferred();
      const { promise: landed, resolve: land } = deferred();
      held = { reach, released, land };
      return { reached, landed, release };
    },
    refuse(count: number) {
      refusals = count;
    },
    get refusals() {
      return refusals;
    },
  };
}

export function runCommand($: Engine) {
  return $.command.run({
    command: "task-progress",
    args: "",
    origin: { kind: "composer" },
    presentation: { isFullscreen: true, columns: 160 },
  });
}

export async function start($: Engine, on: On) {
  on("command.register", () => ({ value: { command: "task-progress" } }));
  const opened: string[] = [];
  on("ui.open", (_, e) => {
    opened.push(e.id);
    return { value: { isPlaced: true } };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  await $.session.start({ cwd: CWD, surface: "terminal", isInteractive: true });
  return opened;
}
