import { randomUUID, createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  publishRecord,
  type PublishRecord,
  type PublishRequest,
} from "../types/vercel";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";

export interface Candidate {
  appId: number;
  owner: string;
  repo: string;
  branch: string;
  sha: string;
  project: string;
  team: string | null;
  account: string;
  name: string;
  production: string;
  repoId: number;
}
type Job = { record: PublishRecord; target: Candidate };
interface Dependencies {
  inspect: (appId: number) => Promise<Candidate>;
  approve: (
    target: Candidate,
    due: number,
    previous?: Readonly<PublishRecord>,
  ) => Promise<boolean>;
  send: (target: Candidate) => Promise<void>;
  now: () => number;
  folder: string;
}
const minute = 60000;
function unavailable(): never {
  throw new DyadError(
    "Review checks, the deployment target and release time before scheduling again.",
    DyadErrorKind.Precondition,
  );
}
// A record on disk is informational only. Only an approval in this process can
// create a runnable job. A write-once receipt survives an interrupted POST.
export class ReleaseScheduler {
  private jobs = new Map<number, Job>();
  private scheduling = new Set<number>();
  private running = false;
  constructor(private deps: Dependencies) {}
  private path(id: number) {
    return join(this.deps.folder, String(id) + ".json");
  }
  private receipt(t: Candidate) {
    const key = createHash("sha256")
      .update(JSON.stringify([t.account, t.project, t.sha]))
      .digest("hex");
    return join(this.deps.folder, key + ".attempt");
  }
  private save(appId: number, record: PublishRecord) {
    const dest = this.path(appId);
    mkdirSync(this.deps.folder, { recursive: true, mode: 0o700 });
    const tmp = dest + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(record), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    renameSync(tmp, dest);
  }
  private status(appId: number) {
    const active = this.jobs.get(appId);
    if (active) return { ...active.record };
    if (!existsSync(this.path(appId))) return null;
    const stored = publishRecord.parse(
      JSON.parse(readFileSync(this.path(appId), "utf8")),
    );
    if (stored.status === "queued" || stored.status === "checking")
      stored.status = "held";
    if (stored.status === "sending") stored.status = "uncertain";
    return stored;
  }
  async handle(request: PublishRequest): Promise<PublishRecord | null> {
    const { appId } = request;
    if (request.action === "status") return this.status(appId);
    const active = this.jobs.get(appId);
    if (request.action === "cancel" || request.action === "hold") {
      if (
        !active ||
        active.record.id !== request.id ||
        active.record.status === "sending"
      )
        unavailable();
      this.jobs.delete(appId);
      active.record.status = request.action === "hold" ? "held" : "cancelled";
      this.save(appId, active.record);
      return { ...active.record };
    }
    const { due } = request;
    const validTime = () =>
      due > this.deps.now() && due - this.deps.now() <= 7 * 24 * 60 * minute;
    if (!validTime() || this.scheduling.has(appId)) unavailable();
    if (request.action === "replace") {
      if (
        !active ||
        active.record.id !== request.id ||
        active.record.status !== "queued" ||
        active.record.due <= this.deps.now()
      )
        unavailable();
    } else if (active) unavailable();
    const previous = request.action === "resume" ? this.status(appId) : null;
    if (
      request.action === "resume" &&
      (!previous ||
        previous.id !== request.id ||
        previous.status !== "held" ||
        !previous.binding)
    )
      unavailable();
    this.scheduling.add(appId);
    const holdExpired = () => {
      if (
        active &&
        this.jobs.get(appId) === active &&
        active.record.due <= this.deps.now()
      ) {
        this.jobs.delete(appId);
        active.record.status = "held";
        this.save(appId, active.record);
      }
    };
    try {
      const target = await this.deps.inspect(appId);
      const binding = createHash("sha256")
        .update(JSON.stringify(target))
        .digest("hex");
      if (
        previous &&
        (previous.binding !== binding || previous.sha !== target.sha)
      )
        unavailable();
      // A replacement may move the time or revision, never the destination.
      if (
        target.appId !== appId ||
        (active &&
          (
            [
              "account",
              "project",
              "repoId",
              "owner",
              "repo",
              "team",
              "branch",
            ] as const
          ).some((k) => target[k] !== active.target[k]))
      )
        unavailable();
      const blocked = () =>
        (previous !== null && this.status(appId)?.id !== previous.id) ||
        this.jobs.get(appId) !== active ||
        !validTime() ||
        existsSync(this.receipt(target)) ||
        [...this.jobs.values()].some(
          (j) => j !== active && j.target.project === target.project,
        );
      if (blocked()) unavailable();
      if (
        !(await this.deps.approve(
          target,
          due,
          active ? { ...active.record } : undefined,
        ))
      ) {
        holdExpired();
        return this.status(appId);
      }
      if (blocked()) unavailable();
      const record: PublishRecord = {
        id: randomUUID(),
        binding,
        due,
        sha: target.sha,
        project: target.name,
        status: "queued",
      };
      this.save(appId, record);
      this.jobs.set(appId, { target, record });
      return { ...record };
    } finally {
      this.scheduling.delete(appId);
      holdExpired();
    }
  }
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const due = [...this.jobs.values()].sort(
        (a, b) => a.record.due - b.record.due,
      );
      for (const job of due) {
        const { record, target } = job;
        const { appId } = target;
        const current = () => this.jobs.get(appId) === job;
        if (
          !current() ||
          this.scheduling.has(appId) ||
          record.due > this.deps.now()
        )
          continue;
        const timely = () =>
          this.deps.now() >= record.due &&
          this.deps.now() - record.due < 15 * minute;
        let attempted = false;
        try {
          record.status = "checking";
          if (!timely()) unavailable();
          const live = await this.deps.inspect(appId);
          if (!current()) continue;
          if (JSON.stringify(live) !== JSON.stringify(target) || !timely())
            unavailable();
          record.status = "sending";
          this.save(appId, record);
          writeFileSync(this.receipt(target), record.id, {
            mode: 0o600,
            flag: "wx",
            flush: true,
          });
          attempted = true;
          await this.deps.send(target);
          record.status = "submitted";
        } catch {
          record.status = attempted ? "uncertain" : "held";
        } finally {
          if (current()) {
            this.jobs.delete(appId);
            try {
              this.save(appId, record);
            } catch {
              // The last durable state is non-runnable even if storage is now full.
            }
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
