import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { trace, Requirements } from "./Requirements";
const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/ipc/types", () => ({ ipc: { tests: { listAppTests: list } } }));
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
