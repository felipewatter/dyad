import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ProjectChecksPanel } from "./ProjectChecksPanel";
const { request, save, openApp } = vi.hoisted(() => ({
  request: vi.fn(),
  openApp: vi.fn(),
  save: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/hooks/useOpenApp", () => ({ useOpenApp: () => openApp }));
vi.mock("@/ipc/types", () => ({ ipc: { github: { projectChecks: request } } }));
vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({ settings: {}, updateSettings: save }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
it("shows the active project, keeps settings opt-in, and exposes cancellation and retries", async () => {
  const row = {
    appId: 1,
    name: "Store",
    owner: "team",
    repo: "web",
    branch: "dev",
    state: "checking",
  };
  request.mockImplementation(async ({ action }) =>
    action === "cancel"
      ? {
          rows: [{ ...row, state: "cancelled" }],
          running: false,
          canRetry: true,
        }
      : { rows: [row], running: true, canRetry: false },
  );
  const view = render(<ProjectChecksPanel />);
  try {
    expect(request).toHaveBeenCalledWith({ action: "startup" });
    fireEvent.click(await screen.findByRole("button", { name: "title · 0/1" }));
    await screen.findByText("Store");
    screen.getByText("team/web · dev");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "startup" }));
    expect(save).toHaveBeenCalledWith({ checkGithubUpdatesOnStartup: true });
    fireEvent.click(screen.getByText("cancel"));
    fireEvent.click(await screen.findByText("retry"));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({ action: "retry" }),
    );
  } finally {
    view.unmount();
  }
});
it("filters incoming changes and opens only the selected project without syncing", async () => {
  const repo = { owner: "team", repo: "web", branch: "prod" };
  request.mockClear();
  request.mockResolvedValue({
    running: false,
    rows: [
      { ...repo, appId: 7, name: "One", state: "behind" },
      { ...repo, appId: 8, name: "Two", state: "ahead" },
    ],
  });
  const view = render(<ProjectChecksPanel />);
  try {
    fireEvent.click(await screen.findByRole("button", { name: "title · 2/2" }));
    fireEvent.click(await screen.findByText("incoming (1)"));
    expect(screen.queryByText("Two")).toBeNull();
    fireEvent.click(screen.getByText("checkOne"));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({ action: "start", onlyAppId: 7 }),
    );
    const count = request.mock.calls.length;
    fireEvent.click(screen.getByText("exclude"));
    expect(save).toHaveBeenCalledWith({ skipGithubStartupAppIds: [7] });
    fireEvent.click(screen.getByText("open"));
    expect(openApp).toHaveBeenCalledWith(7);
    expect(request.mock.calls.length).toBe(count);
  } finally {
    view.unmount();
  }
});
