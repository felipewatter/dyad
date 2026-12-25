import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getFilesRecursively, writeMigrationFile } from "./file_utils";

describe("getFilesRecursively", () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("returns sorted relative paths with forward slashes", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "file-utils-test-"));
    fs.mkdirSync(path.join(tempDir, "z-dir"), { recursive: true });
    fs.mkdirSync(path.join(tempDir, "a-dir"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "z-dir", "b.txt"), "b");
    fs.writeFileSync(path.join(tempDir, "a-dir", "c.txt"), "c");
    fs.writeFileSync(path.join(tempDir, "root.txt"), "root");

    expect(getFilesRecursively(tempDir, tempDir)).toEqual([
      "a-dir/c.txt",
      "root.txt",
      "z-dir/b.txt",
    ]);
  });
});

describe("writeMigrationFile", () => {
  let appPath: string;
  let migrations: string;

  beforeEach(() => {
    appPath = fs.mkdtempSync(path.join(os.tmpdir(), "dyad-migrations-"));
    migrations = path.join(appPath, "supabase", "migrations");
    fs.mkdirSync(migrations, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(appPath, { recursive: true, force: true });
  });

  it("keeps the four-digit sequence for new projects", async () => {
    expect(await writeMigrationFile(appPath, "-- first", "Init")).toBe(
      "supabase/migrations/0000_init.sql",
    );
    expect(await writeMigrationFile(appPath, "-- next", "Next")).toBe(
      "supabase/migrations/0001_next.sql",
    );
  });

  it("preserves both migrations when the same description crosses 9999", async () => {
    fs.writeFileSync(path.join(migrations, "9999_init.sql"), "");
    const first = await writeMigrationFile(
      appPath,
      "-- first",
      "Update invoices",
    );
    const second = await writeMigrationFile(
      appPath,
      "-- second",
      "Update invoices",
    );
    expect(first).toBe("supabase/migrations/10000_update_invoices.sql");
    expect(second).toBe("supabase/migrations/10001_update_invoices.sql");
    expect(fs.readFileSync(path.join(appPath, first), "utf8")).toBe("-- first");
  });

  it("advances a CLI timestamp across midnight in a mixed directory", async () => {
    fs.writeFileSync(path.join(migrations, "0015_old.sql"), "");
    fs.writeFileSync(path.join(migrations, "20991231235959_init.sql"), "");
    expect(await writeMigrationFile(appPath, "-- next", "Next")).toBe(
      "supabase/migrations/21000101000000_next.sql",
    );
  });

  it("assigns distinct versions to simultaneous writes even for different descriptions", async () => {
    const files = await Promise.all(
      ["same", "same", "other"].map((name, i) =>
        writeMigrationFile(appPath, `-- ${i}`, name),
      ),
    );
    expect(
      files.map((file) => path.basename(file).split("_")[0]).sort(),
    ).toEqual(["0000", "0001", "0002"]);
    files.forEach((file, i) => {
      expect(fs.readFileSync(path.join(appPath, file), "utf8")).toBe(`-- ${i}`);
    });
  });
});
