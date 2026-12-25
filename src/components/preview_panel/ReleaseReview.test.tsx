import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReleaseReview, ReleaseQueue } from "./ReleaseReview";
const mocks = vi.hoisted(() => ({
  getApp: vi.fn(),
  getCurrentCommitHash: vi.fn(),
  verifyConnection: vi.fn(),
}));
vi.mock("@/ipc/types", () => ({
  ipc: {
    app: {
      getApp: mocks.getApp,
      getCurrentCommitHash: mocks.getCurrentCommitHash,
    },
    github: { verifyConnection: mocks.verifyConnection },
  },
}));
const app = {
  id: 1,
  githubOrg: "team",
  githubRepo: "project",
  githubBranch: "main",
  vercelProjectId: "prj_1",
  vercelTeamId: null,
};
const sha = "a".repeat(40);
const key = "dyad:release-review:v1:1";
const future = "2035-05-07T13:15";
const show = () => render(<ReleaseReview appId={1} linked />);
const click = async (label: string) => {
  const button = screen.getByText(label);
  await act(async () => {
    fireEvent.click(button);
  });
};
async function check() {
  await click("Check current version");
  fireEvent.change(screen.getByLabelText(/Review time/), {
    target: { value: future },
  });
}
async function schedule() {
  await check();
  await click("Schedule review");
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2035-05-06T00:00"));
  vi.stubGlobal(
    "navigator",
    Object.create(window.navigator, {
      locks: {
        value: { request: async (_name: string, fn: () => void) => fn() },
      },
    }),
  );
  mocks.getApp.mockResolvedValue(app);
  mocks.getCurrentCommitHash.mockResolvedValue({ commitHash: sha });
  mocks.verifyConnection.mockResolvedValue({
    owner: "team",
    repo: "project",
    branch: "main",
  });
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});
it("persists one explicitly reviewed version and reports when due after reopening without network calls", async () => {
  const view = show();
  expect(mocks.verifyConnection).not.toHaveBeenCalled();
  await schedule();
  expect(mocks.verifyConnection).toHaveBeenCalledTimes(2);
  expect(mocks.verifyConnection).toHaveBeenCalledWith({
    appId: 1,
    requireSynced: true,
  });
  expect(screen.getByText(/Release review · Scheduled/)).toBeTruthy();
  view.unmount();
  vi.setSystemTime(new Date("2035-05-08T00:00"));
  show();
  expect(screen.getByText(/Review due/)).toBeTruthy();
  expect(screen.getByText(sha)).toBeTruthy();
  expect(mocks.verifyConnection).toHaveBeenCalledTimes(2);
});
it("refuses a past date", async () => {
  show();
  await check();
  fireEvent.change(screen.getByLabelText(/Review time/), {
    target: { value: "2034-05-07T13:15" },
  });
  expect(screen.getByText("Schedule review").hasAttribute("disabled")).toBe(
    true,
  );
});
it("supports hold, verified resume and cancellation", async () => {
  show();
  await schedule();
  await click("Hold");
  expect(screen.getByText(/On hold/)).toBeTruthy();
  await click("Recheck and resume");
  expect(screen.getByText(/destination matched/)).toBeTruthy();
  await click("Cancel review");
  expect(localStorage.getItem(key)).toBeNull();
});
it("preserves a held entry on failed recheck", async () => {
  show();
  await schedule();
  await click("Hold");
  mocks.verifyConnection.mockRejectedValueOnce(Error("fixture"));
  await click("Recheck and resume");
  expect(screen.getByText(/On hold/)).toBeTruthy();
  expect(screen.getByText(/Could not confirm/)).toBeTruthy();
});
it("requires an explicit replacement for a newer version", async () => {
  show();
  await schedule();
  mocks.getCurrentCommitHash.mockResolvedValue({ commitHash: "b".repeat(40) });
  await check();
  expect(localStorage.getItem(key)).toContain(sha);
  await click("Replace scheduled review");
  expect(localStorage.getItem(key)).toContain("b".repeat(40));
  expect(localStorage.getItem(key)).not.toContain(sha);
});
it.each(["commit", "team", "project", "branch", "missing", "dirty", "during"])(
  "blocks confirmation on change or failure (%s)",
  async (which) => {
    show();
    await check();
    if (which === "commit")
      mocks.getCurrentCommitHash.mockResolvedValue({
        commitHash: "c".repeat(40),
      });
    if (which === "team")
      mocks.getApp.mockResolvedValue({ ...app, vercelTeamId: "team_2" });
    if (which === "project")
      mocks.getApp.mockResolvedValue({ ...app, vercelProjectId: "prj_2" });
    if (which === "branch")
      mocks.verifyConnection.mockResolvedValue({
        owner: "team",
        repo: "project",
        branch: "other",
      });
    if (which === "missing")
      mocks.getCurrentCommitHash.mockResolvedValue({ commitHash: null });
    if (which === "dirty")
      mocks.verifyConnection.mockRejectedValue(Error("not in sync"));
    if (which === "during")
      mocks.getCurrentCommitHash
        .mockResolvedValueOnce({ commitHash: sha })
        .mockResolvedValue({ commitHash: "d".repeat(40) });
    await click("Schedule review");
    expect(screen.getByText(/Could not confirm/)).toBeTruthy();
    expect(localStorage.getItem(key)).toBeNull();
  },
);
it("rejects stale writes from another window", async () => {
  show();
  await schedule();
  const other = JSON.stringify({
    ...JSON.parse(localStorage.getItem(key)!),
    zone: "UTC",
    due: Date.now() + 86400000,
  });
  localStorage.setItem(key, other);
  await click("Cancel review");
  expect(localStorage.getItem(key)).toBe(other);
  expect(screen.getByText(/Could not confirm/)).toBeTruthy();
});
it("leaves invalid local records untouched", () => {
  localStorage.setItem(key, "invalid");
  show();
  expect(screen.getByText(/unavailable/)).toBeTruthy();
  expect(localStorage.getItem(key)).toBe("invalid");
});
it("lets a disconnected project remove an existing reminder", async () => {
  const view = show();
  await schedule();
  view.rerender(<ReleaseReview appId={1} linked={false} />);
  expect(screen.queryByText("Check current version")).toBeNull();
  await click("Cancel review");
  await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
});
it("lists active reminders by time, puts holds last and flags shared destinations without publishing", async () => {
  const open = vi.fn();
  show();
  await schedule();
  cleanup();
  const data = JSON.parse(localStorage.getItem(key)!);
  const apps = [
    { id: 1, name: "Later" },
    { id: 2, name: "Earlier" },
    { id: 3, name: "Held" },
    { id: 4, name: "Invalid" },
  ];
  for (const id of [2, 3])
    localStorage.setItem(
      "dyad:release-review:v1:" + id,
      JSON.stringify({
        ...data,
        due: Date.now() - id,
        held: id === 3,
        candidate: { ...data.candidate, appId: id },
      }),
    );
  localStorage.setItem("dyad:release-review:v1:4", JSON.stringify(data));
  render(<ReleaseQueue apps={apps} openApp={open} />);
  fireEvent.click(screen.getByText("Release reviews · 1 due of 3"));
  expect(screen.getAllByText(/Shared target/)).toHaveLength(3);
  expect(
    screen
      .getAllByRole("button")
      .map((b) => b.querySelector("strong")?.textContent),
  ).toEqual(["Earlier", "Later", "Held"]);
  fireEvent.click(screen.getByText("Earlier"));
  expect(open).toHaveBeenCalledWith(2);
  expect(mocks.verifyConnection).toHaveBeenCalledTimes(2);
});
it("reflects local scheduling and cancellation without reloading", async () => {
  render(<ReleaseQueue apps={[{ id: 1, name: "Demo" }]} openApp={vi.fn()} />);
  show();
  await schedule();
  screen.getByText("Release reviews · 0 due of 1");
  await click("Cancel review");
  expect(screen.queryByText(/Release reviews/)).toBeNull();
});

import { nextReviewTime } from "./ReleaseReview";
it("advances missed reviews once while preserving local clock time", () => {
  const start = new Date(2026, 0, 1, 13, 30).getTime();
  const now = new Date(2026, 0, 10, 14, 30).getTime();
  expect(nextReviewTime(start, "daily", now)).toBe(
    new Date(2026, 0, 11, 13, 30).getTime(),
  );
  expect(nextReviewTime(start, "weekly", now)).toBe(
    new Date(2026, 0, 15, 13, 30).getTime(),
  );
});
