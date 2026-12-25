import { dialog } from "electron";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { apps } from "../../db/schema";
import { getDyadAppPath } from "../../paths/paths";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { saveSet, restoreSet, type Review } from "../../main/project_archive";
import {
  appOperationCoordinator,
  readAppResource,
} from "../services/app_operation_coordinator";

async function choose(title: string) {
  const result = await dialog.showOpenDialog({
    title,
    properties: ["openDirectory"],
  });
  return result.canceled ? undefined : result.filePaths[0];
}
export async function transferProject(
  input: { appId: number } | { restore: true },
) {
  try {
    const restore = "restore" in input;
    const folder = restore
      ? await choose("Choose a source backup containing projects.json")
      : undefined;
    if (restore && !folder) return false;
    const parent = await choose(
      "Choose a destination outside the source project",
    );
    if (!parent) return false;
    const review: Review = async ({ paths, bytes, files, excluded }) => {
      const response = await dialog.showMessageBox({
        type: "warning",
        message: restore
          ? "Restore a separate source copy?"
          : "Export this source copy?",
        buttons: ["Cancel", restore ? "Restore copy" : "Export copy"],
        defaultId: 0,
        cancelId: 0,
        detail: [
          files +
            " files · " +
            bytes.toLocaleString() +
            " bytes · " +
            excluded +
            " entries excluded",
          "Destination: " + parent,
          "Source can contain sensitive data. Keep the unencrypted folder private. Trust only your own backups. No settings or accounts will be applied.",
          "First paths (" +
            Math.min(paths.length, 20) +
            " of " +
            paths.length +
            ")",
          ...paths.slice(0, 20),
        ].join("\n"),
      });
      return response.response === 1;
    };
    const result =
      "restore" in input
        ? await restoreSet(folder!, parent, "source", review)
        : await appOperationCoordinator.run(
            {
              appId: input.appId,
              operation: "settings:project-transfer",
              resources: [
                readAppResource("app-path"),
                readAppResource("repository"),
                readAppResource("test-files"),
                readAppResource("runtime-config"),
              ],
              refuseWhenRecording: "export a project",
            },
            async () => {
              const row = await db.query.apps.findFirst({
                where: eq(apps.id, input.appId),
              });
              if (!row) throw Error("Missing project");
              const root = getDyadAppPath(row.path);
              const permission = await dialog.showMessageBox({
                type: "warning",
                message: "Inspect project for export?",
                detail:
                  root +
                  "\n\nClose editors and stop the preview first. Check your source for private data.",
                buttons: ["Cancel", "Review files"],
                defaultId: 0,
                cancelId: 0,
              });
              if (permission.response !== 1) return null;
              return saveSet(
                new Map([["project", root]]),
                parent,
                "source",
                review,
              );
            },
          );
    if (result)
      await dialog.showMessageBox({
        type: "info",
        message: restore ? "Source copy restored" : "Source backup created",
        detail:
          result +
          (restore
            ? "\n\nReview the project subfolder before importing it as a new app."
            : "\n\nKeep this entire folder together."),
      });
    return !!result;
  } catch {
    throw new DyadError(
      "Project transfer stopped. Check available space, folder permissions, project activity and backup integrity.",
      DyadErrorKind.Precondition,
    );
  }
}
