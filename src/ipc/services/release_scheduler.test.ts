import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseScheduler } from "./release_scheduler";
const target = {
  appId: 1,
  sha: "a".repeat(40),
  project: "p",
  name: "site",
  team: "t",
  account: "t",
  owner: "org",
  repo: "app",
  branch: "main",
  repoId: 10,
  production: "old",
};
let now: number;
const deps = {
  inspect: vi.fn(async (appId: number) => ({ ...target, appId })),
  approve: vi.fn(async () => true),
  send: vi.fn(async () => {}),
  now: () => now,
  folder: "",
};
let q: ReleaseScheduler;
const arm = () => q.handle({ action: "schedule", due: 1000, appId: 1 });
const status = async (s = q) =>
  (await s.handle({ action: "status", appId: 1 }))?.status;
beforeEach(() => {
  vi.clearAllMocks();
  now = 1;
  deps.folder = mkdtempSync(join(tmpdir(), "release-"));
  q = new ReleaseScheduler(deps);
});
afterEach(() => rmSync(deps.folder, { force: true, recursive: true }));
it("requires approval", async () => {
  deps.approve.mockResolvedValueOnce(false);
  expect(await arm()).toBeNull();
  now = 1000;
  await q.tick();
  expect(deps.send).not.toHaveBeenCalled();
});
it("deduplicates ticks, attempts and targets", async () => {
  await arm();
  await q.tick();
  expect(deps.send).not.toHaveBeenCalled();
  await expect(
    q.handle({ action: "schedule", appId: 2, due: 1000 }),
  ).rejects.toThrow();
  now = 1000;
  await Promise.all([q.tick(), q.tick()]);
  expect(deps.send).toHaveBeenCalledExactlyOnceWith(target, expect.any(String));
  expect(await status()).toBe("submitted");
  await expect(
    new ReleaseScheduler(deps).handle({
      action: "schedule",
      appId: 1,
      due: 2000,
    }),
  ).rejects.toThrow();
});
it.each(["sha", "repo", "account", "team", "project", "production", "branch"])(
  "holds a changed %s",
  async (key) => {
    await arm();
    deps.inspect.mockResolvedValueOnce({ ...target, [key]: "changed" });
    now = 1000;
    await q.tick();
    expect(await status()).toBe("held");
    expect(deps.send).not.toHaveBeenCalled();
  },
);
it("cancels during inspection", async () => {
  const job = await arm();
  now = 1000;
  deps.inspect.mockImplementationOnce(async () => {
    await q.handle({ action: "cancel", appId: 1, id: job!.id });
    return target;
  });
  await q.tick();
  expect(await status()).toBe("cancelled");
  expect(deps.send).not.toHaveBeenCalled();
});
it("holds after restart or missed window", async () => {
  await arm();
  now = 1000;
  const other = new ReleaseScheduler(deps);
  await other.tick();
  expect(await status(other)).toBe("held");
  now += 900000;
  await q.tick();
  expect(await status()).toBe("held");
  expect(deps.send).not.toHaveBeenCalled();
});
it("does not retry an uncertain outcome", async () => {
  await arm();
  now = 1000;
  deps.send.mockRejectedValueOnce(Error());
  await q.tick();
  await q.tick();
  expect(await status(new ReleaseScheduler(deps))).toBe("uncertain");
  expect(deps.send).toHaveBeenCalledTimes(1);
});
it("isolates a failed check from other projects", async () => {
  await arm();
  deps.inspect.mockResolvedValueOnce({ ...target, appId: 2, project: "q" });
  await q.handle({ action: "schedule", appId: 2, due: 2000 });
  deps.inspect
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce({ ...target, appId: 2, project: "q" });
  now = 2000;
  await q.tick();
  expect(await status()).toBe("held");
  expect(deps.send).toHaveBeenCalledTimes(1);
});
const replace = (id: string) =>
  q.handle({ action: "replace", appId: 1, id, due: 2000 });
it("uses a new approval and sends only the replacement version", async () => {
  const old = (await arm())!;
  const next = { ...target, sha: "b".repeat(40) };
  deps.inspect.mockResolvedValueOnce(next);
  const updated = await replace(old.id);
  expect(updated?.id).not.toBe(old.id);
  expect(deps.approve).toHaveBeenLastCalledWith(next, 2000, old);
  await expect(replace(old.id)).rejects.toThrow();
  now = 1000;
  await q.tick();
  expect(deps.send).not.toHaveBeenCalled();
  deps.inspect.mockResolvedValueOnce(next);
  now = 2000;
  await q.tick();
  expect(deps.send).toHaveBeenCalledExactlyOnceWith(next, updated?.id);
});
it("keeps the previous future approval after rejection or a changed destination", async () => {
  const old = (await arm())!;
  deps.inspect.mockResolvedValueOnce({ ...target, project: "other" });
  await expect(replace(old.id)).rejects.toThrow();
  deps.approve.mockResolvedValueOnce(false);
  expect(await replace(old.id)).toEqual(old);
  now = 1000;
  await q.tick();
  expect(deps.send).toHaveBeenCalledExactlyOnceWith(target, expect.any(String));
});
it("holds a release that falls due during an abandoned review", async () => {
  const old = (await arm())!;
  deps.approve.mockImplementationOnce(async () => {
    now = 1000;
    await q.tick();
    return false;
  });
  expect((await replace(old.id))?.status).toBe("held");
  await q.tick();
  expect(deps.send).not.toHaveBeenCalled();
  expect(await status(new ReleaseScheduler(deps))).toBe("held");
});
it("never resurrects a cancelled approval", async () => {
  const old = (await arm())!;
  deps.approve.mockImplementationOnce(async () => {
    await q.handle({ action: "cancel", appId: 1, id: old.id });
    return true;
  });
  await expect(replace(old.id)).rejects.toThrow();
  expect(await status()).toBe("cancelled");
});

it("requires fresh approval for the original candidate after restart", async () => {
  const job = (await arm())!;
  q = new ReleaseScheduler(deps);
  const resume = () =>
    q.handle({ appId: 1, action: "resume", id: job.id, due: 2000 });
  deps.inspect.mockResolvedValueOnce({ ...target, sha: "e".repeat(40) });
  await expect(resume()).rejects.toThrow();
  deps.inspect.mockResolvedValueOnce({ ...target, team: "other" });
  await expect(resume()).rejects.toThrow();
  expect(deps.approve).toHaveBeenCalledTimes(1);
  deps.approve.mockResolvedValueOnce(false);
  expect((await resume())?.status).toBe("held");
  const renewed = await resume();
  expect(renewed?.id).not.toBe(job.id);
  expect(deps.approve).toHaveBeenCalledTimes(3);
  now = 2000;
  await q.tick();
  expect(deps.send).toHaveBeenCalledExactlyOnceWith(target, expect.any(String));
});
it("holds the selected version without submitting it", async () => {
  const job = (await arm())!;
  await q.handle({ appId: 1, action: "hold", id: job.id });
  now = 1000;
  await q.tick();
  expect(deps.send).not.toHaveBeenCalled();
  expect(await status(new ReleaseScheduler(deps))).toBe("held");
});

const persistent = {
  ...deps,
  get folder() {
    return deps.folder;
  },
  approve: async () => "restart" as const,
  protect: (v: string) => Buffer.from(v),
  open: (v: Buffer) => v.toString(),
};
it("resumes one exact approved release after multiple restarts", async () => {
  q = new ReleaseScheduler(persistent);
  await arm();
  expect(await status(new ReleaseScheduler(persistent))).toBe("queued");
  now = 1500;
  await new ReleaseScheduler(persistent).tick();
  await new ReleaseScheduler(persistent).tick();
  expect(deps.send).toHaveBeenCalledExactlyOnceWith(target, expect.any(String));
});
it.each(["time", "project", "locked", "expired", "moved", "cancel", "hold"])(
  "blocks a restarted job after %s",
  async (mode) => {
    q = new ReleaseScheduler(persistent);
    const job = (await arm())!;
    const path = join(deps.folder, "1.json");
    const old = readFileSync(path);
    if (mode === "cancel" || mode === "hold") {
      await q.handle({ appId: 1, id: job.id, action: mode });
      writeFileSync(path, old);
    }
    if (mode === "time")
      writeFileSync(path, JSON.stringify({ ...job, due: 999 }));
    if (mode === "project")
      writeFileSync(path, JSON.stringify({ ...job, projectId: "wrong" }));
    if (mode === "moved")
      deps.inspect.mockResolvedValueOnce({ ...target, sha: "b".repeat(40) });
    now = mode === "expired" ? 901000 : 1000;
    q = new ReleaseScheduler({
      ...persistent,
      open:
        mode === "locked"
          ? () => {
              throw Error();
            }
          : persistent.open,
    });
    await q.tick();
    expect(await status(q)).toBe("held");
    await new ReleaseScheduler(persistent).tick();
    expect(deps.send).not.toHaveBeenCalled();
  },
);
it.each(["ready", "failed", "stopped"] as const)(
  "tracks %s across restart without sending twice",
  async (state) => {
    const send = vi.fn(async () => "build");
    const observe = vi
      .fn()
      .mockRejectedValueOnce(Error())
      .mockResolvedValueOnce("building")
      .mockResolvedValueOnce(state);
    const config = { ...deps, send, observe };
    q = new ReleaseScheduler(config);
    await arm();
    now = 1000;
    await q.tick();
    q = new ReleaseScheduler(config);
    now += 30000;
    await q.tick();
    expect(await status()).toBe("submitted");
    now += 60000;
    await q.tick();
    expect(await status()).toBe("building");
    now += 30000;
    await q.tick();
    expect(await status()).toBe(state);
    now += 60000;
    await q.tick();
    expect(observe).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledTimes(1);
  },
);
it("limits monitoring to an hour", async () => {
  const observe = vi.fn();
  q = new ReleaseScheduler({ ...deps, send: async () => "build", observe });
  await arm();
  now = 1000;
  await q.tick();
  now += 3600000;
  await q.tick();
  expect(await status()).toBe("uncertain");
  expect(observe).not.toHaveBeenCalled();
});
it("recovers a lost response after restart via reads only", async () => {
  const send = vi.fn(async () => {
    throw Error("timeout");
  });
  const locate = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce("recovered");
  const observe = vi.fn().mockResolvedValue("ready");
  const config = { ...deps, send, observe, locate };
  q = new ReleaseScheduler(config);
  const job = await arm();
  now = 1000;
  await q.tick();
  expect(await status()).toBe("locating");
  q = new ReleaseScheduler(config);
  now += 30000;
  await q.tick();
  expect(await status()).toBe("locating");
  now += 60000;
  await q.tick();
  expect(await status()).toBe("submitted");
  now += 30000;
  await q.tick();
  expect(await status()).toBe("ready");
  expect(send).toHaveBeenCalledExactlyOnceWith(target, job!.id);
  expect(observe).toHaveBeenCalledWith(
    1,
    expect.objectContaining({ deployment: "recovered" }),
  );
});
