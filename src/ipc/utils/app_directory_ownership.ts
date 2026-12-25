import fs from "node:fs/promises";
import { db } from "@/db";
import { apps } from "@/db/schema";
import { getDyadAppPath } from "@/paths/paths";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { withLock } from "./lock_utils";

// stat follows directory symlinks and junctions. Device + inode also handles
// case aliases without conflating distinct directories on case-sensitive disks.
async function directoryId(folder: string): Promise<string | null> {
  try {
    const info = await fs.stat(folder, { bigint: true });
    if (info.ino === 0n) return await fs.realpath(folder);
    return String(info.dev) + ":" + String(info.ino);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

// Serialize admission and the post-delete filesystem step on the same key.
// Recheck after waiting because another operation may have removed the folder.
export async function withUnregisteredDirectory<T>(
  folder: string,
  action: () => Promise<T>,
): Promise<T> {
  const key = await directoryId(folder);
  if (!key)
    throw new DyadError("Source folder does not exist", DyadErrorKind.NotFound);
  return withLock("app-directory:" + key, async () => {
    const registered = db.select({ path: apps.path }).from(apps).all();
    for (const row of registered) {
      if ((await directoryId(getDyadAppPath(row.path))) === key) {
        throw new DyadError(
          "Another app already uses this folder. Choose a different folder or import a copy.",
          DyadErrorKind.Conflict,
        );
      }
    }
    if ((await directoryId(folder)) !== key) {
      throw new DyadError(
        "The app folder changed. Please retry.",
        DyadErrorKind.Conflict,
      );
    }
    return action();
  });
}
