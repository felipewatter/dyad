import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { checkBranch, ProjectChecks } from "./github_project_checks";

const app = {
  appId: 1,
  name: "First",
  owner: "test",
  repo: "app",
  branch: "topic/ui",
};
const list = () => [app, { ...app, appId: 2, name: "Second" }];
it("shares a single queue, isolates errors and retries just the failures", async () => {
  const calls: number[] = [];
  const checks = new ProjectChecks(list, async (p) => {
    calls.push(p.appId);
    if (calls.length === 1) throw Error("offline");
    return "current";
  });
  const first = checks.request("startup");
  expect(checks.request("startup").rows.map((r) => r.state)).toEqual([
    "checking",
    "waiting",
  ]);
  expect(calls).toEqual([1]);
  await vi.waitFor(() => expect(checks.request("status").running).toBe(false));
  expect(checks.request("startup").rows.map((r) => r.state)).toEqual([
    "unavailable",
    "current",
  ]);
  checks.request("retry");
  await vi.waitFor(() => expect(checks.request("status").canRetry).toBe(false));
  expect(calls).toEqual([1, 2, 1]);
  expect(first.rows[0].state).toBe("checking");
});
it("aborts the current request and skips queued work", async () => {
  const check = vi.fn(
    (_app: typeof app, signal: AbortSignal) =>
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(Error("cancel"))),
      ),
  );
  const queue = new ProjectChecks(list, check);
  queue.request("start");
  queue.request("cancel");
  await vi.waitFor(() =>
    expect(queue.request("status").rows.map((r) => r.state)).toEqual([
      "cancelled",
      "cancelled",
    ]),
  );
  expect(check).toHaveBeenCalledTimes(1);
});
it("compares real histories without moving HEAD or touching untracked files", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "dyad-queue-"));
  const run = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const read = async (args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    return { exitCode: r.status ?? 1, stdout: r.stdout };
  };
  const commit = (name: string) =>
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--allow-empty",
      "-m",
      name,
    );
  try {
    run("init", "-b", app.branch);
    run("remote", "add", "origin", "https://github.com/test/app.git");
    commit("base");
    const base = run("rev-parse", "HEAD");
    commit("next");
    const next = run("rev-parse", "HEAD");
    let tip = base;
    const get = vi.fn(async (path: string) =>
      path.startsWith("compare/")
        ? { status: "ahead" }
        : { commit: { sha: tip } },
    );
    const check = () =>
      checkBranch(
        app,
        read,
        (url) => url === "https://github.com/test/app.git",
        get,
      );
    expect(await check()).toBe("ahead");
    expect(get).toHaveBeenCalledWith("branches/topic%2Fui");
    tip = next;
    expect(await check()).toBe("current");
    run("checkout", "-q", "--detach", base);
    expect(await check()).toBe("mismatch");
    run("checkout", "-q", "-B", app.branch);
    expect(await check()).toBe("behind");
    const update = {
      fetch: vi.fn(async () => {}),
      allowed: () => true,
      apply: read,
    };
    expect(
      await checkBranch(app, read, () => true, get, {
        ...update,
        allowed: () => false,
      }),
    ).toBe("busy");
    expect(update.fetch).not.toHaveBeenCalled();
    expect(
      await checkBranch(app, read, () => true, get, {
        ...update,
        fetch: async () => {
          tip = base;
        },
      }),
    ).toBe("busy");
    expect(run("rev-parse", "HEAD")).toBe(base);
    tip = next;
    expect(await checkBranch(app, read, () => true, get, update)).toBe(
      "updated",
    );
    expect(run("rev-parse", "HEAD")).toBe(next);
    run("checkout", "-q", "--detach", base);
    run("checkout", "-q", "-B", app.branch);
    commit("other");
    expect(await check()).toBe("diverged");
    tip = "a".repeat(40);
    expect(await check()).toBe("behind");
    const head = run("rev-parse", "HEAD");
    get.mockClear();
    writeFileSync(join(cwd, "note"), "local");
    expect(await check()).toBe("dirty");
    expect(run("status", "--porcelain")).toBe("?? note");
    expect(run("rev-parse", "HEAD")).toBe(head);
    run("remote", "set-url", "origin", "https://github.com/test/other.git");
    expect(await check()).toBe("mismatch");
    expect(get).not.toHaveBeenCalled();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
it.each(["dirty", "mismatch", "busy"])(
  "discards a clean comparison after a concurrent %s change",
  async (expected) => {
    let pending = false;
    const sha = "a".repeat(40);
    const run = async (args: string[]) => {
      let stdout = "";
      if (args.includes("HEAD"))
        stdout = pending && expected === "busy" ? "b".repeat(40) : sha;
      if (args.includes("branch"))
        stdout = pending && expected === "mismatch" ? "other" : app.branch;
      if (args.includes("status") && pending && expected === "dirty")
        stdout = "?? new";
      return { stdout, exitCode: 0 };
    };
    expect(
      await checkBranch(
        app,
        run,
        () => true,
        async () => {
          pending = true;
          return { commit: { sha } };
        },
      ),
    ).toBe(expected);
  },
);
it("skips excluded apps only at startup without treating them as failed checks", async () => {
  const ids: number[] = [];
  const q = new ProjectChecks(list, async (p) => {
    ids.push(p.appId);
    return "current";
  });
  expect(q.request("startup", [1]).rows[0].state).toBe("skipped");
  await vi.waitFor(() => expect(q.request("status").running).toBe(false));
  expect(ids).toEqual([2]);
  expect(q.request("status").canRetry).toBe(false);
  q.request("start", [1]);
  await vi.waitFor(() => expect(ids).toEqual([2, 1, 2]));
});
it("rechecks one selected project without waking others or retaining relinked results", async () => {
  const ids: number[] = [];
  const projects = list();
  const q = new ProjectChecks(
    () => projects,
    async (p) => {
      ids.push(p.appId);
      return "current";
    },
  );
  q.request("startup", [2]);
  await vi.waitFor(() => expect(q.request("status").running).toBe(false));
  q.request("start", [], 2);
  await vi.waitFor(() => expect(q.request("status").running).toBe(false));
  expect(ids).toEqual([1, 2]);
  expect(q.request("status").rows.map((r) => r.state)).toEqual([
    "current",
    "current",
  ]);
  projects[1].branch = "updated";
  q.request("start", [], 1);
  await vi.waitFor(() => expect(q.request("status").running).toBe(false));
  expect(q.request("status").rows).toHaveLength(1);
  q.request("start", [], 404);
  expect(ids).toEqual([1, 2, 1]);
});
