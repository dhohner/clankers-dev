// A session with a fake task folder: the engine's file reads, listings and
// progress writes answer from an in-memory folder that a test can change,
// slow down or make fail.

import type { Engine } from "claude-code/testing";
import type { On, VcsWorkingCopy } from "claude-code";

import { TASK_FOLDER } from "../../hooks/progress/task-folder";

export const CWD = "/work";
export const FOLDER = `${CWD}/${TASK_FOLDER}`;
export const SUBDIRECTORY = `${CWD}/plugins/task-executor`;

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

// A pause a handler reaches, then waits at until the test releases it.
type Gate = { reach: () => void; released: Promise<void> };

function armGate(arm: (gate: Gate) => void) {
  const { promise: reached, resolve: reach } = deferred();
  const { promise: released, resolve: release } = deferred();
  arm({ reach, released });
  return { reached, release };
}

async function passGate(gate: Gate | undefined) {
  if (gate === undefined) return;
  gate.reach();
  await gate.released;
}

export function fakeFolder(on: On, files: Files | undefined) {
  const state = {
    files,
    // Where the task folder the fake serves sits.
    folder: FOLDER,
    cwd: CWD,
    root: CWD,
    // The working copy the session root is in: its own root and the repository's
    // main copy, or null outside one.
    copy: { root: CWD, mainRoot: CWD } as Pick<VcsWorkingCopy, "root" | "mainRoot"> | null,
    refusesDetect: false,
    detections: 0,
    refusesList: false,
    refusesExists: false,
    unreadable: new Set<string>(),
    reads: [] as string[],
    keepsMtime: false,
    pause(name: string) {
      return armGate((gate) => paused.set(name, gate));
    },
    // Holds the next detection's answer, as the state gave it at the call, until release.
    pauseDetect() {
      return armGate((gate) => (pausedDetect = gate));
    },
    // Holds the next session root answer, as the state gave it at the call, until release.
    pauseRoot() {
      return armGate((gate) => (pausedRoot = gate));
    },
  };
  let pausedDetect: Gate | undefined;
  let pausedRoot: Gate | undefined;
  const paused = new Map<string, Gate>();
  const stamps = new Map<string, { text: string; mtimeMs: number }>();
  let clock = 0;
  const mtimeOf = (name: string, text: string) => {
    const stamp = stamps.get(name);
    if (stamp !== undefined && (stamp.text === text || state.keepsMtime)) return stamp.mtimeMs;
    stamps.set(name, { text, mtimeMs: ++clock });
    return clock;
  };
  on("session.cwd", () => ({ value: state.cwd }));
  on("session.root", async () => {
    const value = state.root;
    const gate = pausedRoot;
    pausedRoot = undefined;
    await passGate(gate);
    return { value };
  });
  const detect = (path: string): VcsWorkingCopy | null => {
    state.detections += 1;
    if (state.refusesDetect) throw new Error(`remote session: ${path}`);
    if (state.copy === null || !path.startsWith(state.copy.root)) return null;
    return {
      vcs: "git",
      ...state.copy,
      revision: null,
      branch: null,
      defaultBranch: null,
      remote: null,
    };
  };
  on("vcs.detect", async (_, e) => {
    const gate = pausedDetect;
    pausedDetect = undefined;
    let answer: () => VcsWorkingCopy | null;
    try {
      const copy = detect(e.path);
      answer = () => copy;
    } catch (error) {
      answer = () => {
        throw error;
      };
    }
    await passGate(gate);
    return answer();
  });
  on("fs.list", (_, e) => {
    if (e.path !== state.folder || state.files === undefined) {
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
    return { value: e.path === state.folder && state.files !== undefined };
  });
  on("fs.read", async (_, e) => {
    state.reads.push(e.path);
    const name = e.path.slice(state.folder.length + 1);
    const gate = paused.get(name);
    paused.delete(name);
    await passGate(gate);
    const text = e.path.startsWith(`${state.folder}/`) ? state.files?.get(name) : undefined;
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
