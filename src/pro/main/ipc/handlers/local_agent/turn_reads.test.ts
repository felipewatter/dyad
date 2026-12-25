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
