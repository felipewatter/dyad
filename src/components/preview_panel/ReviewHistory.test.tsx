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
it("groups saved records by age without exporting timestamps or treating missing records as old", () => {
  const base = { critical: 0, high: 0, medium: 0, low: 0 };
  const now = Date.parse("2026-05-31T00:00:00Z");
  const values = [
    "2026-05-01T00:00:00Z",
    "2026-05-01T00:00:01Z",
    "2030-01-01",
    "bad",
  ].map((timestamp) => ({ ...base, timestamp }));
  const summary = reviewSummary([...values, null, undefined, "error"], now);
  expect(summary.ages).toEqual({
    windowDays: 30,
    recent: 1,
    older: 1,
    unknown: 2,
  });
  expect(JSON.stringify(summary)).not.toMatch(/2026|2030|bad/);
});
it("filters by age without changing selected totals or reading again", async () => {
  const record = { critical: 1, high: 0, medium: 0, low: 0 };
  read
    .mockResolvedValueOnce({ ...record, timestamp: "2001-01-01" })
    .mockResolvedValueOnce({ ...record, timestamp: "invalid" });
  render(<ReviewList />);
  fireEvent.click(screen.getByText("Load saved counts"));
  await screen.findByText(/1 at least 30 days · 1 unknown/);
  fireEvent.change(screen.getByLabelText("Show records"), {
    target: { value: "older" },
  });
  expect(screen.queryByText("B")).toBeNull();
  screen.getByText("A");
  fireEvent.change(screen.getByLabelText("Show records"), {
    target: { value: "unknown" },
  });
  screen.getByText("B");
  expect(screen.queryByText("A")).toBeNull();
  screen.getByText(/2 critical/);
  expect(read).toHaveBeenCalledTimes(2);
});

import { compareReviews } from "./ReviewHistory";
it("reports changes only for a newer saved review of the same app", async () => {
  const a = {
    timestamp: "2026-01-01",
    critical: 0,
    high: 3,
    medium: 0,
    low: 0,
  };
  const b = { ...a, timestamp: "2026-01-02", critical: 1, high: 2 };
  expect(compareReviews(a, a)).toBeNull();
  expect(compareReviews(a, b)).toBeNull();
  expect(compareReviews(b, a)).toEqual({
    critical: 1,
    high: -1,
    medium: 0,
    low: 0,
  });
  read.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  render(<ReviewList />);
  fireEvent.click(screen.getByLabelText("Load A"));
  await screen.findByText(/High 3/);
  fireEvent.click(screen.getByLabelText("Load A"));
  await screen.findByText(/critical \+1 · high -1/);
  fireEvent.change(screen.getByLabelText("Show records"), {
    target: { value: "changed" },
  });
  expect(screen.queryByText("B")).toBeNull();
});
