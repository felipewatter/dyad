// @vitest-environment node
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, beforeEach, afterEach } from "vitest";
import { saveSet, restoreSet } from "./project_archive";
let root: string, source: string, folder: string;
const yes = async () => true;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "source-copy-"));
  source = join(root, "app");
  await mkdir(source);
  await writeFile(join(source, "index.ts"), "export const note='Olá';");
  for (const name of [
    ".env",
    ".env.local",
    "secrets.json",
    "database.sqlite",
    "backup.sql",
    "app.pem",
    ".npmrc",
  ])
    await writeFile(join(source, name), "private");
  for (const name of [".git", "build", "node_modules"]) {
    await mkdir(join(source, name));
    await writeFile(join(source, name, "secret"), "private");
  }
  folder = (await saveSet(
    new Map([["project", source]]),
    root,
    "source",
    yes,
  ))!;
});
afterEach(async () => rm(root, { recursive: true, force: true }));
it("restores a separate reviewed copy while excluding local data", async () => {
  await rm(source, { recursive: true });
  const dest = (await restoreSet(folder, root, "source", async (summary) => {
    expect(summary.excluded).toBe(10);
    return true;
  }))!;
  expect(await readdir(join(dest, "project"))).toEqual(["index.ts"]);
  expect(await readFile(join(dest, "project", "index.ts"), "utf8")).toBe(
    "export const note='Olá';",
  );
  expect(
    await restoreSet(folder, root, "source", async () => false),
  ).toBeNull();
});
it.each([
  "../other",
  "project/../other",
  "project/.env",
  "project/.git",
  "project/CON",
  "project/c:tmp",
  "project/index.ts.",
  "project/dir/file",
  "project/\\bad",
  "/private",
])("rejects invalid manifests even with a new checksum (%s)", async (path) => {
  const file = join(folder, "projects.json");
  const index = JSON.parse(await readFile(file, "utf8"));
  index.entries[1].path = path;
  const text = JSON.stringify(index);
  await writeFile(file, text);
  await writeFile(
    join(folder, "projects.sha256"),
    createHash("sha256").update(text).digest("hex"),
  );
  await expect(restoreSet(folder, root, "source", yes)).rejects.toThrow();
});
it("prevents recursion, mode confusion and review-time edits", async () => {
  await expect(restoreSet(folder, root, "private", yes)).rejects.toThrow();
  await expect(
    saveSet(new Map([["project", source]]), source, "source", yes),
  ).rejects.toThrow();
  await expect(
    restoreSet(folder, root, "source", async () => {
      await writeFile(join(folder, "data", "1"), "change");
      return true;
    }),
  ).rejects.toThrow();
});
