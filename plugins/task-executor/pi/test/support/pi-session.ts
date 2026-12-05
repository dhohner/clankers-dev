// A Pi session around the extension: Pi's own terminal renderer with a chat above a docked editor,
// as in Pi 1.7.0, over a terminal whose screen a test reads.

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  Theme,
  ThemeColor,
} from "@earendil-works/pi-coding-agent";
import {
  Editor,
  ScrollView,
  Text,
  TuiAltScreen,
  TuiMainScreen,
  VStack,
  getKeybindings,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import type { OverlayHandle, TUI, Terminal } from "@earendil-works/pi-tui";
import { onTestFinished, vi } from "vitest";

type Command = Parameters<ExtensionAPI["registerCommand"]>[1];

type Handler = (event: { type: string }, ctx: ExtensionContext) => void | Promise<void>;

type Factory = Parameters<ExtensionContext["ui"]["custom"]>[0];

type Host = { theme: Theme; keybindings: Parameters<Factory>[2] };

type Options = {
  cwd: string;
  mode?: ExtensionContext["mode"];
  tuiMode?: TUI["mode"];
  columns?: number;
  rows?: number;
};

export function startPi(install: (pi: ExtensionAPI) => void, options: Options) {
  const { cwd, mode = "tui", tuiMode = "fullscreen", columns = 100, rows = 40 } = options;
  const terminal = new FakeTerminal(columns, rows);
  const { tui, editor } = mountChat(terminal, tuiMode);
  const overlays: OverlayHandle[] = [];
  const handlers: [string, Handler][] = [];
  const commands = new Map<string, Command>();

  const api: Pick<ExtensionAPI, "registerCommand"> & {
    on: (type: string, handler: Handler) => () => void;
  } = {
    on: (type, handler) => {
      handlers.push([type, handler]);

      return () => {};
    },
    registerCommand: (name, command) => void commands.set(name, command),
  };

  // SAFETY: The extension registers only event handlers and a command.
  install(api as ExtensionAPI);

  const context: Pick<ExtensionContext, "mode" | "cwd"> & {
    ui: Pick<ExtensionContext["ui"], "custom">;
  } = {
    mode,
    cwd,
    ui: { custom: customOverlay(tui, overlays) },
  };

  // SAFETY: The extension reads only these context members.
  const ctx = context as ExtensionCommandContext;

  // Pi shows an overlay a moment after a handler asks for it.
  const emit = async (type: string) => {
    for (const [name, handler] of handlers) {
      if (name === type) await handler({ type }, ctx);
    }

    await new Promise(setImmediate);
  };

  onTestFinished(async () => {
    await emit("session_shutdown");
    tui.stop();
  });

  return {
    tui,
    editor,
    overlays,
    emit,
    command: async () => {
      const command = commands.get("task-progress");

      if (command === undefined) throw new Error("/task-progress is not registered");
      await command.handler("", ctx);
      await new Promise(setImmediate);
    },
    type: (data: string) => terminal.input(data),
    resize: (width: number) => {
      terminal.columns = width;
      tui.requestRender();
    },
    // Every byte written since screen() last began: the frame it drew, then any later renders.
    written: () => terminal.written.join(""),
    // The terminal's rows as plain text, without trailing spaces.
    screen: () => {
      terminal.written.length = 0;
      tui.renderNow(true);

      return rowsOf(terminal.written.join(""), rows);
    },
  };
}

// The chat above the editor and the footer, which fullscreen mode docks as Pi 1.7.0 does.
function mountChat(terminal: Terminal, mode: TUI["mode"]) {
  const tui = mode === "fullscreen" ? new TuiAltScreen(terminal) : new TuiMainScreen(terminal);

  const editor = new Editor(tui, {
    borderColor: plain,
    selectList: {
      selectedPrefix: plain,
      selectedText: plain,
      description: plain,
      scrollInfo: plain,
      noMatch: plain,
    },
  });

  const chat = new Text("chat", 0, 0);
  const footer = new Text("footer", 0, 0);

  for (const child of [chat, editor, footer]) tui.addChild(child);

  if (tui instanceof TuiAltScreen) {
    const transcript = new ScrollView(chat, { follow: "end", primary: true });

    tui.setLayoutRoot(
      new VStack([
        { component: transcript, basis: 0, grow: 1, minSize: 1 },
        { component: new VStack([editor, footer]), minSize: 1 },
      ]),
    );
  }

  tui.setFocus(editor);
  tui.start();

  return { tui, editor };
}

// Follows showExtensionCustom() of Pi 1.7.0's interactive mode for an overlay.
function customOverlay(tui: TUI, overlays: OverlayHandle[]): ExtensionContext["ui"]["custom"] {
  return (factory, options) =>
    new Promise((resolve, reject) => {
      let close = ignore;

      const show = async () => {
        // SAFETY: The panel ignores the keybindings and uses only the theme members that `theme` checks.
        const host = { theme, keybindings: getKeybindings() } as Host;

        const component = await factory(tui, host.theme, host.keybindings, (result) => {
          close();
          resolve(result);
        });

        const given = options?.overlayOptions;

        const handle = tui.showOverlay(
          component,
          given instanceof Object && "call" in given ? given() : given,
        );

        close = () => {
          handle.hide();
          overlays.splice(overlays.indexOf(handle), 1);
          component.dispose?.();
        };

        overlays.push(handle);
        options?.onHandle?.(handle);
      };

      show().catch(reject);
    });
}

export const textOf = (pi: { screen: () => string[] }) => pi.screen().join("\n");

// Holds the clock of the timed scans, which a test then moves by itself.
export function holdScanClock() {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => void vi.useRealTimers());
}

const plain = (text: string) => text;

// The color code of each theme token that the panel uses.
const CODES = new Map<ThemeColor, number>([
  ["success", 32],
  ["warning", 33],
  ["error", 31],
  ["accent", 34],
  ["muted", 90],
  ["dim", 37],
]);

const theme: Pick<Theme, "fg" | "bold"> = {
  fg: (token, text) => `\u001b[${CODES.get(token)}m${text}\u001b[39m`,
  bold: plain,
};

// Each row of a forced fullscreen frame follows a cursor move to the row and a line clear.
function rowsOf(written: string, rows: number): string[] {
  const screen = Array<string>(rows).fill("");

  // oxlint-disable-next-line no-control-regex -- Cursor moves are escape sequences.
  const cursorMove = /\u001b\[\d+;\d+H$/;

  for (const [row, text] of written.split("\u001b[2K").slice(1).entries()) {
    const line = text.split("\u001b[?")[0]?.replace(cursorMove, "") ?? "";
    screen[row] = stripTerminalSequences(line).trimEnd();
  }

  return screen;
}

const ignore = () => {};

class FakeTerminal implements Terminal {
  readonly written: string[] = [];
  readonly kittyProtocolActive = false;
  input: (data: string) => void = ignore;
  readonly stop = ignore;
  readonly moveBy = ignore;
  readonly hideCursor = ignore;
  readonly showCursor = ignore;
  readonly clearLine = ignore;
  readonly clearFromCursor = ignore;
  readonly clearScreen = ignore;
  readonly setTitle = ignore;
  readonly setProgress = ignore;
  readonly setProgramStatus = ignore;

  constructor(
    public columns: number,
    readonly rows: number,
  ) {}

  start(onInput: (data: string) => void): void {
    this.input = onInput;
  }

  drainInput(): Promise<void> {
    return Promise.resolve();
  }

  write(data: string): void {
    this.written.push(data);
  }
}
