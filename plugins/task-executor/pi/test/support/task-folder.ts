import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

import { TASK_FOLDER } from "../../../hooks/progress/task-folder.ts";
import { task } from "../../../tests/support/task-files.ts";

export const RUNNING_ALPHA = { "01-alpha.md": task("running", [], "Alpha") };

// A new project whose task folder holds these files, or no task folder without them.
export async function project(files?: Record<string, string>) {
  const cwd = await mkdtemp(join(tmpdir(), "task-progress-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const folder = join(cwd, TASK_FOLDER);

  const write = (name: string, content: string) => writeFile(join(folder, name), content);

  if (files !== undefined) {
    await mkdir(folder, { recursive: true });
    await Promise.all(Object.entries(files).map(([name, content]) => write(name, content)));
  }

  return { cwd, folder, write };
}
