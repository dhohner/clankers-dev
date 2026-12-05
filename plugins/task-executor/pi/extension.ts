import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { TASK_FOLDER } from "../hooks/progress/task-folder";
import { TaskPanel } from "./panel";
import type { FocusTui } from "./panel";
import { readTaskFolder } from "./read-task-folder";

const COLUMNS = 48;

export default function taskProgress(pi: ExtensionAPI): void {
  installTaskProgress(pi);
}

export function installTaskProgress(pi: ExtensionAPI, read = readTaskFolder): void {
  let panel: TaskPanel | undefined;

  function open(ctx: ExtensionContext): void {
    const folder = join(ctx.cwd, TASK_FOLDER);
    // The promise settles only when the panel closes.
    void ctx.ui.custom<void>(
      (tui, theme, _keybindings, done) => {
        panel = new TaskPanel(
          // SAFETY: Pi passes one of its renderers, and FocusTui only adds a method that both have.
          tui as FocusTui,
          theme,
          () => read(folder),
          () => {
            panel = undefined;
            done();
          },
        );
        void panel.scan();

        return panel;
      },
      {
        overlay: true,
        // A capturing overlay would take the keyboard back whenever another overlay closes.
        overlayOptions: { anchor: "top-right", width: COLUMNS, nonCapturing: true },
        onHandle: (handle) => panel?.show(handle),
      },
    );
  }

  pi.on("session_shutdown", () => panel?.dispose());

  pi.registerCommand("task-progress", {
    description: `Show the agent tasks in ${TASK_FOLDER}/ and their states in a panel`,
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return;

      if (panel === undefined) {
        open(ctx);

        return;
      }

      panel.takeKeyboard();
      void panel.scan();
    },
  });
}
