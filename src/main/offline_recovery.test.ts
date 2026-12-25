// @vitest-environment node
import Database from "better-sqlite3";
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
  readdir,
  mkdir,
  symlink,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { calculateFileChecksum } from "../utils/file_checksum";
import { recoverCopy } from "./offline_recovery";

let root: string, dir: string;
async function manifest() {
  await writeFile(
    join(dir, "backup.json"),
    JSON.stringify({
      timestamp: "2026-03-04T12:00:00Z",
      files: { settings: true, database: true },
      checksums: {
        settings: await calculateFileChecksum(join(dir, "user-settings.json")),
        database: await calculateFileChecksum(join(dir, "sqlite.db")),
      },
    }),
  );
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "recovery-"));
  dir = join(root, "backups", "test");
  await mkdir(dir, { recursive: true });
  await writeFile(join(root, "sqlite.db"), "original");
  await writeFile(join(dir, "user-settings.json"), '{"title":"private value"}');
  const db = new Database(join(dir, "sqlite.db"));
  try {
    db.exec(
      "create table apps(id integer);create table chats(id integer);create table messages(id integer);insert into apps values(1);insert into chats values(1);insert into messages values(1),(2)",
    );
  } finally {
    db.close();
  }
  await manifest();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
it("recovers complete copies after confirmation, preserving original and prior copies", async () => {
  const consent = vi.fn(async () => true);
  const first = await recoverCopy(root, dir, consent);
  expect(consent).toHaveBeenCalledWith({
    timestamp: "2026-03-04T12:00:00Z",
    apps: 1,
    chats: 1,
    messages: 2,
  });
  expect(await readFile(join(root, "sqlite.db"), "utf8")).toBe("original");
  for (const name of ["sqlite.db", "user-settings.json"])
    expect(await readFile(join(first!, name))).toEqual(
      await readFile(join(dir, name)),
    );
  expect(await recoverCopy(root, dir, consent)).not.toBe(first);
});
it("cleans up a cancelled copy", async () => {
  expect(await recoverCopy(root, dir, async () => false)).toBeNull();
  expect((await readdir(root)).sort()).toEqual(["backups", "sqlite.db"]);
});
it.each([
  "incomplete",
  "changed",
  "outside",
  "invalid db",
  "invalid settings",
  "link",
])("refuses %s before confirmation", async (kind) => {
  const consent = vi.fn(async () => true);
  const settings = join(dir, "user-settings.json");
  if (kind === "incomplete") await unlink(settings);
  if (kind === "changed") await writeFile(settings, "{}");
  if (kind === "invalid settings") {
    await writeFile(settings, "[]");
    await manifest();
  }
  if (kind === "invalid db") {
    await writeFile(join(dir, "sqlite.db"), "bad");
    await manifest();
  }
  if (kind === "link") {
    await unlink(settings);
    await symlink(join(root, "sqlite.db"), settings);
  }
  await expect(
    recoverCopy(root, kind === "outside" ? root : dir, consent),
  ).rejects.toThrow();
  expect(consent).not.toHaveBeenCalled();
  expect((await readdir(root)).sort()).toEqual(["backups", "sqlite.db"]);
});
it("rejects a staging change during review", async () => {
  await expect(
    recoverCopy(root, dir, async () => {
      const target = (await readdir(root)).find((name) =>
        name.startsWith("dyad-recovery-"),
      );
      await writeFile(
        join(root, target!, "incomplete", "user-settings.json"),
        "{}",
      );
      return true;
    }),
  ).rejects.toThrow("changed");
});
