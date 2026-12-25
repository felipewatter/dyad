import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
} from "@testing-library/react";
import { vi, expect, it, afterEach } from "vitest";
import { ReviewList, reviewSummary } from "./ReviewHistory";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/ipc/types", () => ({ ipc: { security: { reviewCounts: read } } }));
vi.mock("@/hooks/useLoadApps", () => ({
  useLoadApps: () => ({
    apps: [
      { id: 1, name: "A" },
      { id: 2, name: "B", collectionId: 5 },
    ],
  }),
}));
vi.mock("@/hooks/useAppCollections", () => ({
  useAppCollections: () => ({ collections: [{ id: 5, name: "Work" }] }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("isolates errors and lets users refresh a collection", async () => {
  read.mockRejectedValueOnce(Error("private")).mockResolvedValueOnce(null);
  render(<ReviewList />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Load saved counts"));
  await screen.findByText("No saved findings available");
  screen.getByText("Unavailable");
  fireEvent.change(screen.getByLabelText("Collection"), {
    target: { value: "5" },
  });
  read.mockResolvedValueOnce({
    timestamp: "2025-01-01",
    critical: 0,
    high: 1,
    medium: 2,
    low: 0,
  });
  fireEvent.click(screen.getByText("Load saved counts"));
  await screen.findByText(/High 1/);
  expect(read.mock.calls).toEqual([[1], [2], [2]]);
});
it("discards outstanding results when cancelled", async () => {
  let finish!: (v: null) => void;
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(<ReviewList />);
  fireEvent.click(screen.getByText("Load saved counts"));
  fireEvent.click(screen.getByText("Cancel remaining"));
  await act(async () => finish(null));
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getAllByText("Not loaded")).toHaveLength(2);
});
it("aggregates only available records in the selected scope and retries failures alone", async () => {
  const record = {
    timestamp: "2026-01-01",
    critical: 1,
    high: 2,
    medium: 0,
    low: 0,
  };
  read
    .mockResolvedValueOnce(record)
    .mockRejectedValueOnce(Error("unavailable"))
    .mockResolvedValueOnce({ ...record, critical: 0, high: 0, low: 3 });
  render(<ReviewList />);
  fireEvent.click(screen.getByText("Load saved counts"));
  const retry = await screen.findByText("Retry unavailable apps");
  screen.getByText(/1\/2 apps with saved counts · 1 unavailable/);
  fireEvent.click(retry);
  await screen.findByText(/1 critical · 2 high · 0 medium · 3 low/);
  expect(read.mock.calls).toEqual([[1], [2], [2]]);
  fireEvent.change(screen.getByLabelText("Show records"), {
    target: { value: "priority" },
  });
  expect(screen.queryByText("B")).toBeNull();
  fireEvent.change(screen.getByLabelText("Collection"), {
    target: { value: "5" },
  });
  screen.getByText(/0 critical · 0 high · 0 medium · 3 low/);
  screen.getByText(/No matching records/);
});
it("exports only scope totals with explicit missing coverage and no identifiers", () => {
  const value = {
    critical: 1,
    high: 0,
    medium: 2,
    low: 0,
    timestamp: "2026-01-01",
    name: "confidential",
    details: "private",
  };
  const result = reviewSummary([value, value, null, undefined, "error"]);
  expect(result.coverage).toEqual({
    available: 2,
    missing: 1,
    unread: 1,
    unavailable: 1,
  });
  expect(result.totals).toEqual({ critical: 2, high: 0, medium: 4, low: 0 });
  expect(JSON.stringify(result)).not.toMatch(/confidential|private|2026/);
  expect(reviewSummary([null, "error"]).totals).toBeNull();
});
