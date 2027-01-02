import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CreateCustomModelDialog } from "./CreateCustomModelDialog";

const createCustomModel = vi.hoisted(() => vi.fn());
vi.mock("@/ipc/types", () => ({
  ipc: { languageModel: { createCustomModel } },
}));
vi.mock("@/lib/toast", () => ({ showError: vi.fn(), showSuccess: vi.fn() }));

afterEach(() => {
  cleanup();
  createCustomModel.mockReset();
});

it.each([
  ["", undefined],
  ["65536", 65536],
  ["1e5", 100000],
] as const)(
  "explains the fallback and saves the entered context window %s",
  async (value, expected) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CreateCustomModelDialog
          isOpen
          onClose={vi.fn()}
          onSuccess={vi.fn()}
          providerId="custom::local"
        />
      </QueryClientProvider>,
    );
    const input = await screen.findByLabelText("Context Window");
    expect(screen.getByText(/If unknown, Dyad assumes 128,000 tokens/).id).toBe(
      input.getAttribute("aria-describedby"),
    );
    fireEvent.change(screen.getByLabelText("Model ID*"), {
      target: { value: "local" },
    });
    fireEvent.change(screen.getByLabelText("Name*"), {
      target: { value: "Local" },
    });
    fireEvent.change(input, { target: { value } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() =>
      expect(createCustomModel).toHaveBeenCalledWith(
        expect.objectContaining({ contextWindow: expected }),
      ),
    );
  },
);
