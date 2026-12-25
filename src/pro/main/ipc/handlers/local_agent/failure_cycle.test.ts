import { expect, it } from "vitest";
import { createFailureCycleMonitor } from "./failure_cycle";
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
    ).toBe(i === 2);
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
  expect(observe([part])).toBe(true);
  expect(createFailureCycleMonitor()([part])).toBe(false);
});
