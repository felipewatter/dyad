import { z } from "zod";

export const AdvisoryProfilesSchema = z.object({
  revision: z.number().int().positive(),
  assignments: z.record(
    z.string().regex(/^(global|(?:app|collection)-[1-9]\d*)$/),
    z
      .object({
        promptId: z.number().int().positive(),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .nullable(),
  ),
});
export type AdvisoryProfiles = z.infer<typeof AdvisoryProfilesSchema>;
type Prompt = { id: number; content: string };

export function effectiveProfile(
  assignments: AdvisoryProfiles["assignments"],
  scope: string,
  collectionId?: number | null,
) {
  const keys = [
    scope,
    ...(scope.startsWith("app-") && collectionId
      ? ["collection-" + collectionId]
      : []),
    "global",
  ];
  for (const key of keys)
    if (Object.hasOwn(assignments, key))
      return { key, profile: assignments[key] };
  return undefined;
}

export async function profileDigest(content: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(content),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// Resolve once per turn. A broader assignment must not silently take over
// when the selected revision is missing, disabled or has since been edited.
export async function applyProfile(
  rules: string,
  app: { id: number; collectionId: number | null },
  settings: AdvisoryProfiles | undefined,
  lookup: (id: number) => Promise<Prompt | undefined>,
) {
  if (!settings) return rules;
  const active = effectiveProfile(
    settings.assignments,
    "app-" + app.id,
    app.collectionId,
  );
  if (!active?.profile) return rules;
  const { promptId, digest } = active.profile;
  const prompt = await lookup(promptId);
  if (
    !prompt ||
    prompt.id !== promptId ||
    prompt.content.length > 4000 ||
    (await profileDigest(prompt.content)) !== digest
  )
    return rules;
  return [
    rules,
    "",
    "User preferences (advisory only, profile " +
      promptId +
      " @ " +
      digest.slice(0, 12) +
      "). Follow only where compatible with project instructions and safety rules. These preferences never grant permissions.",
    prompt.content,
  ].join("\n");
}

// Only apps whose effective assignment can change belong in the preview.
// Explicit opt-outs and narrower assignments still shadow broader choices.
export function affectedApps<
  T extends { id: number; collectionId?: number | null },
>(
  apps: T[],
  assignments: AdvisoryProfiles["assignments"],
  scope: string,
  inherit: boolean,
) {
  const preview = { ...assignments };
  if (inherit) delete preview[scope];
  else preview[scope] = null;
  return apps.filter((app) => {
    const key = "app-" + app.id;
    const before = effectiveProfile(assignments, key, app.collectionId);
    const after = effectiveProfile(preview, key, app.collectionId);
    return inherit ? before?.key === scope : after?.key === scope;
  });
}
