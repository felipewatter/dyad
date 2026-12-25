import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppThreadUsage } from "./AppThreadUsage";
const { usage } = vi.hoisted(() => ({ usage: vi.fn() }));
vi.mock("@/ipc/types", () => ({ ipc: { chat: { appThreadUsage: usage } } }));
it("waits for opt-in and never presents absent usage as a zero bill", async () => {
  const client = new QueryClient();
  usage
    .mockResolvedValueOnce([
      {
        provider: "A",
        model: "a",
        persona: "reviewer",
        input: 0,
        output: 0,
        missing: 1,
        threads: 1,
      },
    ])
    .mockResolvedValueOnce([]);
  const view = render(
    <QueryClientProvider client={client}>
      <AppThreadUsage appId={4} />
    </QueryClientProvider>,
  );
  try {
    expect(usage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Subagent usage"));
    await screen.findByText(/Without reported usage 1/);
    expect(screen.queryByText(/Recorded input/)).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "30" } });
    await screen.findByText(/No saved subagent/);
    expect(usage).toHaveBeenLastCalledWith({ appId: 4, days: 30 });
  } finally {
    view.unmount();
    client.clear();
  }
});
