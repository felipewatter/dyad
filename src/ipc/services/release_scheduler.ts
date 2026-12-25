import { randomUUID, createHash } from "node:crypto";
import {
  existsSync,
  readdirSync,
  unlinkSync,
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
type Job = { record: PublishRecord; appId: number };
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function destination(t: Candidate) {
  return digest([
    t.account,
    t.project,
    t.repoId,
    t.owner,
    t.repo,
    t.team,
    t.branch,
  ]);
}
function permission(appId: number, r: PublishRecord) {
  return (
    "dyad-release-v1:" +
    digest([
      appId,
      r.id,
      r.due,
      r.sha,
      r.project,
      r.projectId,
      r.binding,
      r.destination,
    ])
  );
}
type Outcome = "ready" | "building" | "failed" | "stopped";
interface Dependencies {
  inspect: (appId: number) => Promise<Candidate>;
  approve: (
    target: Candidate,
    due: number,
    previous?: Readonly<PublishRecord>,
  ) => Promise<boolean | "restart">;
  protect?: (value: string) => Buffer;
  open?: (value: Buffer) => string;
  observe?: (
    appId: number,
    record: Readonly<PublishRecord>,
  ) => Promise<Outcome>;
  locate?: (appId: number, record: Readonly<PublishRecord>) => Promise<string>;
  send: (target: Candidate, id: string) => Promise<string | void>;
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
// Ordinary queue records never authorize a send. Restart consent additionally
// requires a separate OS-protected grant for this exact job, consumed before
// revalidation. A write-once receipt survives an interrupted POST.
export class ReleaseScheduler {
  private jobs = new Map<number, Job>();
  private scheduling = new Set<number>();
  private running = false;
  private watching = new Map<number, { id: string; next: number }>();
  constructor(private deps: Dependencies) {
    if (!existsSync(deps.folder)) return;
    for (const name of readdirSync(deps.folder)) {
      if (!/^[1-9]\d*\.json$/.test(name)) continue;
      const appId = Number(name.slice(0, -5));
      if (!Number.isSafeInteger(appId)) continue;
      try {
        const record = this.read(appId);
        if (!record) continue;
        if (
          record.status === "sending" &&
          record.submittedAt !== undefined &&
          deps.locate
        ) {
          record.status = "locating";
          this.save(appId, record);
        }
        if (["submitted", "building", "locating"].includes(record.status)) {
          this.watch(appId, record);
          continue;
        }
        if (record.status !== "queued" || !record.restart) continue;
        const file = this.grant(record);
        if (
          record.binding &&
          record.destination &&
          record.projectId &&
          this.deps.open &&
          record.due > deps.now() - 15 * minute &&
          record.due <= deps.now() + 7 * 24 * 60 * minute &&
          existsSync(file) &&
          deps.open?.(readFileSync(file)) === permission(appId, record)
        ) {
          this.jobs.set(appId, { appId, record });
        } else {
          this.revoke(record);
          this.save(appId, { ...record, status: "held" });
        }
      } catch {
        // Corrupt or locked grants are never treated as current consent.
        try {
          const record = this.read(appId);
          if (record?.status === "queued")
            this.save(appId, { ...record, status: "held" });
        } catch {
          /* Skip this unreadable record only. */
        }
      }
    }
  }
  private grant(record: PublishRecord) {
    return join(this.deps.folder, record.id + ".approval");
  }
  private revoke(record: PublishRecord) {
    if (record.restart && existsSync(this.grant(record)))
      unlinkSync(this.grant(record));
  }
  private watch(appId: number, record: PublishRecord) {
    if (
      this.deps.observe &&
      (record.deployment ||
        (record.status === "locating" && this.deps.locate)) &&
      record.submittedAt !== undefined
    )
      this.watching.set(appId, {
        id: record.id,
        next: this.deps.now() + 30000,
      });
  }
  private async reconcile() {
    if (!this.deps.observe) return;
    for (const [appId, item] of this.watching) {
      if (item.next > this.deps.now()) continue;
      item.next = this.deps.now() + 30000;
      try {
        const record = this.read(appId);
        if (
          !record ||
          record.id !== item.id ||
          record.submittedAt === undefined ||
          !["submitted", "building", "locating"].includes(record.status)
        ) {
          this.watching.delete(appId);
          continue;
        }
        const age = this.deps.now() - record.submittedAt;
        if (
          record.status === "locating" &&
          this.deps.locate &&
          age >= 0 &&
          age < 60 * minute
        ) {
          const deployment = await this.deps.locate(appId, record);
          if (
            this.watching.get(appId) === item &&
            this.read(appId)?.id === item.id
          )
            this.save(appId, { ...record, deployment, status: "submitted" });
          continue;
        }
        const state =
          age < 0 || age >= 60 * minute
            ? "uncertain"
            : await this.deps.observe(appId, record);
        if (
          this.watching.get(appId) !== item ||
          this.read(appId)?.id !== item.id
        )
          continue;
        if (record.status !== state)
          this.save(appId, { ...record, status: state });
        if (state !== "building") this.watching.delete(appId);
      } catch {
        // Only repeat the read. The original POST must never be retried.
        item.next = this.deps.now() + minute;
      }
    }
  }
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
    const stored = this.read(appId);
    if (!stored) return null;
    if (stored.status === "queued" || stored.status === "checking")
      stored.status = "held";
    if (stored.status === "sending") stored.status = "uncertain";
    return stored;
  }
  private read(appId: number) {
    if (!existsSync(this.path(appId))) return null;
    return publishRecord.parse(
      JSON.parse(readFileSync(this.path(appId), "utf8")),
    );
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
      this.revoke(active.record);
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
        this.revoke(active.record);
        this.jobs.delete(appId);
        active.record.status = "held";
        this.save(appId, active.record);
      }
    };
    try {
      const target = await this.deps.inspect(appId);
      const binding = digest(target);
      if (
        previous &&
        (previous.binding !== binding || previous.sha !== target.sha)
      )
        unavailable();
      // A replacement may move the time or revision, never the destination.
      if (
        target.appId !== appId ||
        (active && destination(target) !== active.record.destination)
      )
        unavailable();
      const blocked = () =>
        (previous !== null && this.status(appId)?.id !== previous.id) ||
        this.jobs.get(appId) !== active ||
        !validTime() ||
        existsSync(this.receipt(target)) ||
        [...this.jobs.values()].some(
          (j) => j !== active && j.record.projectId === target.project,
        );
      if (blocked()) unavailable();
      const approval = await this.deps.approve(
        target,
        due,
        active ? { ...active.record } : undefined,
      );
      if (!approval) {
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
        projectId: target.project,
        destination: destination(target),
        restart: approval === "restart",
        status: "queued",
      };
      if (record.restart) {
        if (!this.deps.protect || !this.deps.open) unavailable();
        const value = permission(appId, record);
        const sealed = this.deps.protect(value);
        if (this.deps.open(sealed) !== value || blocked()) unavailable();
        writeFileSync(this.grant(record), sealed, {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
      }
      try {
        if (active) this.revoke(active.record);
        this.save(appId, record);
      } catch (error) {
        this.revoke(record);
        throw error;
      }
      this.watching.delete(appId);
      this.jobs.set(appId, { appId, record });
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
        const { record, appId } = job;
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
          if (record.restart && !existsSync(this.grant(record))) unavailable();
          this.revoke(record);
          record.status = "checking";
          if (!timely()) unavailable();
          const target = await this.deps.inspect(appId);
          if (!current()) continue;
          if (digest(target) !== record.binding || !timely()) unavailable();
          record.status = "sending";
          record.submittedAt = this.deps.now();
          this.save(appId, record);
          writeFileSync(this.receipt(target), record.id, {
            mode: 0o600,
            flag: "wx",
            flush: true,
          });
          attempted = true;
          const deployment = await this.deps.send(target, record.id);
          record.status = "submitted";
          if (deployment) {
            record.deployment = deployment;
            record.submittedAt = this.deps.now();
            this.watch(appId, record);
          }
        } catch {
          if (attempted && this.deps.locate && this.deps.observe) {
            record.status = "locating";
            this.watch(appId, record);
          } else record.status = attempted ? "uncertain" : "held";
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
      await this.reconcile();
    } finally {
      this.running = false;
    }
  }
}
