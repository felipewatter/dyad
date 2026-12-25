import {
  render,
  screen,
  fireEvent,
  cleanup,
  act,
} from "@testing-library/react";
import { vi, expect, it, afterEach } from "vitest";
import { ReviewList } from "./ReviewHistory";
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
