import { it, expect } from "vitest";
import { createTurnReads } from "./turn_reads";
const controller = new AbortController();
const ctx = {
  appId: 1,
  chatId: 2,
  appPath: "/one",
  abortSignal: controller.signal,
};
it("expires without extension and never crosses app, actor, turn or input boundaries", () => {
  let now = 0;
  const reads = createTurnReads(
    () => now,
    () => now,
  );
  const op = { path: "README.md" };
  const first = reads(ctx, "read_file", op)!;
  expect(first.valid()).toBe(false);
  first.grant();
  now = 599999;
  expect(reads(ctx, "read_file", op)?.valid()).toBe(true);
  for (const changed of [{ appId: 2 }, { chatId: 7 }, { appPath: "/other" }])
    expect(reads({ ...ctx, ...changed }, "read_file", op)?.valid()).toBe(false);
  expect(reads(ctx, "read_file", { path: "CHANGELOG.md" })?.valid()).toBe(
    false,
  );
  expect(createTurnReads()(ctx, "read_file", op)?.valid()).toBe(false);
  now++;
  expect(first.valid()).toBe(false);
});
it("ends access on cancellation and excludes child agents, other tools and referenced apps", () => {
  const owner = new AbortController(),
    reads = createTurnReads();
  const context = { ...ctx, abortSignal: owner.signal };
  const op = reads(context, "list_files", {})!;
  op.grant();
  expect(op.valid()).toBe(true);
  expect(
    reads({ ...context, subagentThreadId: "child" }, "list_files", {}),
  ).toBeUndefined();
  for (const args of [
    { include_ignored: true },
    { directory: "src" },
    { app_name: "second" },
    { recursive: true },
  ])
    expect(reads(context, "list_files", args)).toBeUndefined();
  for (const tool of ["run_shell", "write_file", "execute_sql", "read_file"])
    expect(reads(context, tool, { path: ".env" })).toBeUndefined();
  owner.abort();
  expect(op.valid()).toBe(false);
});
import { revokeTurnReads } from "./turn_reads";
it("revokes already issued and pending reads, without disabling a fresh approval", () => {
  const first = createTurnReads(),
    second = createTurnReads();
  const pending = first(ctx, "list_files", {})!,
    other = second(ctx, "read_file", { path: "README.md" })!;
  other.grant();
  expect(other.valid()).toBe(true);
  const waiting = second(ctx, "read_file", { path: "README.md" })!;
  revokeTurnReads();
  expect(other.valid()).toBe(false);
  expect(waiting.valid()).toBe(false);
  pending.grant();
  expect(pending.requested()).toBe(true);
  expect(pending.valid()).toBe(false);
  const fresh = first(ctx, "list_files", {})!;
  fresh.grant();
  expect(fresh.valid()).toBe(true);
  expect(pending.valid()).toBe(false);
});

import { temporaryReadHistory } from "./turn_reads";
it.each([1, 5, 10] as const)(
  "honors %i minute approvals and records events without arguments",
  (minutes) => {
    let now = 0;
    const read = createTurnReads(
      () => now,
      () => now,
    )(ctx, "read_file", { path: "README.md" })!;
    read.grant(minutes);
    now = minutes * 60000 - 1;
    expect(read.valid()).toBe(true);
    read.reuse();
    now++;
    expect(read.valid()).toBe(false);
    expect(
      temporaryReadHistory()
        .slice(0, 3)
        .map((x) => x.event),
    ).toEqual(["expired", "reused", "granted"]);
    expect(JSON.stringify(temporaryReadHistory())).not.toContain("README.md");
  },
);
it("bounds temporary read history and does not expose internal entries", () => {
  for (let i = 0; i < 55; i++) revokeTurnReads();
  const history = temporaryReadHistory();
  expect(history).toHaveLength(50);
  history[0].tool = "modified";
  expect(temporaryReadHistory()[0].tool).toBe("all");
});
