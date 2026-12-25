// @vitest-environment node
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  readdir,
  symlink,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { createWorkspace, restoreWorkspace } from "./workspace_recovery";
import { offlineRecovery } from "./offline_recovery";
let root: string, user: string, one: string, two: string, dest: string;
const yes = async () => true;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspace-test-"));
  user = join(root, "profile");
  dest = join(root, "vault");
  one = join(root, "workspace", "escola");
  two = join(root, "external");
  for (const folder of [
    user,
    one,
    two,
    dest,
    join(one, "empty"),
    join(one, "node_modules"),
  ])
    await mkdir(folder, { recursive: true });
  await writeFile(
    join(user, "user-settings.json"),
    JSON.stringify({ customAppsFolder: join(root, "workspace") }),
  );
  await writeFile(join(one, "alunos.ts"), "uncommitted");
  await writeFile(join(one, "node_modules", "ignore"), "skip");
  await writeFile(join(two, "foto.png"), Buffer.from([0, 1, 255, 32]));
  const db = new Database(join(user, "sqlite.db"));
  try {
    db.exec(
      "create table apps(id integer primary key,path text);create table chats(id integer);create table messages(id integer,body text);insert into chats values(1);insert into messages values(2,'History');insert into apps values(1,'escola')",
    );
    db.prepare("INSERT INTO apps VALUES(2,?)").run(two);
  } finally {
    db.close();
  }
});
afterEach(async () => rm(root, { recursive: true, force: true }));
it("recovers registered projects, history, Git and pending edits after losing the source trees", async () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(one, "init", "-q");
  git(one, "add", "alunos.ts");
  git(
    one,
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "user.name=Test",
    "commit",
    "-qm",
    "Local",
  );
  await writeFile(join(one, "alunos.ts"), "later edit");
  await writeFile(join(one, ".env"), "LOCAL=mock");
  const approve = vi.fn(yes);
  const snapshot = await createWorkspace(user, dest, approve, yes);
  expect(approve).toHaveBeenCalledWith([one, two]);
  await rm(one, { recursive: true });
  await rm(two, { recursive: true });
  const result = (await restoreWorkspace(snapshot!, dest, yes))!;
  const first = join(result, "app-1");
  expect(await readFile(join(first, "alunos.ts"), "utf8")).toBe("later edit");
  expect(git(first, "show", "HEAD:alunos.ts")).toBe("uncommitted");
  expect(await readFile(join(first, ".env"), "utf8")).toBe("LOCAL=mock");
  expect(await readdir(join(first, "empty"))).toEqual([]);
  expect(await readdir(first)).not.toContain("node_modules");
  expect(await readFile(join(result, "app-2", "foto.png"))).toEqual(
    Buffer.from([0, 1, 255, 32]),
  );
  const restored = new Database(join(result, "profile", "sqlite.db"), {
    readonly: true,
  });
  const live = new Database(join(user, "sqlite.db"), { readonly: true });
  try {
    expect(
      restored.prepare("select path from apps where id=1").pluck().get(),
    ).toBe(first);
    expect(restored.prepare("select body from messages").pluck().get()).toBe(
      "History",
    );
    expect(live.prepare("select path from apps where id=1").pluck().get()).toBe(
      "escola",
    );
  } finally {
    restored.close();
    live.close();
  }
  expect(await restoreWorkspace(snapshot!, dest, yes)).not.toBe(result);
});
it("does not create or restore anything after refusal", async () => {
  expect(await createWorkspace(user, dest, async () => false, yes)).toBeNull();
  expect(await createWorkspace(user, dest, yes, async () => false)).toBeNull();
  expect(await readdir(dest)).toEqual([]);
  const archive = await createWorkspace(user, dest, yes, yes);
  expect(await restoreWorkspace(archive!, dest, async () => false)).toBeNull();
  expect(await readdir(dest)).toHaveLength(1);
});
it.each(["edit", "missing", "link", "database", "profile"])(
  "rejects partial or changing input (%s)",
  async (what) => {
    if (what === "missing") await rm(two, { recursive: true });
    if (what === "link") await symlink(two, join(one, "outside"), "junction");
    await expect(
      createWorkspace(user, dest, yes, async () => {
        if (what === "edit") await writeFile(join(one, "alunos.ts"), "changed");
        if (what === "database") {
          const db = new Database(join(user, "sqlite.db"));
          db.exec("INSERT INTO chats values(3)");
          db.close();
        }
        if (what === "profile")
          await writeFile(join(user, "user-settings.json"), "{}");
        return true;
      }),
    ).rejects.toThrow();
    expect(await readdir(dest)).toEqual([]);
  },
);
it.each(["manifest", "file", "during review"])(
  "refuses a corrupted copy (%s)",
  async (mode) => {
    const archive = (await createWorkspace(user, dest, yes, yes))!;
    const data = join(archive, "data");
    const file = join(data, (await readdir(data))[0]);
    if (mode === "manifest")
      await writeFile(join(archive, "projects.json"), "{}");
    if (mode === "file") await writeFile(file, "bad");
    await expect(
      restoreWorkspace(archive, dest, async () => {
        if (mode === "during review") await writeFile(file, "changed");
        return true;
      }),
    ).rejects.toThrow();
    expect(await readdir(dest)).toHaveLength(1);
  },
);
it("routes native backup and restore choices through separate confirmations", async () => {
  const showMessageBox = vi
    .fn()
    .mockResolvedValueOnce({ response: 2 })
    .mockResolvedValue({ response: 1 });
  const showOpenDialog = vi.fn().mockResolvedValue({ filePaths: [dest] });
  const dialog = {
    showMessageBox,
    showOpenDialog,
  } as unknown as Electron.Dialog;
  await offlineRecovery(user, dialog);
  const path = join(dest, (await readdir(dest))[0], "backup");
  showMessageBox.mockResolvedValueOnce({ response: 3 });
  showOpenDialog.mockResolvedValueOnce({ filePaths: [path] });
  await offlineRecovery(user, dialog);
  expect(await readdir(dest)).toHaveLength(2);
});

it("recovers a moved relative project from the chosen location without rewriting the live registration", async () => {
  const moved = join(root, "moved");
  await rename(one, moved);
  const locate = vi.fn(async () => moved);
  const archive = await createWorkspace(user, dest, yes, yes, locate);
  expect(locate).toHaveBeenCalledExactlyOnceWith(1, one);
  await rm(moved, { recursive: true });
  const restored = await restoreWorkspace(archive!, dest, yes);
  expect(await readFile(join(restored!, "app-1", "alunos.ts"), "utf8")).toBe(
    "uncommitted",
  );
  const live = new Database(join(user, "sqlite.db"), { readonly: true });
  try {
    expect(live.prepare("select path from apps where id=1").pluck().get()).toBe(
      "escola",
    );
  } finally {
    live.close();
  }
});
it("stops on cancelled relocation or a duplicate source before writing anything", async () => {
  await rm(one, { recursive: true });
  expect(
    await createWorkspace(user, dest, yes, yes, async () => undefined),
  ).toBeNull();
  await expect(
    createWorkspace(user, dest, yes, yes, async () => two),
  ).rejects.toThrow();
  expect(await readdir(dest)).toEqual([]);
});

it("opens encrypted workspace copies only with the separately generated key", async () => {
  const keys = join(root, "keys");
  await mkdir(keys);
  const pick = vi.fn();
  const message = vi.fn().mockResolvedValue({ response: 1 });
  const error = vi.fn();
  const dialog = {
    showMessageBox: message,
    showOpenDialog: pick,
    showErrorBox: error,
  } as unknown as Electron.Dialog;
  const folders = (...paths: string[]) =>
    paths.forEach((p) => pick.mockResolvedValueOnce({ filePaths: [p] }));
  message.mockResolvedValueOnce({ response: 4 });
  folders(dest, keys);
  await offlineRecovery(user, dialog);
  expect(error).not.toHaveBeenCalled();
  const key = join(keys, (await readdir(keys))[0]);
  const archive = join(dest, (await readdir(dest))[0], "backup");
  expect(await readFile(join(archive, "projects.json"), "utf8")).not.toMatch(
    /sqlite|escola|alunos/,
  );
  const bad = join(keys, "wrong.key");
  await writeFile(bad, "f".repeat(64));
  await rm(one, { recursive: true });
  await rm(two, { recursive: true });
  message.mockResolvedValueOnce({ response: 5 });
  folders(archive, dest, bad);
  await offlineRecovery(user, dialog);
  expect(error).toHaveBeenCalledTimes(1);
  expect(await readdir(dest)).toHaveLength(1);
  message.mockResolvedValueOnce({ response: 5 });
  folders(archive, dest, key);
  await offlineRecovery(user, dialog);
  expect(error).toHaveBeenCalledTimes(1);
  const restored = join(
    dest,
    (await readdir(dest)).find((n) => n.startsWith("dyad-restored-"))!,
    "restored",
  );
  expect(await readFile(join(restored, "app-1", "alunos.ts"), "utf8")).toBe(
    "uncommitted",
  );
  const db = new Database(join(restored, "profile", "sqlite.db"), {
    readonly: true,
  });
  try {
    expect(db.prepare("select body from messages").pluck().get()).toBe(
      "History",
    );
  } finally {
    db.close();
  }
}, 20000);
it("refuses to save a recovery key inside the project or its backup", async () => {
  for (const folder of [one, dest]) {
    await expect(
      createWorkspace(user, dest, yes, yes, undefined, {
        folder,
        value: "a".repeat(64),
        name: "dyad-recovery-" + "0".repeat(36) + ".key",
      }),
    ).rejects.toThrow();
  }
  expect(await readdir(dest)).toHaveLength(0);
});
