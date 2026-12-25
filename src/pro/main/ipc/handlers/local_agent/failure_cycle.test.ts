import { expect, it } from "vitest";
import { createFailureCycleMonitor, childFailureGuard } from "./failure_cycle";
const fail = (
  toolName: string,
  error = "Build failed in 4ms",
  path = "app",
) => ({ type: "tool-error", toolName, error, input: { path } });
it("warns once after three alternating cycles across reads", () => {
  const observe = createFailureCycleMonitor();
  for (let i = 0; i < 5; i++) {
    expect(
      observe([
        fail("run_tests"),
        { type: "tool-result", toolName: "code_search", output: "result" },
        fail("run_build", "Build failed in " + i + "ms"),
      ]),
    ).toBe(i === 2 ? "warn" : i > 2 ? "pause" : false);
  }
});
it("does not confuse different edits, successful work, unsupported tools or transient failures with a failure cycle", () => {
  const observe = createFailureCycleMonitor();
  for (let i = 0; i < 9; i++)
    expect(observe([fail("write_file", "Rejected", "app" + i)])).toBe(false);
  for (const tool of ["read_file", "other"])
    for (let i = 0; i < 4; i++) expect(observe([fail(tool)])).toBe(false);
  for (let i = 0; i < 4; i++)
    expect(observe([fail("run_tests", "network timeout")])).toBe(false);
  for (let i = 0; i < 4; i++)
    expect(
      observe([
        fail("run_tests"),
        { type: "tool-result", toolName: "write_file", output: "ok" },
      ]),
    ).toBe(false);
});
it("uses a new bounded history per turn and recognizes explicit error results", () => {
  const part = {
    type: "tool-result",
    toolName: "search_replace",
    output: "Error: missing target",
  };
  const observe = createFailureCycleMonitor();
  expect(observe([part, part])).toBe(false);
  expect(observe([part])).toBe("warn");
  expect(createFailureCycleMonitor()([part])).toBe(false);
});
it("waits for the entire cycle after warning and ignores intervening reads", () => {
  const monitor = createFailureCycleMonitor();
  const cycle = [fail("run_tests"), fail("run_build")];
  expect(monitor([...cycle, ...cycle, ...cycle])).toBe("warn");
  expect(monitor([cycle[0]])).toBe(false);
  expect(monitor([fail("read_file")])).toBe(false);
  expect(monitor([cycle[1]])).toBe("pause");
});
it.each([
  fail("run_build", "network timeout"),
  fail("run_tests"),
  { type: "tool-result", toolName: "write_file", output: "ok" },
])("abandons escalation if the work changes", (different) => {
  const monitor = createFailureCycleMonitor(),
    step = fail("run_build");
  expect(monitor([step, step, step])).toBe("warn");
  expect(monitor([step, different])).toBe(false);
  expect(monitor([step])).toBe(false);
});
it("rearms after a successful correction and requires a new warning before pausing", () => {
  const monitor = createFailureCycleMonitor();
  const first = fail("run_build"),
    newAttempt = fail("run_tests");
  expect(monitor([first, first, first])).toBe("warn");
  expect(
    monitor([{ type: "tool-result", toolName: "write_file", output: "saved" }]),
  ).toBe(false);
  expect(monitor([newAttempt, newAttempt])).toBe(false);
  expect(monitor([newAttempt])).toBe("warn");
  expect(monitor([newAttempt])).toBe("pause");
});
it("discards partial escalation when a new attempt starts", () => {
  const monitor = createFailureCycleMonitor(),
    cycle = [fail("run_tests"), fail("run_build")];
  expect(monitor([...cycle, ...cycle, ...cycle])).toBe("warn");
  const changed = fail("run_tests", "other error");
  expect(monitor([cycle[0], changed, changed])).toBe(false);
  expect(monitor([changed])).toBe("warn");
  expect(monitor([changed])).toBe("pause");
});
it("recognizes reordered object keys but keeps ordered inputs distinct", () => {
  const monitor = createFailureCycleMonitor();
  const step = fail("run_tests"),
    a = { ...step, input: { files: ["a", "b"], options: { x: 1, y: 2 } } },
    b = { ...step, input: { options: { y: 2, x: 1 }, files: ["a", "b"] } };
  expect(monitor([a, b, a])).toBe("warn");
  expect(monitor([{ ...a, input: { ...a.input, files: ["b", "a"] } }])).toBe(
    false,
  );
  expect(monitor([b, a, b])).toBe("warn");
  expect(monitor([a])).toBe("pause");
});
it("requires another whole four-action cycle after warning", () => {
  const monitor = createFailureCycleMonitor();
  const cycle = ["write_file", "run_build", "search_replace", "run_tests"].map(
    (t) => fail(t),
  );
  expect(monitor([...cycle, ...cycle, ...cycle])).toBe("warn");
  expect(monitor(cycle.slice(0, 3))).toBe(false);
  expect(monitor(cycle.slice(3))).toBe("pause");
});
it("treats very deep or oversized inputs as unknown", () => {
  const monitor = createFailureCycleMonitor();
  let obj: unknown = "item";
  for (let i = 0; i < 30; i++) obj = { item: obj };
  for (const input of [obj, { path: "a".repeat(8193) }])
    expect(monitor(Array(4).fill({ ...fail("run_tests"), input }))).toBe(false);
});

import { turnSteps } from "./failure_cycle";
it("preserves observed work across replay and completion without charging a returned step twice", () => {
  const budget = turnSteps(5);
  const first = budget.begin();
  first.step();
  first.step();
  first.reconcile(2);
  expect(budget.remaining()).toBe(3);
  const continuation = budget.begin();
  continuation.step();
  continuation.reconcile(2);
  expect(budget.remaining()).toBe(1);
  continuation.step();
  expect(budget.remaining()).toBe(0);
  budget.begin().reconcile(20);
  expect(budget.remaining()).toBe(0);
});

it("warns one child once, then stops repeated failed work without copying arguments", () => {
  const child = childFailureGuard(),
    other = childFailureGuard();
  const attempt = fail("run_build", "sensitive error", "private path");
  for (let n = 0; n < 3; n++) child.observe([attempt]);
  const guidance = child.guidance(false);
  expect(guidance).toHaveLength(1);
  expect(guidance[0]).not.toMatch(/private|sensitive/);
  expect(child.guidance(false)).toEqual([]);
  expect(child.paused()).toBe(false);
  child.observe([attempt]);
  expect(child.paused()).toBe(true);
  expect(other.paused()).toBe(false);
  expect(other.guidance(false)).toEqual([]);
  child.guidance(true);
  expect(child.paused()).toBe(true);
});
it("gives a new root instruction a fresh chance before stopping", () => {
  const child = childFailureGuard(),
    attempt = fail("run_tests");
  child.observe([attempt, attempt, attempt]);
  expect(child.guidance(true)).toEqual([]);
  child.observe([attempt]);
  expect(child.paused()).toBe(false);
});
