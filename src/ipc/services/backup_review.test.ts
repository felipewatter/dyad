// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { reviewBackups } from "./backup_review";

it("distinguishes unsupported, missing, changed, omitted and matching files without exposing contents or changing retention", async () => {
  const root = await mkdtemp(join(tmpdir(), "dyad-review-"));
  try {
    expect(await reviewBackups(root)).toMatchObject({
      available: true,
      rows: [],
    });
    expect(await reviewBackups(join(root, "none"))).toMatchObject({
      available: false,
    });
    const digest = createHash("sha256").update("secret").digest("hex");
    for (const [i, name] of [
      "matching",
      "changed",
      "missing",
      "omitted",
      "bad",
    ].entries()) {
      const dir = join(root, name);
      await mkdir(dir);
      await writeFile(
        join(dir, "backup.json"),
        name === "bad"
          ? "{"
          : JSON.stringify({
              timestamp: new Date(2026, 1, 10 - i).toISOString(),
              reason: "private",
              files: { settings: name !== "omitted", database: true },
              checksums: { settings: digest, database: null },
            }),
      );
      if (i < 2)
        await writeFile(
          join(dir, "user-settings.json"),
          i ? "other" : "secret",
        );
    }
    const result = await reviewBackups(root);
    expect(result.rows.map((r) => r.settings)).toEqual([
      "verified",
      "mismatch",
      "unavailable",
      "omitted",
      "unavailable",
    ]);
    expect(result.rows.every((r) => r.database === "unavailable")).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /secret|private|user-settings|dyad-review/,
    );
    expect(await readdir(root)).toHaveLength(5);
    expect(await reviewBackups(root)).toEqual(result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("limits the amount of work per request and reports partial results", async () => {
  const root = await mkdtemp(join(tmpdir(), "dyad-review-"));
  try {
    for (let i = 0; i < 22; i++) await mkdir(join(root, String(i)));
    const review = await reviewBackups(root);
    expect(review.limited).toBe(true);
    expect(review.rows).toHaveLength(20);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
