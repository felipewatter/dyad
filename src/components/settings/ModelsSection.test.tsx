import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ModelsSection } from "./ModelsSection";

const mocks = vi.hoisted(() => ({
  useLanguageModelsForProvider: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/ipc/types", () => ({
  ipc: { languageModel: { refreshCustomProviderModels: mocks.refresh } },
}));
vi.mock("@/lib/toast", () => ({
  showSuccess: mocks.success,
  showError: mocks.error,
}));
vi.mock("@/hooks/useLanguageModelsForProvider", () => ({
  useLanguageModelsForProvider: mocks.useLanguageModelsForProvider,
}));

vi.mock("@/hooks/useDeleteCustomModel", () => ({
  useDeleteCustomModel: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/components/CreateCustomModelDialog", () => ({
  CreateCustomModelDialog: () => null,
}));

vi.mock("@/components/EditCustomModelDialog", () => ({
  EditCustomModelDialog: () => null,
}));

vi.mock("@/components/FetchModelsDialog", () => ({
  FetchModelsDialog: () => null,
}));

describe("ModelsSection", () => {
  beforeEach(() => {
    mocks.useLanguageModelsForProvider.mockReset();
  });

  it("distinguishes an unknown limit from a configured window of the same size", () => {
    mocks.useLanguageModelsForProvider.mockReturnValue({
      data: [
        { apiName: "unknown", displayName: "Unknown", type: "custom" },
        {
          apiName: "known",
          displayName: "Known",
          type: "custom",
          contextWindow: 128000,
        },
        { apiName: "cloud", displayName: "Cloud", type: "cloud" },
      ],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ModelsSection providerId="custom::vllm" />
      </QueryClientProvider>,
    );
    expect(
      screen.getByText("Unknown context limit · Dyad assumes 128,000 tokens"),
    ).toBeTruthy();
    expect(screen.getByText("Saved limit · 128,000 tokens")).toBeTruthy();
  });

  it("shows server values separately and refreshes only the selected provider", async () => {
    mocks.useLanguageModelsForProvider.mockReturnValue({
      data: [
        {
          type: "custom",
          apiName: "my-model",
          displayName: "My model",
          detectedContextWindow: 65536,
        },
      ],
    });
    mocks.refresh.mockResolvedValueOnce({ detected: 1, unknown: 0 });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ModelsSection providerId="custom::local" />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Last detected.*65,536 tokens/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh limits" }));
    await waitFor(() =>
      expect(mocks.refresh).toHaveBeenCalledWith({
        providerId: "custom::local",
      }),
    );
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
  });

  it("keeps Import Models available when loading saved models fails", () => {
    mocks.useLanguageModelsForProvider.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error("offline"),
    });

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ModelsSection providerId="custom::vllm" />
      </QueryClientProvider>,
    );

    const importButton = screen.getByRole("button", { name: /Import Models/ });
    expect((importButton as HTMLButtonElement).disabled).toBe(false);
  });
});
