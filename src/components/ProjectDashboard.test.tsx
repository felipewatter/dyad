import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { vi, expect, it, afterEach } from "vitest";
import { Portfolio } from "./ProjectDashboard";

const { verify, production, openApp } = vi.hoisted(() => ({
  verify: vi.fn(),
  production: vi.fn(),
  openApp: vi.fn(),
}));
const local = vi.hoisted(() => ({ head: vi.fn(), changes: vi.fn() }));
vi.mock("@/ipc/types", () => ({
  ipc: {
    github: { verifyConnection: verify },
    app: { getCurrentCommitHash: local.head },
    git: { getUncommittedFiles: local.changes },
    vercel: { productionSnapshot: production },
  },
}));
vi.mock("@/hooks/useOpenApp", () => ({ useOpenApp: () => openApp }));
vi.mock("@/hooks/useAppCollections", () => ({
  useAppCollections: () => ({ collections: [{ id: 8, name: "Work" }] }),
}));
vi.mock("@/hooks/useLoadApps", () => ({
  useLoadApps: () => ({
    apps: [
      {
        id: 1,
        name: "Alpha",
        githubOrg: "org",
        githubRepo: "store",
        githubBranch: "release",
        vercelTeamId: "team_A",
        vercelProjectId: "shop",
        collectionId: 8,
        isFavorite: true,
      },
      { id: 2, name: "Beta", vercelTeamId: "team_B", vercelProjectId: "shop2" },
      { id: 3, name: "Local" },
    ],
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});
it("filters by branch, favorites and collection and opens a local app without network checks", () => {
  const close = vi.fn();
  render(<Portfolio close={close} />);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "RELEASE" } });
  expect(screen.queryByText("Beta")).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("collections"), {
    target: { value: "8" },
  });
  expect(screen.queryByText("Local")).toBeNull();
  fireEvent.change(screen.getByLabelText("collections"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.queryByText("Beta")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByText("Local"));
  expect(openApp).toHaveBeenCalledWith(3);
  expect(close).toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(production).not.toHaveBeenCalled();
});
it("isolates provider errors and supports a targeted retry", async () => {
  verify
    .mockRejectedValueOnce(Error("private error"))
    .mockResolvedValueOnce({ owner: "org", repo: "store", branch: "release" });
  production.mockResolvedValueOnce({
    teamId: "team_A",
    projectId: "shop",
    createdAt: 1000,
    sha: "b".repeat(40),
  });
  render(<Portfolio close={vi.fn()} />);
  const button = screen.getByLabelText("check GitHub Alpha");
  fireEvent.click(button);
  await screen.findByText(/unknown · checked/);
  expect(screen.queryByText(/private error/)).toBeNull();
  fireEvent.click(screen.getByLabelText("check Vercel Alpha"));
  await screen.findByText(/production.*bbbbbbbbbb/);
  expect(screen.queryByText(/matched/)).toBeNull();
  fireEvent.click(button);
  await screen.findByText(/matched/);
  expect(verify).toHaveBeenCalledWith({ appId: 1, requireSynced: true });
  expect(production).toHaveBeenCalledTimes(1);
});
it("rejects snapshots from another team", async () => {
  production.mockResolvedValueOnce({
    teamId: "team_A",
    projectId: "shop2",
    createdAt: 1000,
    sha: "b".repeat(40),
  });
  render(<Portfolio close={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("check Vercel Beta"));
  await screen.findByText(/unknown · checked/);
  expect(screen.queryByText(/bbbbbbbbbb/)).toBeNull();
});
it("persists checks across remounts, flags stale data and clears locally", async () => {
  verify.mockResolvedValue({ owner: "org", repo: "store", branch: "release" });
  const view = render(<Portfolio close={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("check GitHub Alpha"));
  await screen.findByText(/matched/);
  view.unmount();
  const key = "dyad:portfolio:v1:1:GitHub";
  const history = JSON.parse(localStorage.getItem(key)!);
  history.values[0].at -= 86401000;
  localStorage.setItem(key, JSON.stringify(history));
  render(<Portfolio close={vi.fn()} />);
  screen.getByText(/matched.*stale/);
  expect(verify).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("clear"));
  expect(localStorage.getItem(key)).toBeNull();
  expect(screen.queryByText(/matched/)).toBeNull();
});
it("ignores mismatched identities and malformed records", () => {
  localStorage.setItem(
    "dyad:portfolio:v1:1:GitHub",
    JSON.stringify({
      identity: "different",
      values: [{ at: 1, status: "matched" }],
    }),
  );
  localStorage.setItem("dyad:portfolio:v1:1:Vercel", "invalid");
  render(<Portfolio close={vi.fn()} />);
  expect(screen.queryByText(/matched/)).toBeNull();
  expect(verify).not.toHaveBeenCalled();
});
it("queues only visible providers and continues after a failed read", async () => {
  render(<Portfolio close={vi.fn()} />);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Alpha" },
  });
  verify.mockRejectedValueOnce(Error());
  production.mockResolvedValueOnce(null);
  fireEvent.click(screen.getByText("checkVisible"));
  await screen.findByText("checkVisible");
  expect(verify).toHaveBeenCalledTimes(1);
  expect(production).toHaveBeenCalledExactlyOnceWith({ appId: 1 });
});
it("stops the queue after the in-flight check", async () => {
  let finish!: () => void;
  verify.mockImplementationOnce(
    () =>
      new Promise<void>((r) => {
        finish = r;
      }),
  );
  render(<Portfolio close={vi.fn()} />);
  fireEvent.click(screen.getByText("checkVisible"));
  fireEvent.click(await screen.findByText(/stopBatch/));
  finish();
  await screen.findByText("checkVisible");
  expect(production).not.toHaveBeenCalled();
});
it.each([
  ["sameCommit", "a".repeat(40), false, false],
  ["differentCommit", "a".repeat(39) + "b", false, false],
  ["uncommitted", "a".repeat(40), true, false],
  ["unknown", "a".repeat(10), false, false],
  ["unknown", "a".repeat(40), false, true],
] as const)(
  "compares only complete stable local and production identifiers (%s)",
  async (label, sha, dirty, moved) => {
    local.head
      .mockResolvedValueOnce({ commitHash: "a".repeat(40) })
      .mockResolvedValueOnce({ commitHash: (moved ? "c" : "a").repeat(40) });
    local.changes.mockResolvedValueOnce(dirty ? [{ path: "change.ts" }] : []);
    production.mockResolvedValueOnce({
      teamId: "team_A",
      projectId: "shop",
      createdAt: 1000,
      sha,
    });
    render(<Portfolio close={vi.fn()} />);
    expect(local.head).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("check Vercel Alpha"));
    await screen.findByText(new RegExp("production.*" + label));
    if (label !== "sameCommit")
      expect(screen.queryByText(/sameCommit/)).toBeNull();
  },
);

it("filters stale linked observations without fetching or carrying results to a new target", () => {
  const key = "dyad:portfolio:v1:2:Vercel";
  localStorage.setItem(
    key,
    JSON.stringify({
      identity: JSON.stringify(["shop2", "team_B"]),
      values: [{ at: Date.now() - 86400001, status: "production" }],
    }),
  );
  render(<Portfolio close={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("freshness"), {
    target: { value: "stale" },
  });
  expect(screen.queryByText("Alpha")).toBeNull();
  screen.getByText("Beta");
  expect(production).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("freshness"), {
    target: { value: "unchecked" },
  });
  expect(screen.queryByText("Beta")).toBeNull();
  screen.getByText("Alpha");
});
it("keeps priority and searchable tags on this device across reopen", () => {
  const first = render(<Portfolio close={vi.fn()} />);
  const change = (name: string, value: string) =>
    fireEvent.change(
      name === "priority"
        ? screen.getByRole("combobox", { name: "priority" })
        : screen.getByLabelText(name),
      { target: { value } },
    );
  change("priority Alpha", "high");
  change("tags Alpha", "School,  school , Classes");
  fireEvent.click(screen.getByLabelText("saveLabels Alpha"));
  first.unmount();
  render(<Portfolio close={vi.fn()} />);
  change("priority", "high");
  screen.getByText("Alpha");
  expect(screen.queryByText("Beta")).toBeNull();
  change("priority", "");
  change("labels", "classes");
  expect(screen.queryByText("Local")).toBeNull();
  change("labels", "");
  screen.getByText("Local");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "SCHOOL" },
  });
  screen.getByText("Alpha");
  expect(screen.queryByText("Beta")).toBeNull();
  expect(verify).not.toHaveBeenCalled();
  expect(production).not.toHaveBeenCalled();
});
it("rejects oversized tags without overwriting saved choices", () => {
  render(<Portfolio close={vi.fn()} />);
  const input = () => screen.getByLabelText("tags Alpha");
  const save = () => fireEvent.click(screen.getByLabelText("saveLabels Alpha"));
  fireEvent.change(input(), { target: { value: "valid" } });
  save();
  fireEvent.change(input(), { target: { value: "x".repeat(33) } });
  save();
  screen.getByText("labelsFailed");
  expect(localStorage.getItem("dyad:portfolio-labels:v1:1")).toContain("valid");
});
