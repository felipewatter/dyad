import { eq } from "drizzle-orm";
import { db } from "@/db";
import { prompts } from "@/db/schema";
import {
  applyProfile,
  type AdvisoryProfiles,
} from "@/shared/advisory_profiles";

export function profileRules(
  rules: string,
  app: { id: number; collectionId: number | null },
  settings: AdvisoryProfiles | undefined,
) {
  return applyProfile(rules, app, settings, async (id) =>
    db.query.prompts.findFirst({
      columns: { id: true, content: true },
      where: eq(prompts.id, id),
    }),
  );
}
