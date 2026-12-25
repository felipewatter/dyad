import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { vi, expect, it, afterEach } from "vitest";
import { Portfolio } from "./ProjectDashboard";

const { verify, production, openApp } = vi.hoisted(() => ({
  verify: vi.fn(),
  production: vi.fn(),
  openApp: vi.fn(),
}));
vi.mock("@/ipc/types", () => ({
  ipc: {
    github: { verifyConnection: verify },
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
