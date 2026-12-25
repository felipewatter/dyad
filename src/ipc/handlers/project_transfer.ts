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
  input: ({ appId: number } | { appIds: number[] } | { restore: true }) & {
    password?: string;
  },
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
          input.password
            ? "Password protection enabled. Keep your passphrase separate. Lost passphrases cannot be recovered."
            : "Source can contain sensitive data. Keep the unencrypted folder private. Trust only your own backups. No settings or accounts will be applied.",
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
    const ids =
      "appIds" in input
        ? [...input.appIds].sort((a, b) => a - b)
        : "appId" in input
          ? [input.appId]
          : [];
    const roots = new Map<string, string>();
    async function collect(i: number): Promise<string | null> {
      if (i === ids.length) {
        const permission = await dialog.showMessageBox({
          type: "warning",
          message: "Inspect selected projects for export?",
          detail:
            [...roots].map(([label, path]) => label + " → " + path).join("\n") +
            "\n\nClose editors and stop previews first. Check your source for private data.",
          buttons: ["Cancel", "Review files"],
          defaultId: 0,
          cancelId: 0,
        });
        if (permission.response !== 1) return null;
        return saveSet(
          roots,
          parent!,
          "source",
          review,
          undefined,
          input.password,
        );
      }
      const appId = ids[i];
      const resources = [
        readAppResource("app-path"),
        readAppResource("repository"),
        readAppResource("test-files"),
        readAppResource("runtime-config"),
      ];
      if (appOperationCoordinator.isBusy(appId, resources)) throw Error("Busy");
      return appOperationCoordinator.run(
        {
          appId,
          operation: "settings:project-transfer",
          resources,
          refuseWhenRecording: "export a project",
        },
        async () => {
          const row = await db.query.apps.findFirst({
            where: eq(apps.id, appId),
          });
          if (!row) throw Error("Missing project");
          const root = getDyadAppPath(row.path);
          if ([...roots.values()].includes(root))
            throw Error("Duplicate project");
          roots.set(ids.length === 1 ? "project" : "project-" + appId, root);
          return collect(i + 1);
        },
      );
    }
    const result = restore
      ? await restoreSet(
          folder!,
          parent,
          "source",
          review,
          undefined,
          input.password,
        )
      : await collect(0);
    if (result)
      await dialog.showMessageBox({
        type: "info",
        message: restore ? "Source copy restored" : "Source backup created",
        detail:
          result +
          (restore
            ? "\n\nReview each project folder before importing it as a new app."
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
