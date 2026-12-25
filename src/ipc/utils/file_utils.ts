import fs from "node:fs";
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import fsExtra from "fs-extra";
import { withLock } from "./lock_utils";
import { generateCuteAppName } from "../../lib/utils";
import { normalizePath } from "../../../shared/normalizePath";

// Directories to exclude when scanning files
const EXCLUDED_DIRS = ["node_modules", ".git", ".next"];

/**
 * Recursively gets all files in a directory, excluding node_modules and .git
 * @param dir The directory to scan
 * @param baseDir The base directory for calculating relative paths
 * @returns Array of file paths relative to the base directory
 */
export function getFilesRecursively(dir: string, baseDir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const dirents = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  const files: string[] = [];

  for (const dirent of dirents) {
    const res = path.join(dir, dirent.name);
    if (dirent.isDirectory()) {
      // For directories, concat the results of recursive call
      // Exclude specified directories
      if (!EXCLUDED_DIRS.includes(dirent.name)) {
        files.push(...getFilesRecursively(res, baseDir));
      }
    } else {
      // For files, add the relative path
      files.push(normalizePath(path.relative(baseDir, res)));
    }
  }

  return files.sort((a, b) => a.localeCompare(b));
}

export async function copyDirectoryRecursive(
  source: string,
  destination: string,
) {
  await fsPromises.mkdir(destination, { recursive: true });
  const entries = await fsPromises.readdir(source, { withFileTypes: true });
  // Why do we sort? This ensures stable ordering of files across platforms
  // which is helpful for tests (and has no practical downsides).
  entries.sort();

  for (const entry of entries) {
    const srcPath = path.join(source, entry.name);
    const destPath = path.join(destination, entry.name);

    if (entry.isDirectory()) {
      // Exclude node_modules directories
      if (entry.name !== "node_modules") {
        await copyDirectoryRecursive(srcPath, destPath);
      }
    } else {
      await fsPromises.copyFile(srcPath, destPath);
    }
  }
}

function nextMigrationVersion(previous: string): string {
  // Supabase CLI versions are UTC timestamps. Adding one as an integer
  // could produce an invalid time at the end of a minute, day or year.
  if (previous.length === 14) {
    const iso = previous.replace(
      /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/,
      "$1-$2-$3T$4:$5:$6Z",
    );
    const time = Date.parse(iso);
    if (Number.isFinite(time) && time < Date.UTC(9999, 11, 31, 23, 59, 59)) {
      return new Date(Math.max(Date.now(), time + 1000))
        .toISOString()
        .slice(0, 19)
        .replace(/\D/g, "");
    }
  }
  return (BigInt(previous) + 1n)
    .toString()
    .padStart(Math.max(4, previous.length), "0");
}

export async function writeMigrationFile(
  appPath: string,
  queryContent: string,
  queryDescription?: string,
): Promise<string> {
  const migrationsDir = path.join(appPath, "supabase", "migrations");
  await fsExtra.ensureDir(migrationsDir);

  let description = "migration";
  if (queryDescription) {
    description = queryDescription.toLowerCase().replace(/[\s\W-]+/g, "_");
  } else {
    description = generateCuteAppName().replace(/-/g, "_");
  }

  // Versions are shared by all descriptions in this directory.
  const directory = await fsPromises.realpath(migrationsDir);
  return withLock(`migration:${directory}`, async () => {
    let latest: string | undefined;
    for (const file of await fsPromises.readdir(directory)) {
      const version = /^(\d+)_.*\.sql$/i.exec(file)?.[1];
      if (version && (!latest || BigInt(version) > BigInt(latest))) {
        latest = version;
      }
    }

    let version = latest ? nextMigrationVersion(latest) : "0000";
    for (;;) {
      const filePath = path.join(
        migrationsDir,
        `${version}_${description}.sql`,
      );
      try {
        await fsPromises.writeFile(filePath, queryContent, { flag: "wx" });
        return normalizePath(path.relative(appPath, filePath));
      } catch (error) {
        // Another process may have created the file since the directory scan.
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        version = nextMigrationVersion(version);
      }
    }
  });
}

export async function fileExists(filePath: string) {
  return fsPromises
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}
