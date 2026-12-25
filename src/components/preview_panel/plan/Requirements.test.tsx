import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { trace, Requirements, matrixCell } from "./Requirements";
const { list } = vi.hoisted(() => ({ list: vi.fn() }));
const head = vi.hoisted(() => vi.fn());
vi.mock("@/ipc/types", () => ({
  ipc: {
    app: { getCurrentCommitHash: head },
    git: { getUncommittedFiles: async () => [] },
    tests: { listAppTests: list },
  },
}));
const plan =
  "- [x] [REQ-1] Save\n  - Survives reload\n- [ ] [REQ-10] Print\n~~~\n- [ ] [REQ-2] Sample\n~~~";
const specs = [
  {
    file: "e2e-tests/save.spec.ts",
    tests: [{ title: "[REQ-1] save", line: 14 }],
  },
];
it("links exact IDs outside code fences without treating a title as evidence", () => {
  const result = trace(plan, specs);
  expect(result).toHaveLength(2);
  expect(result[0]).toMatchObject({
    id: "REQ-1",
    criteria: ["Survives reload"],
    checked: true,
    links: ["e2e-tests/save.spec.ts:14"],
    validation: "unverified",
  });
  expect(result[1].links).toEqual([]);
});
it("flags duplicate IDs instead of attaching ambiguous evidence", () => {
  expect(trace(plan + "\n- [ ] [REQ-1] Other", specs)[0]).toMatchObject({
    duplicate: true,
    links: [],
  });
});
it("only looks up tests on request and clears links with the plan revision", async () => {
  list.mockResolvedValue({ specs });
  const panel = (version: string) => (
    <Requirements
      key={version}
      content={plan}
      revision={version}
      appId={3}
      accepted={false}
    />
  );
  const view = render(panel("a"));
  try {
    expect(list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Find linked tests"));
    await screen.findByText("e2e-tests/save.spec.ts:14");
    expect(list).toHaveBeenCalledWith({ appId: 3 });
    view.rerender(panel("b"));
    expect(screen.queryByText("e2e-tests/save.spec.ts:14")).toBeNull();
  } finally {
    view.unmount();
  }
});
it("scopes manual review by project, chat, revision and ID without validating tests", () => {
  const panel = (appId = 1, chatId = 2, revision = "v1") => (
    <Requirements
      content={plan}
      accepted
      appId={appId}
      chatId={chatId}
      revision={revision}
    />
  );
  const view = render(panel());
  const choice = () =>
    screen.getByLabelText("Manual review for REQ-1") as HTMLSelectElement;
  try {
    fireEvent.change(choice(), { target: { value: "Manually accepted" } });
    expect(choice().value).toBe("Manually accepted");
    expect(screen.getAllByText(/Unverified/)).toHaveLength(2);
    expect(
      (screen.getByLabelText("Manual review for REQ-10") as HTMLSelectElement)
        .value,
    ).toBe("Not reviewed");
    for (const other of [panel(4), panel(1, 4), panel(1, 2, "v2")]) {
      view.rerender(other);
      expect(choice().value).toBe("Not reviewed");
    }
    view.rerender(panel());
    expect(choice().value).toBe("Manually accepted");
    fireEvent.change(choice(), { target: { value: "Not reviewed" } });
    expect(choice().value).toBe("Not reviewed");
  } finally {
    view.unmount();
  }
});
it("withholds manual review on proposals and duplicate IDs", () => {
  const view = render(
    <Requirements
      content={plan}
      accepted={false}
      chatId={2}
      appId={1}
      revision="v1"
    />,
  );
  try {
    expect(screen.queryByText(/Manual review for/)).toBeNull();
    view.rerender(
      <Requirements
        content={plan + "\n- [ ] [REQ-1] Other"}
        accepted
        chatId={2}
        appId={1}
        revision="v2"
      />,
    );
    expect(screen.queryByLabelText("Manual review for REQ-1")).toBeNull();
  } finally {
    view.unmount();
  }
});
it("records each acceptance criterion independently and invalidates edited criteria", () => {
  const panel = (first: string) => (
    <Requirements
      content={"- [ ] [REQ-X] Goal\n  - " + first + "\n  - Saves"}
      accepted
      appId={2}
      chatId={6}
      revision="r1"
    />
  );
  const view = render(panel("Saves"));
  try {
    const choice = (n: number) =>
      screen.getByLabelText(
        "Manual review for criterion " + n + " of REQ-X",
      ) as HTMLSelectElement;
    fireEvent.change(choice(1), { target: { value: "Manually accepted" } });
    fireEvent.change(choice(2), { target: { value: "Blocked" } });
    screen.getByText(/accepted · 1\/2 · Blocked or needs changes · 1/);
    expect(
      (screen.getByLabelText("Manual review for REQ-X") as HTMLSelectElement)
        .value,
    ).toBe("Not reviewed");
    view.rerender(panel("Exports"));
    expect(choice(1).value).toBe("Not reviewed");
    expect(choice(2).value).toBe("Blocked");
    screen.getByText(/Unverified/);
  } finally {
    view.unmount();
    localStorage.clear();
  }
});
it("renders untrusted text as a single Markdown cell", () => {
  expect(matrixCell("<a>|![x](url)\ntext")).not.toMatch(/[<>|!()[\]\n]/);
});
it("clears stale links instead of attributing them to a new commit on export", async () => {
  const hash = "a".repeat(40);
  head.mockResolvedValue({ commitHash: hash });
  list.mockResolvedValue({ specs });
  const view = render(
    <Requirements accepted content={plan} revision="v8" appId={5} chatId={2} />,
  );
  try {
    fireEvent.click(screen.getByText("Find linked tests"));
    await screen.findByText("Lookup commit · " + hash);
    head.mockResolvedValue({ commitHash: "b".repeat(40) });
    fireEvent.click(screen.getByText("Export Markdown matrix"));
    await screen.findByText(/Source changed/);
    expect(screen.queryByText("e2e-tests/save.spec.ts:14")).toBeNull();
  } finally {
    view.unmount();
    head.mockReset();
  }
});

import { linkedResult } from "./Requirements";
import type { TestsRunStatePayload } from "@/ipc/types/tests";
it("requires all exact cases and rejects partial or interrupted evidence", () => {
  const row = {
    file: "a.ts",
    status: "passed" as const,
    tests: [{ line: 5, title: "[REQ-10] Save", status: "passed" as const }],
  };
  const run: TestsRunStatePayload = {
    appId: 1,
    state: "finished",
    runId: 1,
    source: "panel",
    results: [row],
  };
  const check = (value: TestsRunStatePayload) =>
    linkedResult(value, "REQ-10", ["a.ts:5"]);
  expect(check(run)).toBe("passed");
  expect(linkedResult(run, "REQ-1", ["a.ts:5"])).toBe("inconclusive");
  expect(linkedResult(run, "REQ-10", ["a.ts:5", "b.ts:6"])).toBe(
    "inconclusive",
  );
  expect(check({ ...run, wasStopped: true })).toBe("inconclusive");
  expect(check({ ...run, results: [{ ...row, incomplete: true }] })).toBe(
    "inconclusive",
  );
  expect(
    check({
      ...run,
      results: [
        {
          ...row,
          status: "failed",
          tests: [{ ...row.tests[0], status: "failed" }],
        },
      ],
    }),
  ).toBe("failed");
});
