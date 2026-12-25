import { app, dialog, safeStorage } from "electron";
import { join } from "node:path";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { readSettings } from "../../main/settings";
import { db } from "../../db";
import { apps } from "../../db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import { getGitHubApiBase } from "../utils/github_endpoints";
import { VERCEL_API_BASE } from "../utils/vercel_utils";
import { verifyGithubConnection } from "./github_handlers";
import {
  ReleaseScheduler,
  type Candidate,
} from "../services/release_scheduler";
import type { PublishRecord, PublishRequest } from "../types/vercel";

const identifier = z.string().regex(/^[a-zA-Z0-9_.-]{1,200}$/);
const hash = z.string().regex(/^[a-f0-9]{40}$/);
const projectSchema = z.object({
  id: identifier,
  accountId: identifier,
  name: identifier,
  rootDirectory: z.null().optional(),
  link: z.object({
    type: z.literal("github"),
    org: identifier,
    repo: identifier,
    repoId: z.number().int().positive(),
    productionBranch: identifier,
  }),
  targets: z.object({ production: z.object({ id: identifier }) }),
});
function stop(): never {
  throw new DyadError(
    "Release conditions could not be confirmed. Check GitHub and Vercel before trying again.",
    DyadErrorKind.Precondition,
  );
}
async function api(url: string, token: string | undefined, body?: object) {
  if (!token) stop();
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) stop();
  return response.json() as Promise<unknown>;
}
function scoped(url: string, team: string | null) {
  const endpoint = new URL(VERCEL_API_BASE + url);
  if (team) endpoint.searchParams.set("teamId", team);
  return endpoint.href;
}
export async function inspectCandidate(appId: number): Promise<Candidate> {
  const row = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
  if (!row?.vercelProjectId) stop();
  const team = row.vercelTeamId ?? null;
  const project = identifier.parse(row.vercelProjectId);
  const settings = readSettings(),
    vercel = settings.vercelAccessToken?.value;
  const gh = settings.githubAccessToken?.value;
  const owner = identifier.parse(row.githubOrg),
    repo = identifier.parse(row.githubRepo),
    branch = identifier.parse(row.githubBranch || "main");
  let verified = "";
  await verifyGithubConnection({
    appId,
    requireSynced: true,
    onVerified: (value) => {
      verified = value;
    },
  });
  const sha = hash.parse(verified);
  const base = getGitHubApiBase() + "/repos/" + owner + "/" + repo;
  const [projectInfo, history, config, checks, statuses, repository] =
    await Promise.all([
      api(scoped("/v9/projects/" + project, team), vercel),
      api(
        scoped(
          "/v7/deployments?projectId=" + project + "&target=production&limit=5",
          team,
        ),
        vercel,
      ),
      api(base + "/contents/vercel.json?ref=" + sha, gh),
      api(base + "/commits/" + sha + "/check-runs?per_page=100", gh),
      api(base + "/commits/" + sha + "/status?per_page=100", gh),
      api(base, gh),
    ]);
  const link = projectSchema.parse(projectInfo);
  const repoId = z
    .object({ id: z.number().int().positive() })
    .parse(repository).id;
  if (
    link.id !== project ||
    (team && link.accountId !== team) ||
    link.link.repoId !== repoId ||
    link.link.org !== owner ||
    link.link.repo !== repo ||
    link.link.productionBranch !== branch
  )
    stop();
  const file = z
    .object({
      type: z.literal("file"),
      encoding: z.literal("base64"),
      content: z.string().max(100000),
    })
    .parse(config);
  z.object({ git: z.object({ deploymentEnabled: z.literal(false) }) }).parse(
    JSON.parse(Buffer.from(file.content, "base64").toString("utf8")),
  );
  const runs = z
    .object({
      total_count: z.number().int(),
      check_runs: z.array(
        z.object({
          head_sha: z.literal(sha),
          status: z.literal("completed"),
          conclusion: z.literal("success"),
        }),
      ),
    })
    .parse(checks);
  const combined = z
    .object({
      sha: z.literal(sha),
      total_count: z.number().int().nonnegative(),
      state: z.string(),
    })
    .parse(statuses);
  if (
    runs.total_count !== runs.check_runs.length ||
    (!runs.total_count && !combined.total_count) ||
    (combined.total_count > 0 && combined.state !== "success")
  )
    stop();
  const { deployments } = z
    .object({
      deployments: z
        .array(
          z.object({
            uid: identifier,
            target: z.literal("production"),
            readyState: z.string(),
            meta: z.object({ githubCommitSha: hash }),
          }),
        )
        .min(1),
    })
    .parse(history);
  const production = link.targets.production.id;
  if (
    deployments[0].uid !== production ||
    deployments[0].readyState !== "READY" ||
    deployments.some((d) => d.meta.githubCommitSha === sha)
  )
    stop();
  const comparison = z.object({ status: z.literal("ahead") });
  comparison.parse(
    await api(
      base + "/compare/" + deployments[0].meta.githubCommitSha + "..." + sha,
      gh,
    ),
  );
  let finalHead = "";
  const verifiedRepo = await verifyGithubConnection({
    appId,
    requireSynced: true,
    onVerified: (value) => {
      finalHead = value;
    },
  });
  const latest = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
  if (
    verifiedRepo.repo !== repo ||
    verifiedRepo.owner !== owner ||
    verifiedRepo.branch !== branch ||
    finalHead !== sha ||
    latest?.vercelProjectId !== project ||
    (latest.vercelTeamId ?? null) !== team ||
    readSettings().vercelAccessToken?.value !== vercel
  )
    stop();
  return {
    appId,
    owner,
    repo,
    branch,
    sha,
    project,
    team,
    account: link.accountId,
    name: link.name,
    production,
    repoId,
  };
}
export async function sendRelease(t: Candidate, id: string) {
  const response = await api(
    scoped("/v13/deployments", t.team),
    readSettings().vercelAccessToken?.value,
    {
      name: t.name,
      project: t.project,
      target: "production",
      meta: { dyadReleaseId: id },
      gitSource: { type: "github", repoId: t.repoId, ref: t.sha, sha: t.sha },
    },
  );
  return z
    .object({
      id: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
      projectId: z.literal(t.project),
      target: z.literal("production"),
      meta: z.object({ githubCommitSha: z.literal(t.sha) }),
    })
    .parse(response).id;
}
// A lost submission response may still correspond to a real build. Match the
// random job ID as well as the exact source, project and production target.
// Never infer ownership from the latest build or from a commit alone.
export async function locateRelease(
  appId: number,
  record: Readonly<PublishRecord>,
) {
  const row = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
  if (!row?.vercelProjectId || row.vercelProjectId !== record.projectId) stop();
  const query = new URLSearchParams({
    projectId: row.vercelProjectId,
    target: "production",
    limit: "100",
    "meta-dyadReleaseId": record.id,
  });
  const result = await api(
    scoped("/v7/deployments?" + query, row.vercelTeamId ?? null),
    readSettings().vercelAccessToken?.value,
  );
  const list = z
    .object({
      deployments: z.array(
        z.object({
          uid: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
          projectId: z.string().optional(),
          target: z.string().nullable(),
          meta: z
            .object({
              githubCommitSha: z.string().optional(),
              dyadReleaseId: z.string().optional(),
            })
            .optional(),
        }),
      ),
    })
    .parse(result);
  const matches = list.deployments.filter(
    (d) => d.meta?.dyadReleaseId === record.id,
  );
  const [match] = matches;
  if (
    matches.length !== 1 ||
    (match.projectId !== undefined && match.projectId !== record.projectId) ||
    match.target !== "production" ||
    match.meta?.githubCommitSha !== record.sha
  )
    stop();
  return match.uid;
}
export async function observeRelease(
  appId: number,
  record: Readonly<PublishRecord>,
) {
  const row = await db.query.apps.findFirst({ where: eq(apps.id, appId) });
  if (
    !row?.vercelProjectId ||
    row.vercelProjectId !== record.projectId ||
    !record.deployment
  )
    stop();
  const id = z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,200}$/)
    .parse(record.deployment);
  const result = await api(
    scoped("/v13/deployments/" + id, row.vercelTeamId ?? null),
    readSettings().vercelAccessToken?.value,
  );
  const { readyState } = z
    .object({
      id: z.literal(id),
      projectId: z.literal(row.vercelProjectId),
      target: z.literal("production"),
      meta: z.object({ githubCommitSha: z.literal(record.sha) }),
      readyState: z.enum([
        "INITIALIZING",
        "QUEUED",
        "BUILDING",
        "READY",
        "ERROR",
        "CANCELED",
      ]),
    })
    .parse(result);
  switch (readyState) {
    case "READY":
      return "ready" as const;
    case "ERROR":
      return "failed" as const;
    case "CANCELED":
      return "stopped" as const;
    default:
      return "building" as const;
  }
}
function protectedStorage() {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" ||
      ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(
        safeStorage.getSelectedStorageBackend(),
      ))
  );
}
let scheduler: ReleaseScheduler | undefined;
export function startScheduledPublish() {
  if (!scheduler) {
    scheduler = new ReleaseScheduler({
      folder: join(app.getPath("userData"), "scheduled-releases"),
      now: Date.now,
      inspect: inspectCandidate,
      send: sendRelease,
      observe: observeRelease,
      locate: locateRelease,
      protect: (value) => {
        if (!protectedStorage()) stop();
        return safeStorage.encryptString(value);
      },
      open: (bytes) => {
        if (!protectedStorage()) stop();
        return safeStorage.decryptString(bytes);
      },
      approve: async (t, due, previous) => {
        const restart = protectedStorage();
        const answer = await dialog.showMessageBox({
          type: "warning",
          message: previous
            ? "Replace the scheduled production release?"
            : "Schedule one automatic production deployment?",
          detail: [
            ...(previous
              ? [
                  "Currently scheduled: " +
                    previous.sha +
                    " at " +
                    new Date(previous.due).toString(),
                  "Cancel keeps the old release unless its time passes during review. In that case it is put on hold.",
                  "Replacement:",
                ]
              : []),
            t.owner + "/" + t.repo + " · " + t.branch,
            t.sha,
            "Vercel production · " + t.name + " (" + t.project + ")",
            "Account " + t.account,
            new Date(due).toString(),
            new Date(due).toISOString(),
            "Confirm that required reviews and checks are complete and no other pipeline will publish this version. Dyad must be running within 15 minutes of the scheduled time.",
            ...(restart
              ? [
                  "The restart option lets this device publish this exact version once after reopening Dyad, without asking again.",
                ]
              : ["Restarting requires new approval."]),
          ].join("\n"),
          buttons: [
            "Cancel",
            "Approve for this session",
            ...(restart ? ["Approve once across restarts"] : []),
          ],
          cancelId: 0,
          defaultId: 0,
        });
        return restart && answer.response === 2
          ? "restart"
          : answer.response === 1;
      },
    });
    const timer = setInterval(() => {
      void scheduler?.tick();
    }, 10000);
    timer.unref();
    app.once("before-quit", () => clearInterval(timer));
  }
  return scheduler;
}
export async function handleScheduledPublish(request: PublishRequest) {
  try {
    return await startScheduledPublish().handle(request);
  } catch {
    stop();
  }
}
