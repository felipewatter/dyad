import { useState, useEffect } from "react";
import { z } from "zod";
import { ipc } from "@/ipc/types";
import { describeLinkedRemote } from "@/shared/linked_remote";
import { Button } from "@/components/ui/button";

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
    await save({ candidate: draft, due, zone, held: false });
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
