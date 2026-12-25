import { z } from "zod";
import { sha256Hex } from "./browser_hash";
import { DEFAULT_SHOW_SYSTEM_RESOURCE_USAGE } from "@/shared/settings_defaults";
import {
  DEFAULT_ZOOM_LEVEL,
  DeviceModeSchema,
  ZoomLevelSchema,
  type UserSettings,
} from "./schemas";

const Display = z.strictObject({
  zoomLevel: ZoomLevelSchema,
  previewDeviceMode: DeviceModeSchema,
  autoExpandPreviewPanel: z.boolean(),
  showSystemResourceUsage: z.boolean(),
});
export type DisplayPreferences = z.infer<typeof Display>;
const Bundle = z.strictObject({
  version: z.literal(1),
  scope: z.literal("display"),
  preferences: Display,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export const MAX_PREFERENCE_BYTES = 4096;

// Construct a new allowlisted object. Never serialize the settings object.
export function displayPreferences(
  settings: Partial<UserSettings>,
): DisplayPreferences {
  return Display.parse({
    zoomLevel: settings.zoomLevel ?? DEFAULT_ZOOM_LEVEL,
    previewDeviceMode: settings.previewDeviceMode ?? "desktop",
    autoExpandPreviewPanel: settings.autoExpandPreviewPanel ?? true,
    showSystemResourceUsage:
      settings.showSystemResourceUsage ?? DEFAULT_SHOW_SYSTEM_RESOURCE_USAGE,
  });
}
export async function exportDisplay(preferences: DisplayPreferences) {
  const data = Display.parse(preferences);
  return JSON.stringify(
    {
      version: 1,
      scope: "display",
      preferences: data,
      sha256: await sha256Hex(JSON.stringify(data)),
    },
    null,
    2,
  );
}
const selected = Display.partial().strict();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const manifest = z.strictObject({
  version: z.literal(2),
  scope: z.literal("display"),
  preferences: selected,
  entries: z
    .array(
      z.strictObject({
        field: z.string(),
        bytes: z.number().int().positive(),
        sha256: digest,
      }),
    )
    .min(1)
    .max(4),
  excluded: z.literal("all other workspace data"),
  sha256: digest,
});
export async function exportSelected(values: Partial<DisplayPreferences>) {
  const preferences = selected.parse(values);
  const entries = await Promise.all(
    Object.entries(preferences).map(async ([field, value]) => {
      const data = JSON.stringify(value);
      return {
        field,
        bytes: new TextEncoder().encode(data).byteLength,
        sha256: await sha256Hex(data),
      };
    }),
  );
  const data = {
    version: 2,
    scope: "display",
    preferences,
    entries,
    excluded: "all other workspace data",
  };
  return JSON.stringify(
    manifest.parse({ ...data, sha256: await sha256Hex(JSON.stringify(data)) }),
    null,
    2,
  );
}
export async function importDisplay(
  file: File,
): Promise<Partial<DisplayPreferences>> {
  if (file.size > MAX_PREFERENCE_BYTES)
    throw Error("Oversized preferences file");
  const source = JSON.parse(await file.text());
  if (source?.version === 2) {
    const parsed = manifest.parse(source);
    if (
      JSON.stringify(parsed) !==
      JSON.stringify(JSON.parse(await exportSelected(parsed.preferences)))
    )
      throw Error("Invalid manifest");
    return parsed.preferences;
  }
  const bundle = Bundle.parse(source);
  if ((await sha256Hex(JSON.stringify(bundle.preferences))) !== bundle.sha256)
    throw Error("Checksum mismatch");
  return bundle.preferences;
}
