import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentToolsSettings } from "./AgentToolsSettings";
const state = vi.hoisted(() => ({
  refreshSettings: vi.fn(),
  setConsent: vi.fn(),
  agentConsentHistory: [
    {
      tool: "write_file",
      from: "ask",
      to: "never",
      timestamp: 100,
      source: "approval",
    },
    { tool: "list_files", from: "always", to: null, timestamp: 200 },
  ],
}));
vi.mock("@/hooks/useAgentTools", () => ({
  useAgentTools: () => ({
    tools: [],
    isLoading: false,
    setConsent: state.setConsent,
  }),
}));
vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: state,
    refreshSettings: state.refreshSettings,
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
afterEach(cleanup);
it("opens a read-only history, refreshes and shows the latest first", async () => {
  render(<AgentToolsSettings />);
  fireEvent.click(screen.getByText("consentHistory.title"));
  await waitFor(() => expect(state.refreshSettings).toHaveBeenCalled());
  const rows = screen.getAllByRole("listitem");
  expect(rows[0].textContent).toContain("list_files");
  expect(rows[0].textContent).toContain("consentHistory.default");
  expect(rows[1].textContent).toContain("write_file");
  expect(rows[1].textContent).toContain("agentPermissions.neverAllow");
  expect(state.setConsent).not.toHaveBeenCalled();
});
it("shows known and unknown provenance and filters without granting permissions", () => {
  render(<AgentToolsSettings />);
  fireEvent.click(screen.getByText("consentHistory.title"));
  screen.getByText("consentHistory.unknown");
  screen.getByText("consentHistory.approval");
  fireEvent.change(screen.getByLabelText("consentHistory.filter"), {
    target: { value: "WRITE" },
  });
  expect(screen.queryByText("list_files")).toBeNull();
  screen.getByText("write_file");
  expect(state.setConsent).not.toHaveBeenCalled();
});
const revokeReads = vi.hoisted(() => vi.fn());
vi.mock("@/ipc/types", () => ({
  ipc: { agent: { revokeTemporaryReads: revokeReads } },
}));
it("revokes temporary approvals independently of permanent preferences and reports errors", async () => {
  revokeReads.mockRejectedValueOnce(Error()).mockResolvedValueOnce(undefined);
  render(<AgentToolsSettings />);
  fireEvent.click(screen.getByText("consentHistory.endReads"));
  await screen.findByText("consentHistory.endError");
  fireEvent.click(screen.getByText("consentHistory.endReads"));
  await screen.findByText("consentHistory.ended");
  expect(revokeReads).toHaveBeenCalledTimes(2);
  expect(state.setConsent).not.toHaveBeenCalled();
});
