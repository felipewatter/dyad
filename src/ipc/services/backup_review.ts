import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { calculateFileChecksum } from "@/utils/file_checksum";

const checksum = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .nullable();
const metadata = z.object({
  timestamp: z.string().datetime(),
  files: z.object({ settings: z.boolean(), database: z.boolean() }),
  checksums: z.object({ settings: checksum, database: checksum }),
});
type State = "verified" | "mismatch" | "unavailable" | "omitted";
type Readability = "readable" | "unreadable" | "skipped" | "unavailable";
type Review = {
  settingsJson: Readability;
  sqlite: Readability;
  timestamp: string | null;
  settings: State;
  database: State;
};

async function verify(
  file: string,
  included: boolean,
  expected: string | null,
): Promise<State> {
  if (!included) return "omitted";
  if (!expected) return "unavailable";
  try {
    if (!(await lstat(file)).isFile()) return "unavailable";
    return (await calculateFileChecksum(file)) === expected
      ? "verified"
      : "mismatch";
  } catch {
    return "unavailable";
  }
}

// Inspect only verified bytes in memory. SQLite must never open the original
// file, create a journal alongside it or execute a migration.
async function inspect(
  file: string,
  expected: string | null,
  state: State,
  kind: "settings" | "database",
  budget: { remaining: number },
): Promise<Readability> {
  if (state !== "verified") return "skipped";
  try {
    const stat = await lstat(file);
    if (!stat.isFile()) return "unavailable";
    const max = kind === "settings" ? 1024 * 1024 : 8 * 1024 * 1024;
    if (stat.size > max || stat.size > budget.remaining) return "skipped";
    budget.remaining -= stat.size;
    const bytes = await readFile(file);
    if (
      bytes.length !== stat.size ||
      createHash("sha256").update(bytes).digest("hex") !== expected
    )
      return "unavailable";
    try {
      if (kind === "settings") {
        const parsed: unknown = JSON.parse(bytes.toString("utf8"));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? "readable"
          : "unreadable";
      }
      if (
        bytes.length < 100 ||
        bytes.toString("ascii", 0, 16) !== "SQLite format 3\0"
      )
        return "unreadable";
      const db = new Database(bytes, { readonly: true });
      try {
        db.pragma("trusted_schema = OFF");
        return db.pragma("quick_check(1)", { simple: true }) === "ok" &&
          db
            .prepare(
              "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='apps'",
            )
            .get()
          ? "readable"
          : "unreadable";
      } finally {
        db.close();
      }
    } catch {
      return "unreadable";
    }
  } catch {
    return "unavailable";
  }
}

// Read existing backups only. Never initialize BackupManager here: that can
// create or rotate backups. No filenames or settings cross the IPC boundary.
export async function reviewBackups(root: string) {
  const rows: Review[] = [];
  const budget = { remaining: 32 * 1024 * 1024 };
  try {
    if (!(await lstat(root)).isDirectory())
      return { available: false, rows, limited: false };
    const entries = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const entry of entries.slice(0, 20)) {
      const dir = join(root, entry.name);
      try {
        const manifest = join(dir, "backup.json");
        const stat = await lstat(manifest);
        if (!stat.isFile() || stat.size > 65536)
          throw Error("Invalid backup metadata");
        const info = metadata.parse(
          JSON.parse(await readFile(manifest, "utf8")),
        );
        const config = join(dir, "user-settings.json");
        const file = join(dir, "sqlite.db");
        const settings = await verify(
          config,
          info.files.settings,
          info.checksums.settings,
        );
        const database = await verify(
          file,
          info.files.database,
          info.checksums.database,
        );
        rows.push({
          timestamp: info.timestamp,
          settings,
          database,
          settingsJson: await inspect(
            config,
            info.checksums.settings,
            settings,
            "settings",
            budget,
          ),
          sqlite: await inspect(
            file,
            info.checksums.database,
            database,
            "database",
            budget,
          ),
        });
      } catch {
        rows.push({
          timestamp: null,
          settingsJson: "unavailable",
          sqlite: "unavailable",
          settings: "unavailable",
          database: "unavailable",
        });
      }
    }
    rows.sort(
      (a, b) =>
        Date.parse(b.timestamp ?? "1970-01-01") -
        Date.parse(a.timestamp ?? "1970-01-01"),
    );
    return { available: true, rows, limited: entries.length > 20 };
  } catch {
    return { available: false, rows, limited: false };
  }
}
