import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import Database from "better-sqlite3";
import { BackupManager } from "./backup_manager";

const profile = vi.hoisted(() => ({ path: "", version: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => profile.path, getVersion: () => profile.version },
}));

describe("pre-upgrade backups", () => {
  let manager: BackupManager;
  let marker: string;
  let settingsFile: string;
  let dbFile: string;

  beforeEach(async () => {
    profile.path = await fs.mkdtemp(path.join(os.tmpdir(), "dyad-backup-"));
    profile.version = "1.0.0";
    marker = path.join(profile.path, ".last_version");
    settingsFile = path.join(profile.path, "settings.json");
    dbFile = path.join(profile.path, "sqlite.db");
    manager = new BackupManager({ settingsFile, dbFile });
  });
  afterEach(async () => {
    await fs.rm(profile.path, { recursive: true, force: true });
  });

  it("records a clean first run, then backs up both files on the next version only", async () => {
    await manager.initialize();
    expect(await fs.readFile(marker, "utf8")).toBe("1.0.0");
    expect(await fs.readdir(profile.path)).toEqual([".last_version"]);
    await fs.writeFile(settingsFile, '{"theme":"dark"}');
    const db = new Database(dbFile);
    db.exec("CREATE TABLE example AS SELECT 42 AS value");
    db.close();
    await manager.initialize();
    profile.version = "1.1.0-beta.1";
    await manager.initialize();
    await manager.initialize();
    const backups = await manager.listBackups();
    expect(backups).toHaveLength(1);
    expect(backups[0].reason).toBe("upgrade_from_1.0.0");
    const folder = path.join(profile.path, "backups", backups[0].name);
    expect(await fs.readFile(path.join(folder, "settings.json"), "utf8")).toBe(
      '{"theme":"dark"}',
    );
    const snapshot = new Database(path.join(folder, "sqlite.db"), {
      readonly: true,
    });
    try {
      expect(snapshot.prepare("SELECT value FROM example").get()).toEqual({
        value: 42,
      });
    } finally {
      snapshot.close();
    }
    expect(await fs.readFile(marker, "utf8")).toBe(profile.version);
  });

  it.each([null, "", "invalid/version"])(
    "preserves an existing profile with marker %s",
    async (version) => {
      if (version !== null) await fs.writeFile(marker, version);
      await fs.writeFile(settingsFile, "{}");
      await manager.initialize();
      expect(await manager.listBackups()).toMatchObject([
        { reason: "upgrade_from_unknown", files: { settings: true } },
      ]);
      expect(await fs.readFile(marker, "utf8")).toBe(profile.version);
    },
  );

  it("does not advance the marker when the backup fails", async () => {
    await fs.writeFile(marker, "0.9.0");
    vi.spyOn(manager, "createBackup").mockRejectedValueOnce(
      new Error("disk full"),
    );
    await expect(manager.initialize()).rejects.toThrow("disk full");
    expect(await fs.readFile(marker, "utf8")).toBe("0.9.0");
  });
});
