import Database from "better-sqlite3";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { calculateFileChecksum } from "../utils/file_checksum";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const manifest = z.object({
  timestamp: z.string().datetime(),
  files: z.object({ settings: z.literal(true), database: z.literal(true) }),
  checksums: z.object({ settings: digest, database: digest }),
});
type Manifest = z.infer<typeof manifest>;

async function metadata(root: string, dir: string) {
  if (
    dirname(resolve(dir)) !== resolve(root) ||
    !(await lstat(root)).isDirectory() ||
    !(await lstat(dir)).isDirectory()
  )
    throw Error("Choose a backup folder directly under backups.");
  const file = join(dir, "backup.json");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 65536) throw Error("Invalid metadata");
  return manifest.parse(JSON.parse(await readFile(file, "utf8")));
}
async function stage(
  source: string,
  target: string,
  expected: string,
  limit: number,
) {
  const stat = await lstat(source);
  if (!stat.isFile() || stat.size > limit || stat.size === 0)
    throw Error("Unsupported file");
  await copyFile(source, target, constants.COPYFILE_EXCL);
  await chmod(target, 0o600);
  if ((await calculateFileChecksum(target)) !== expected)
    throw Error("Checksum mismatch");
}
function count(db: Database.Database, table: "apps" | "chats" | "messages") {
  const exists = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(table);
  if (!exists) throw Error("Missing application table");
  return db
    .prepare("SELECT count(*) FROM " + table)
    .pluck()
    .get() as number;
}

// Never use the source or live database as a SQLite connection. Only expose
// a completed, standalone pair after verification and explicit confirmation.
export async function recoverCopy(
  userData: string,
  selected: string,
  confirm: (info: {
    timestamp: string;
    apps: number;
    chats: number;
    messages: number;
  }) => Promise<boolean>,
) {
  const root = join(userData, "backups");
  const info: Manifest = await metadata(root, selected);
  const container = await mkdtemp(join(userData, "dyad-recovery-"));
  const stageDir = join(container, "incomplete");
  const result = join(container, "restored");
  let published = false;
  try {
    await chmod(container, 0o700);
    await mkdir(stageDir, { mode: 0o700 });
    const settings = join(stageDir, "user-settings.json"),
      database = join(stageDir, "sqlite.db");
    await stage(
      join(selected, "user-settings.json"),
      settings,
      info.checksums.settings,
      16 * 1024 * 1024,
    );
    const json: unknown = JSON.parse(await readFile(settings, "utf8"));
    if (!json || typeof json !== "object" || Array.isArray(json))
      throw Error("Invalid settings");
    await stage(
      join(selected, "sqlite.db"),
      database,
      info.checksums.database,
      Number.MAX_SAFE_INTEGER,
    );
    const db = new Database(database, { readonly: true, fileMustExist: true });
    let summary;
    try {
      db.pragma("trusted_schema = OFF");
      if (db.pragma("integrity_check(1)", { simple: true }) !== "ok")
        throw Error("Integrity check failed");
      summary = {
        timestamp: info.timestamp,
        apps: count(db, "apps"),
        chats: count(db, "chats"),
        messages: count(db, "messages"),
      };
    } finally {
      db.close();
    }
    if (!(await confirm(summary))) return null;
    if (
      (await calculateFileChecksum(database)) !== info.checksums.database ||
      (await calculateFileChecksum(settings)) !== info.checksums.settings
    )
      throw Error("Staged copy changed");
    await rename(stageDir, result);
    published = true;
    return result;
  } finally {
    if (!published) await rm(container, { recursive: true, force: true });
  }
}

export async function offlineRecovery(
  userData: string,
  dialog: Electron.Dialog,
) {
  const choice = await dialog.showMessageBox({
    type: "question",
    message: "Offline recovery",
    detail:
      "Choose a separate-copy operation. Only restore trusted backups. No project is started.",
    buttons: [
      "Cancel",
      "Restore settings and database",
      "Back up workspace with projects",
      "Restore workspace with projects",
      "Create encrypted workspace backup",
      "Restore encrypted workspace backup",
    ],
    defaultId: 0,
    cancelId: 0,
  });
  if ([2, 3, 4, 5].includes(choice.response)) {
    const { workspaceDialog } = await import("./workspace_recovery");
    try {
      await workspaceDialog(
        userData,
        dialog,
        choice.response === 3 || choice.response === 5,
        choice.response >= 4,
      );
    } catch {
      dialog.showErrorBox(
        "Workspace recovery stopped",
        "Check free space, registered folders, backup and separate key if encrypted. Linked worktrees, symbolic links, unsupported paths or changing files prevent a complete copy. The active profile was not replaced.",
      );
    }
    return;
  }
  if (choice.response !== 1) return;
  const root = join(userData, "backups");
  const selection = await dialog.showOpenDialog({
    title: "Choose a Dyad backup folder containing settings and database",
    properties: ["openDirectory"],
    defaultPath: root,
  });
  if (selection.canceled || selection.filePaths.length !== 1) return;
  const result = await recoverCopy(
    userData,
    selection.filePaths[0],
    async (info) => {
      const answer = await dialog.showMessageBox({
        type: "warning",
        buttons: ["Cancel", "Restore a separate copy"],
        defaultId: 0,
        cancelId: 0,
        message:
          "Restore a verified local copy from " +
          new Date(info.timestamp).toLocaleString() +
          "?",
        detail:
          info.apps +
          " apps, " +
          info.chats +
          " chats, " +
          info.messages +
          " messages. This makes a separate copy of the settings and database, including potentially sensitive data. Only use your own trusted backup. Current data and project folders stay untouched. Restored settings are not activated.",
      });
      return answer.response === 1;
    },
  );
  if (result)
    await dialog.showMessageBox({
      type: "info",
      message: "Recovery copy created",
      detail:
        result +
        "\n\nKeep these files private. The next normal launch still uses your original data. Project files and external services are separate.",
    });
}
