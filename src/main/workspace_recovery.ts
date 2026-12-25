import Database from "better-sqlite3";
import {
  copyFile,
  lstat,
  mkdtemp,
  readFile,
  rm,
  chmod,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, relative, parse } from "node:path";
import { z } from "zod";
import { calculateFileChecksum } from "../utils/file_checksum";
import { saveSet, restoreSet, type Review } from "./project_archive";

function inspect(db: Database.Database) {
  db.pragma("trusted_schema = OFF");
  if (db.pragma("integrity_check(1)", { simple: true }) !== "ok")
    throw Error("Unreadable profile");
  for (const table of ["apps", "chats", "messages"]) {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
        .get(table)
    )
      throw Error("Missing table");
  }
  return z
    .array(
      z.object({ id: z.number().int().positive(), path: z.string().min(1) }),
    )
    .min(1)
    .max(500)
    .parse(db.prepare("SELECT id,path FROM apps ORDER BY id").all());
}
async function settings(path: string) {
  if (
    !(await lstat(path)).isFile() ||
    (await lstat(path)).size > 16 * 1024 * 1024
  )
    throw Error("Invalid settings");
  const config = z
    .object({ customAppsFolder: z.string().nullish() })
    .parse(JSON.parse(await readFile(path, "utf8")));
  const root = config.customAppsFolder ?? join(homedir(), "dyad-apps");
  if (!isAbsolute(root)) throw Error("Invalid projects directory");
  return root;
}
export async function createWorkspace(
  userData: string,
  parent: string,
  approve: (paths: string[]) => Promise<boolean>,
  review: Review,
  locate?: (id: number, missing: string) => Promise<string | undefined>,
) {
  const dbPath = join(userData, "sqlite.db"),
    prefs = join(userData, "user-settings.json");
  if (!(await lstat(dbPath)).isFile()) throw Error("Missing database");
  const tmp = await mkdtemp(join(userData, "private-recovery-"));
  try {
    await chmod(tmp, 0o700);
    const base = await settings(prefs);
    const digest = await calculateFileChecksum(prefs);
    await copyFile(prefs, join(tmp, "user-settings.json"));
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const version = db.pragma("data_version", { simple: true });
      const apps = inspect(db);
      const projects = new Map<string, string>();
      for (const app of apps) {
        let path = resolve(base, app.path);
        if (locate) {
          try {
            await lstat(path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            const replacement = await locate(app.id, path);
            if (!replacement) return null;
            if (!isAbsolute(replacement))
              throw Error("Expected an absolute path");
            path = resolve(replacement);
          }
        }
        if (
          path === parse(path).root ||
          path === homedir() ||
          path === base ||
          path === userData ||
          (!isAbsolute(app.path) &&
            relative(base, resolve(base, app.path)).startsWith("..")) ||
          [...projects.values()].some((existing) => existing === path) ||
          (relative(path, userData).split(/[\\/]/)[0] !== ".." &&
            !isAbsolute(relative(path, userData)))
        )
          throw Error("Invalid project location");
        projects.set("app-" + app.id, path);
      }
      if (!(await approve([...projects.values()]))) return null;
      await db.backup(join(tmp, "sqlite.db"));
      projects.set("profile", tmp);
      return await saveSet(projects, parent, "private", review, async () => {
        if (
          db.pragma("data_version", { simple: true }) !== version ||
          (await calculateFileChecksum(prefs)) !== digest ||
          (await calculateFileChecksum(join(tmp, "user-settings.json"))) !==
            digest
        )
          throw Error("Profile changed during backup");
      });
    } finally {
      db.close();
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
export async function restoreWorkspace(
  folder: string,
  parent: string,
  review: Review,
) {
  return restoreSet(folder, parent, "private", review, async (stage, final) => {
    const profile = join(stage, "profile");
    await settings(join(profile, "user-settings.json"));
    const db = new Database(join(profile, "sqlite.db"), {
      fileMustExist: true,
    });
    try {
      const apps = inspect(db);
      if (
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type='trigger' AND lower(tbl_name)='apps'",
          )
          .get()
      )
        throw Error("Unsupported profile");
      const destinations = new Map<number, string>();
      for (const app of apps) {
        const dir = "app-" + app.id;
        if (!(await lstat(join(stage, dir))).isDirectory())
          throw Error("Missing project");
        destinations.set(app.id, join(final, dir));
      }
      // Only update the extracted profile. No registration, queued work, connector
      // setup or launch is performed against the active user data directory.
      const update = db.prepare("UPDATE apps SET path=? WHERE id=?");
      db.transaction(() => {
        for (const [id, path] of destinations)
          if (update.run(path, id).changes !== 1)
            throw Error("App mapping failed");
      })();
      inspect(db);
    } finally {
      db.close();
    }
  });
}
export async function workspaceDialog(
  userData: string,
  dialog: Electron.Dialog,
  restore: boolean,
) {
  async function pick(title: string) {
    const result = await dialog.showOpenDialog({
      title,
      properties: ["openDirectory"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  }
  async function confirm(message: string, detail: string) {
    const result = await dialog.showMessageBox({
      type: "warning",
      message,
      detail,
      buttons: ["Cancel", "Continue"],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  }
  const source = restore
    ? await pick("Choose the backup folder containing projects.json")
    : undefined;
  if (restore && !source) return;
  const parent = await pick(
    "Choose a private destination outside your projects",
  );
  if (!parent) return;
  const review: Review = async ({ bytes, files, excluded, paths }) =>
    confirm(
      restore
        ? "Restore a separate workspace copy?"
        : "Create a private workspace backup?",
      [
        files +
          " files · " +
          bytes.toLocaleString() +
          " bytes · " +
          paths.filter((p) => /^app-\d+$/.test(p)).length +
          " projects",
        excluded +
          " dependency folders excluded. Reinstall dependencies separately.",
        "Destination: " + parent,
        "Includes sensitive settings, local databases, Git history and private files. Unencrypted. Keep private and only restore your own trusted backups. This does not restore cloud data or activate accounts.",
      ].join("\n"),
    );
  const result = source
    ? await restoreWorkspace(source, parent, review)
    : await createWorkspace(
        userData,
        parent,
        (paths) =>
          confirm(
            "Include all these local project folders?",
            "Close editors and stop project services first. Files including secrets will be copied.\n\n" +
              paths.join("\n"),
          ),
        review,
        async (id, missing) => {
          if (
            !(await confirm(
              "Locate the missing folder for project " + id + "?",
              missing +
                "\n\nSelect its new location only if you recognize this project. The new path is used for this copy only. Cancel stops the entire backup.",
            ))
          )
            return;
          const replacement = await pick(
            "Select the relocated folder for project " + id,
          );
          if (
            !replacement ||
            !(await confirm(
              "Use this folder for project " + id + "?",
              missing +
                "\n→ " +
                replacement +
                "\n\nCheck the project identity before continuing. The active profile stays unchanged.",
            ))
          )
            return;
          return replacement;
        },
      );
  if (result)
    await dialog.showMessageBox({
      type: "info",
      message: restore ? "Workspace copy verified" : "Private backup verified",
      detail:
        result +
        "\n\n" +
        (restore
          ? "Review the app folders before importing them as separate projects. The profile folder contains your history and settings. The live profile remains unchanged."
          : "Choose this backup folder in offline recovery. Keep it private."),
    });
}
