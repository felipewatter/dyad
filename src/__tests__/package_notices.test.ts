// @vitest-environment node
import { createRequire } from "node:module";
import { copyFile, mkdir } from "node:fs/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { stagePackageNotices } from "../lib/package_notices";

it("resolves the root license and referenced notices in the staged package", async () => {
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
  expect(lock.packages[""].license).toBe(manifest.license);
  expect(manifest.license).toBe("SEE LICENSE IN LICENSE");
  const build = await mkdtemp(join(tmpdir(), "dyad-notices-"));
  try {
    await stagePackageNotices(build);
    const license = manifest.license.slice("SEE LICENSE IN ".length);
    expect(await readFile(join(build, license), "utf8")).toContain(
      "src/pro/LICENSE",
    );
    for (const name of [license, "NOTICE", "src/pro/LICENSE"]) {
      const original = await readFile(name, "utf8");
      expect(original.trim()).not.toBe("");
      expect(await readFile(join(build, name), "utf8")).toBe(original);
    }
    await expect(
      stagePackageNotices(build, join(build, "missing")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(build, { recursive: true, force: true });
  }
});

it("resolves the manifest license inside a packed ASAR and preserves the scoped notices", async () => {
  const asar = createRequire(import.meta.url)(
    "@electron/asar",
  ) as typeof import("@electron/asar");
  const root = await mkdtemp(join(tmpdir(), "dyad-archive-"));
  try {
    const staged = join(root, "stage");
    const archive = join(root, "app.asar");
    await mkdir(staged);
    await copyFile("package.json", join(staged, "package.json"));
    await stagePackageNotices(staged);
    await asar.createPackage(staged, archive);
    const manifest = JSON.parse(
      asar.extractFile(archive, "package.json").toString("utf8"),
    );
    const match = /^SEE LICENSE IN (LICENSE)$/.exec(manifest.license);
    expect(match).not.toBeNull();
    for (const name of [match![1], "NOTICE", "src/pro/LICENSE"]) {
      const bytes = asar.extractFile(archive, name);
      expect(bytes.equals(await readFile(name))).toBe(true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
