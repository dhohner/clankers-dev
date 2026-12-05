import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import { isProgressFile } from "../hooks/progress/task-folder";
import type { FileText } from "../hooks/progress/task-folder";

// The text of each task file and source map by file name. A missing folder holds nothing, while a
// failed listing of a folder that still exists leaves its contents unknown, hence undefined.
export async function readTaskFolder(folder: string): Promise<Map<string, FileText> | undefined> {
  let entries;

  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return (await isMissing(folder)) ? new Map() : undefined;
  }

  const names = entries
    .filter((entry) => entry.isFile() && isProgressFile(entry.name))
    .map((entry) => entry.name);

  return new Map(
    await Promise.all(
      names.map(async (name) => [name, await readText(join(folder, name))] as const),
    ),
  );
}

async function isMissing(folder: string): Promise<boolean> {
  try {
    await stat(folder);

    return false;
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}

async function readText(path: string): Promise<FileText> {
  try {
    // Unlike Node's "utf8" encoding, TextDecoder drops a byte order mark, as in Claude Code.
    return { isRead: true, text: new TextDecoder().decode(await readFile(path)) };
  } catch {
    return { isRead: false };
  }
}
