// @vitest-environment node
import { expect, it, vi } from "vitest";
import {
  AdvisoryProfilesSchema,
  applyProfile,
  effectiveProfile,
  profileDigest,
} from "./advisory_profiles";
const app = { id: 1, collectionId: 7 };
const profile = { promptId: 5, digest: "a".repeat(64) };
it("prefers an explicit scope and preserves a deliberate opt-out", () => {
  const assignments = {
    global: profile,
    "collection-7": { ...profile, promptId: 6 },
  };
  expect(effectiveProfile(assignments, "app-1", 7)?.profile?.promptId).toBe(6);
  expect(effectiveProfile(assignments, "app-1", 9)?.key).toBe("global");
  expect(
    effectiveProfile({ ...assignments, "app-1": null }, "app-1", 7)?.profile,
  ).toBeNull();
  expect(
    effectiveProfile({ ...assignments, "app-1": profile }, "app-1", 7)?.key,
  ).toBe("app-1");
});
it("pins the approved content for a turn, preserving project rules", async () => {
  const original = "Keep existing tests";
  const prompt = { id: 5, content: "Prefer short labels" };
  const digest = await profileDigest(prompt.content);
  const config = {
    revision: 1,
    assignments: { global: { promptId: 5, digest } },
  };
  const turn = await applyProfile(original, app, config, async () => prompt);
  prompt.content = "Edited";
  expect(turn.startsWith(original)).toBe(true);
  expect(turn).toContain("Prefer short labels");
  expect(turn).toContain(digest.slice(0, 12));
  expect(await applyProfile(original, app, config, async () => prompt)).toBe(
    original,
  );
  expect(await applyProfile(original, app, config, async () => undefined)).toBe(
    original,
  );
});
it("never consults the library without an active assignment", async () => {
  const lookup = vi.fn();
  for (const config of [
    undefined,
    { revision: 1, assignments: { global: profile, "app-1": null } },
  ]) {
    expect(await applyProfile("base", app, config, lookup)).toBe("base");
  }
  expect(lookup).not.toHaveBeenCalled();
});
it("stores references only and rejects invalid scopes", () => {
  const config = {
    revision: 1,
    assignments: { global: { ...profile, content: "unrelated" } },
  };
  expect(AdvisoryProfilesSchema.parse(config).assignments.global).toEqual(
    profile,
  );
  expect(
    AdvisoryProfilesSchema.safeParse({
      ...config,
      assignments: { "app-0": profile },
    }).success,
  ).toBe(false);
});
import { affectedApps } from "./advisory_profiles";
it("previews only the inheriting apps, respecting collection and app overrides", () => {
  const apps = [
    { id: 1, collectionId: 2 },
    { id: 2, collectionId: 2 },
    { id: 3, collectionId: null },
  ];
  const rules = { "app-1": null, "collection-2": null };
  expect(affectedApps(apps, rules, "global", false)).toEqual([apps[2]]);
  expect(affectedApps(apps, rules, "collection-2", false)).toEqual([apps[1]]);
  expect(affectedApps(apps, rules, "collection-2", true)).toEqual([apps[1]]);
  expect(affectedApps(apps, rules, "app-1", true)).toEqual([apps[0]]);
  expect(affectedApps(apps, rules, "app-3", true)).toEqual([]);
});
