import { expect, it, vi } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BackupReview } from "./BackupReview";
const { check } = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("@/ipc/types", () => ({ ipc: { settings: { reviewBackups: check } } }));
it("reviews only on demand and distinguishes mismatches from omitted data", async () => {
  const client = new QueryClient();
  check.mockResolvedValue({
    available: true,
    limited: false,
    rows: [
      {
        timestamp: null,
        settings: "omitted",
        database: "mismatch",
        settingsJson: "skipped",
        sqlite: "skipped",
      },
    ],
  });
  const view = render(
    <QueryClientProvider client={client}>
      <BackupReview />
    </QueryClientProvider>,
  );
  try {
    expect(check).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Check backups" }));
    await screen.findByText(/Database · Checksum mismatch/);
    screen.getByText(/Settings · Not included/);
    screen.getByText(/SQLite · Read check skipped/);
    screen.getByText(/Keep the original/);
  } finally {
    view.unmount();
    client.clear();
  }
});
