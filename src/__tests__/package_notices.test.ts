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
