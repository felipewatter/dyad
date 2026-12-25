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
type Review = { timestamp: string | null; settings: State; database: State };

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

// Read existing backups only. Never initialize BackupManager here: that can
// create or rotate backups. No filenames or settings cross the IPC boundary.
export async function reviewBackups(root: string) {
  const rows: Review[] = [];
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
        rows.push({
          timestamp: info.timestamp,
          settings: await verify(
            join(dir, "user-settings.json"),
            info.files.settings,
            info.checksums.settings,
          ),
          database: await verify(
            join(dir, "sqlite.db"),
            info.files.database,
            info.checksums.database,
          ),
        });
      } catch {
        rows.push({
          timestamp: null,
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
