import type { ProjectCheck, ProjectCheckAction } from "../types/github";

type Project = Pick<
  ProjectCheck,
  "appId" | "name" | "owner" | "repo" | "branch"
>;
type Outcome = Exclude<
  ProjectCheck["state"],
  "waiting" | "checking" | "cancelled" | "skipped"
>;
const retryable = new Set([
  "busy",
  "unavailable",
  "cancelled",
  "mismatch",
  "dirty",
]);

// One instance per main process. Windows can join an existing run without
// restarting it. A cancelled check retains its claim until its task settles.
export class ProjectChecks {
  private rows: ProjectCheck[] = [];
  private active?: AbortController;
  private started = false;
  constructor(
    private readonly list: () => Project[],
    private readonly check: (
      project: Project,
      signal: AbortSignal,
      startup: boolean,
    ) => Promise<Outcome>,
  ) {}
  request(
    action: ProjectCheckAction,
    excluded: readonly number[] = [],
    onlyAppId?: number,
  ) {
    if (action === "cancel") this.active?.abort();
    if (
      !this.active &&
      (action === "start" ||
        action === "retry" ||
        (action === "startup" && !this.started))
    ) {
      const retry = action === "retry";
      const ids = new Set(
        this.rows.filter((r) => retryable.has(r.state)).map((r) => r.appId),
      );
      const projects = this.list();
      const skipped = new Set(action === "startup" ? excluded : []);
      const previous = new Map(this.rows.map((r) => [r.appId, r]));
      this.rows = projects.flatMap<ProjectCheck>((p) => {
        const old = previous.get(p.appId);
        const same =
          old &&
          old.owner === p.owner &&
          old.repo === p.repo &&
          old.branch === p.branch;
        if (
          action === "start" &&
          onlyAppId !== undefined &&
          p.appId !== onlyAppId
        )
          return same ? [old] : [];
        if (retry && !ids.has(p.appId)) return same ? [old] : [];
        return [
          {
            ...p,
            state: skipped.has(p.appId) ? "skipped" : "waiting",
            checkedAt: same ? old.checkedAt : undefined,
          },
        ];
      });
      this.started = true;
      this.active = new AbortController();
      void this.drain(this.active.signal, action === "startup");
    }
    return {
      running: !!this.active,
      rows: this.rows.map((r) => ({ ...r })),
      canRetry: this.rows.some((r) => retryable.has(r.state)),
    };
  }
  private async drain(signal: AbortSignal, startup: boolean) {
    try {
      for (const row of this.rows) {
        if (row.state !== "waiting") continue;
        if (signal.aborted) {
          row.state = "cancelled";
          continue;
        }
        row.state = "checking";
        try {
          const result = await this.check(
            row,
            AbortSignal.any([signal, AbortSignal.timeout(20000)]),
            startup,
          );
          row.state =
            signal.aborted && result !== "updated" ? "cancelled" : result;
          if (!retryable.has(row.state)) row.checkedAt = Date.now();
        } catch {
          row.state = signal.aborted ? "cancelled" : "unavailable";
        }
      }
    } finally {
      this.active = undefined;
    }
  }
}

type Git = (args: string[]) => Promise<{ stdout: string; exitCode: number }>;
const sha = /^[a-f0-9]{40}$/;
export async function checkBranch(
  project: Project,
  git: Git,
  matches: (url: string) => boolean,
  get: (suffix: string) => Promise<unknown>,
  update?: { fetch: () => Promise<void>; allowed: () => boolean; apply: Git },
): Promise<Outcome> {
  const read = async (args: string[]) => {
    const result = await git(args);
    if (result.exitCode !== 0) throw new Error("Cannot read local repository");
    return result.stdout.trim();
  };
  async function guard(): Promise<"dirty" | "mismatch" | undefined> {
    if (await read(["rev-parse", "--show-prefix"])) return "mismatch";
    if (
      !matches(await read(["remote", "get-url", "origin"])) ||
      (await read(["branch", "--show-current"])) !== project.branch
    )
      return "mismatch";
    if (
      await read([
        "--no-optional-locks",
        "status",
        "--porcelain",
        "--ignore-submodules=none",
        "--untracked-files=normal",
      ])
    )
      return "dirty";
  }
  const initial = await guard();
  if (initial) return initial;
  const local = await read(["rev-parse", "HEAD"]);
  if (!sha.test(local)) return "unavailable";
  const data = (await get(
    "branches/" + encodeURIComponent(project.branch),
  )) as { commit?: { sha?: string } };
  const tip = data?.commit?.sha;
  if (!tip || !sha.test(tip)) return "unavailable";
  async function compare(tip: string): Promise<Outcome> {
    if (tip === local) return "current";
    // GitHub will not know an unpushed local commit. Prefer local ancestry
    // when available. Never fetch objects or update tracking refs here.
    if ((await git(["merge-base", "--is-ancestor", tip, local])).exitCode === 0)
      return "ahead";
    if ((await git(["merge-base", "--is-ancestor", local, tip])).exitCode === 0)
      return "behind";
    if ((await git(["merge-base", local, tip])).exitCode === 0)
      return "diverged";
    const compare = (await get(
      "compare/" + local + "..." + tip + "?per_page=1",
    )) as { status?: string };
    switch (compare?.status) {
      case "ahead":
        return "behind";
      case "behind":
        return "ahead";
      case "diverged":
        return "diverged";
      default:
        return "unavailable";
    }
  }
  const outcome = await compare(tip);
  // The user can edit or switch the app while the provider responds.
  const changed = await guard();
  if (changed) return changed;
  if ((await read(["rev-parse", "HEAD"])) !== local) return "busy";
  if (!update || outcome !== "behind") return outcome;
  if (!update.allowed()) return "busy";
  await update.fetch();
  if (!update.allowed()) return "busy";
  const latest = (await get(
    "branches/" + encodeURIComponent(project.branch),
  )) as { commit?: { sha?: string } };
  if (
    latest?.commit?.sha !== tip ||
    (await git(["merge-base", "--is-ancestor", local, tip])).exitCode !== 0
  )
    return "busy";
  const dirty = await guard();
  if (dirty) return dirty;
  if ((await read(["rev-parse", "HEAD"])) !== local || !update.allowed())
    return "busy";
  // Once started, let Git complete the guarded update even if the queue is cancelled.
  const merged = await update.apply([
    "-c",
    "merge.autoStash=false",
    "-c",
    "submodule.recurse=false",
    "merge",
    "--ff-only",
    "--no-autostash",
    "--no-overwrite-ignore",
    tip,
  ]);
  if (merged.exitCode !== 0) return "unavailable";
  const after = await update.apply(["rev-parse", "HEAD"]);
  return after.exitCode === 0 && after.stdout.trim() === tip
    ? "updated"
    : "unavailable";
}
