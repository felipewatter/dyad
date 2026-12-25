import { useState, useEffect, useMemo } from "react";
import { z } from "zod";
import { ipc } from "@/ipc/types";
import { describeLinkedRemote } from "@/shared/linked_remote";
import { Button } from "@/components/ui/button";

export function nextReviewTime(
  due: number,
  repeat: "daily" | "weekly",
  now: number,
) {
  const next = new Date(due);
  const days = repeat === "daily" ? 1 : 7;
  const elapsed = Math.floor((now - due) / (days * 86400000));
  next.setDate(next.getDate() + Math.max(1, elapsed) * days);
  if (next.getTime() <= now) next.setDate(next.getDate() + days);
  if (!Number.isFinite(next.getTime()) || next.getTime() <= now)
    throw Error("Invalid time");
  return next.getTime();
}
const id = z.string().min(1).max(255);
const candidateSchema = z
  .object({
    appId: z.number().int().positive(),
    owner: id,
    repo: id,
    branch: id,
    sha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    project: id,
    team: id.nullable(),
  })
  .strict();
type Candidate = z.infer<typeof candidateSchema>;
const reviewSchema = z
  .object({
    candidate: candidateSchema,
    due: z.number().int().positive().max(8640000000000000),
    held: z.boolean(),
    repeat: z.enum(["daily", "weekly"]).optional(),
    zone: id,
  })
  .strict();
type Review = z.infer<typeof reviewSchema>;

async function snapshot(appId: number) {
  const app = await ipc.app.getApp(appId);
  const remote = describeLinkedRemote(app);
  if (app.id !== appId || remote?.provider !== "github")
    throw Error("Connection changed");
  const { commitHash } = await ipc.app.getCurrentCommitHash({ appId });
  return candidateSchema.parse({
    appId,
    owner: remote.owner,
    repo: remote.repo,
    branch: remote.branch || "main",
    sha: commitHash,
    project: app.vercelProjectId,
    team: app.vercelTeamId,
  });
}
function matches(a: Candidate, b: Candidate) {
  return (
    a.appId === b.appId &&
    a.owner === b.owner &&
    a.repo === b.repo &&
    a.branch === b.branch &&
    a.sha === b.sha &&
    a.project === b.project &&
    a.team === b.team
  );
}
async function inspect(appId: number) {
  const before = await snapshot(appId);
  // Existing read-only verification checks origin, active branch, remote
  // SHA and a clean worktree. Never request a push or a deployment.
  const remote = await ipc.github.verifyConnection({
    appId,
    requireSynced: true,
  });
  const after = await snapshot(appId);
  if (
    !matches(before, after) ||
    remote.owner !== after.owner ||
    remote.repo !== after.repo ||
    remote.branch !== after.branch
  )
    throw Error("Version changed");
  return after;
}

function load(key: string, appId: number) {
  try {
    const raw = localStorage.getItem(key);
    const review = raw === null ? null : reviewSchema.parse(JSON.parse(raw));
    if (review && review.candidate.appId !== appId)
      throw Error("Wrong project");
    return { raw, review, failed: false };
  } catch {
    return { raw: null, review: null, failed: true };
  }
}

function Version({ candidate: c }: { candidate: Candidate }) {
  return (
    <div className="break-all">
      <div>
        {c.owner}/{c.repo} · {c.branch}
      </div>
      <code>{c.sha}</code>
      <div>
        Vercel · {c.team && c.team + " / "}
        {c.project}
      </div>
    </div>
  );
}

// A reminder for human review only. Stored data never authorizes a release.
export function ReleaseReview({
  appId,
  linked,
}: {
  appId: number;
  linked: boolean;
}) {
  const key = "dyad:release-review:v1:" + appId;
  const [saved, setSaved] = useState(() => load(key, appId));
  const { review } = saved;
  const [draft, setDraft] = useState<Candidate | null>(null);
  const [when, setWhen] = useState("");
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [repeat, setRepeat] = useState<"daily" | "weekly" | undefined>();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const due = new Date(when).getTime();
  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (event.key === key || event.key === null) {
        setSaved(load(key, appId));
        setDraft(null);
        setMessage("Schedule updated in another window.");
      }
    };
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, [appId, key]);
  useEffect(() => {
    if (!review || review.held) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, [review]);
  if (!linked && !review && !saved.failed) return null;

  async function save(next: Review | null) {
    // Serialize competing windows and reject stale writes, including cancels.
    await navigator.locks.request(key, () => {
      if (localStorage.getItem(key) !== saved.raw)
        throw Error("Schedule changed");
      if (next)
        localStorage.setItem(key, JSON.stringify(reviewSchema.parse(next)));
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event("dyad-release-review-change"));
      setSaved(load(key, appId));
      setDraft(null);
      setWhen("");
    });
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch {
      setDraft(null);
      setSaved(load(key, appId));
      setMessage(
        "Could not confirm this review. Check the schedule, repository sync, target and local storage, then try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (
      !draft ||
      !matches(draft, await inspect(appId)) ||
      !Number.isFinite(due) ||
      due <= Date.now()
    )
      throw Error("Outdated");
    await save({ candidate: draft, due, zone, held: false, repeat });
  }
  async function recheck() {
    if (!review || !matches(review.candidate, await inspect(appId)))
      throw Error("Changed");
    await save({ ...review, held: false });
    setMessage(
      "Version and destination matched at " +
        new Date().toLocaleString() +
        ". Review again before publishing.",
    );
  }
  async function advance() {
    if (
      !review?.repeat ||
      zone !== review.zone ||
      review.held ||
      review.due > Date.now()
    )
      throw Error("Unavailable");
    const fresh = await inspect(appId);
    if (!matches(fresh, review.candidate)) throw Error("Changed");
    await save({
      ...review,
      due: nextReviewTime(review.due, review.repeat, Date.now()),
    });
  }
  const status = review?.held
    ? "On hold"
    : review && now >= review.due
      ? "Review due"
      : "Scheduled";
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Release review{review && " · " + status}
      </summary>
      <p className="my-2">
        Local reminder in this panel only. Publishing always requires a separate
        manual action.
      </p>
      {saved.failed ? (
        <p role="alert">Saved review unavailable. Local data left unchanged.</p>
      ) : (
        <fieldset disabled={busy} className="space-y-2 min-w-0">
          {review && (
            <>
              <Version candidate={review.candidate} />
              {review.repeat && (
                <p>
                  Repeat review: {review.repeat}. Each reminder requires review.
                  This does not authorize a deployment.
                </p>
              )}
              {review.repeat && linked && !review.held && now >= review.due && (
                <Button
                  disabled={zone !== review.zone}
                  onClick={() => void run(advance)}
                >
                  Verify and schedule next review
                </Button>
              )}
              <p>
                {new Date(review.due).toLocaleString()} ({zone}) · Scheduled in{" "}
                {review.zone}
              </p>
              <div className="flex flex-wrap gap-2">
                {linked && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void run(recheck)}
                  >
                    {review.held ? "Recheck and resume" : "Recheck version"}
                  </Button>
                )}
                {!review.held && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void run(() => save({ ...review, held: true }))
                    }
                  >
                    Hold
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void run(() => save(null))}
                >
                  Cancel review
                </Button>
              </div>
            </>
          )}
          {linked && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void run(async () => setDraft(await inspect(appId)))
              }
            >
              Check current version
            </Button>
          )}
          {linked && draft && (
            <div className="space-y-2">
              <Version candidate={draft} />
              <label className="block">
                Review time ({zone})
                <input
                  className="block border rounded p-2 bg-background"
                  type="datetime-local"
                  value={when}
                  onChange={(e) => setWhen(e.target.value)}
                />
              </label>
              <label>
                Review recurrence
                <select
                  value={repeat ?? ""}
                  onChange={(e) =>
                    setRepeat(
                      e.target.value === "daily"
                        ? "daily"
                        : e.target.value === "weekly"
                          ? "weekly"
                          : undefined,
                    )
                  }
                >
                  <option value="">Once</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                </select>
              </label>
              {Number.isFinite(due) && (
                <p>
                  {new Date(due).toLocaleString()} ·{" "}
                  {new Date(due).toISOString()}
                </p>
              )}
              <Button
                type="button"
                size="sm"
                disabled={!Number.isFinite(due) || due <= Date.now()}
                onClick={() => void run(confirm)}
              >
                {review ? "Replace scheduled review" : "Schedule review"}
              </Button>
            </div>
          )}
          <p role="status">{busy ? "Checking…" : message}</p>
        </fieldset>
      )}
    </details>
  );
}

export function ReleaseQueue({
  apps,
  openApp,
}: {
  apps: ReadonlyArray<{ id: number; name: string }>;
  openApp: (id: number) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => {
      setRevision((value) => value + 1);
      setNow(Date.now());
    };
    const remote = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith("dyad:release-review:v1:"))
        update();
    };
    window.addEventListener("storage", remote);
    window.addEventListener("dyad-release-review-change", update);
    return () => {
      window.removeEventListener("storage", remote);
      window.removeEventListener("dyad-release-review-change", update);
    };
  }, []);
  const list = useMemo(() => {
    // Refresh only when the loaded app list or local schedules change.
    const rows = apps
      .flatMap((app) => {
        const { review } = load("dyad:release-review:v1:" + app.id, app.id);
        return review ? [{ app, review }] : [];
      })
      .sort(
        (a, b) =>
          Number(a.review.held) - Number(b.review.held) ||
          a.review.due - b.review.due ||
          a.app.id - b.app.id,
      );
    const counts = new Map<string, number>();
    const target = ({ owner, repo, branch, project, team }: Candidate) =>
      JSON.stringify([
        owner.toLowerCase(),
        repo.toLowerCase(),
        branch,
        project,
        team,
      ]);
    for (const { review } of rows) {
      const key = target(review.candidate);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return {
      revision,
      rows: rows.map((row) => ({
        ...row,
        shared: (counts.get(target(row.review.candidate)) ?? 0) > 1,
      })),
    };
  }, [apps, revision]);
  const next = list.rows.find(({ review }) => !review.held && review.due > now)
    ?.review.due;
  useEffect(() => {
    if (!next) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2147483647, Math.max(1, next - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [next, now]);
  if (!list.rows.length) return null;
  const due = list.rows.filter(
    ({ review }) => !review.held && review.due <= now,
  ).length;
  return (
    <details className="mx-2 rounded border p-2 text-xs">
      <summary className="cursor-pointer font-medium">
        Release reviews · {due} due of {list.rows.length}
      </summary>
      <p className="my-2">
        Open a project and recheck in Publish. Nothing publishes automatically.
      </p>
      <ol className="max-h-64 divide-y overflow-y-auto scrollbar-on-hover">
        {list.rows.map(({ app, review, shared }) => (
          <li key={app.id}>
            <button
              type="button"
              className="w-full py-2 text-left break-words hover:bg-accent"
              onClick={() => openApp(app.id)}
            >
              <strong>{app.name}</strong> ·{" "}
              {review.held
                ? "On hold"
                : review.due <= now
                  ? "Due"
                  : "Scheduled"}
              <span className="block">
                {new Date(review.due).toLocaleString()} ·{" "}
                {review.candidate.sha.slice(0, 10)}
              </span>
              {shared && (
                <span className="block">
                  Shared target. Review both schedules before publishing.
                </span>
              )}
            </button>
          </li>
        ))}
      </ol>
    </details>
  );
}
