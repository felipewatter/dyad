import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi, afterEach } from "vitest";
import { ProjectSpend, spendCsv } from "./ProjectSpend";
import { money, type SpendBook } from "@/shared/project_spend";
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/ipc/types", () => ({ ipc: { chat: { projectSpend: request } } }));
afterEach(() => {
  cleanup();
  request.mockReset();
});
it("enables a BRL policy only after explicit submission with valid rates", async () => {
  const client = new QueryClient();
  request.mockResolvedValue(null);
  render(
    <QueryClientProvider client={client}>
      <ProjectSpend appId={34} />
    </QueryClientProvider>,
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Project AI spending"));
  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await screen.findByText("Enable local tracking");
  change("Currency", "BRL");
  change("Budget (0 disables)", "1,50");
  fireEvent.click(screen.getByText("Enable local tracking"));
  await screen.findByRole("alert");
  expect(request).toHaveBeenCalledTimes(1);
  change("Reserve per priced request", "0,10");
  fireEvent.click(screen.getByText("Add model rate"));
  change("input", "2,05");
  change("output", "7");
  change("model", "model");
  change("provider", "vendor");
  fireEvent.click(screen.getByText("Enable local tracking"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      appId: 34,
      request: {
        action: "save",
        version: 0,
        settings: {
          currency: "BRL",
          limit: 1500000,
          turnLimit: 0,
          reserve: 100000,
          days: 7,
          rates: [
            {
              input: 2050000,
              output: 7000000,
              provider: "vendor",
              model: "model",
            },
          ],
        },
      },
    }),
  );
  client.clear();
});
it("leaves estimates blank for missing usage and escapes formula-like identifiers", () => {
  const book: SpendBook = {
    schema: 1,
    version: 4,
    settings: { currency: "USD", limit: 0, reserve: 0, rates: [], days: 1 },
    entries: [
      {
        id: "id",
        at: 0,
        chatId: 1,
        provider: "=1+1",
        model: "x",
        connection: "api-key",
        status: "unknown",
        reserve: 100000,
        purpose: "chat",
        version: 4,
      },
    ],
  };
  const row = spendCsv(book).split("\r\n")[1];
  expect(row).toContain('"\'=1+1"');
  expect(row).toMatch(/,4,,0\.10$/);
  expect(money(1)).toBe("0.000001");
});
