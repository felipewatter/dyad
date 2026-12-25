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
export async function importDisplay(file: File) {
  if (file.size > MAX_PREFERENCE_BYTES)
    throw Error("Oversized preferences file");
  const bundle = Bundle.parse(JSON.parse(await file.text()));
  if ((await sha256Hex(JSON.stringify(bundle.preferences))) !== bundle.sha256)
    throw Error("Checksum mismatch");
  return bundle.preferences;
}
