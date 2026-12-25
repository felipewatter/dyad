import { expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  displayPreferences,
  exportDisplay,
  exportSelected,
  importDisplay,
} from "@/lib/display_preferences";
import { DisplayTransfer } from "./DisplayTransfer";
const { save, refresh } = vi.hoisted(() => ({
  save: vi.fn(),
  refresh: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: {},
    updateSettings: save,
    refreshSettings: refresh,
  }),
}));
function file(contents: string) {
  return new File([contents], "settings.json", { type: "application/json" });
}
it("exports only allowlisted values and rejects changes, unexpected keys and invalid versions", async () => {
  const data = displayPreferences({
    zoomLevel: "110",
    autoApproveChanges: true,
    selectedThemeId: "private",
  });
  const text = await exportDisplay(data);
  expect(text).not.toMatch(/private|autoApproveChanges/);
  expect(await importDisplay(file(text))).toEqual(data);
  const bundle = JSON.parse(text);
  for (const bad of [
    { ...bundle, version: 2 },
    { ...bundle, preferences: { ...data, zoomLevel: "125" } },
    { ...bundle, preferences: { ...data, enableShellTool: true } },
    { ...bundle, extra: 1 },
  ]) {
    await expect(importDisplay(file(JSON.stringify(bad)))).rejects.toThrow();
  }
  await expect(importDisplay(file("x".repeat(5000)))).rejects.toThrow(
    /Oversized/,
  );
});
it("allows a dry run and discard before an explicit narrow update", async () => {
  const next = displayPreferences({ zoomLevel: "125" });
  const text = await exportDisplay(next);
  const view = render(<DisplayTransfer />);
  try {
    const select = () =>
      fireEvent.change(screen.getByLabelText("Review a local file"), {
        target: { files: [file(text)] },
      });
    select();
    await screen.findByText("125");
    fireEvent.click(screen.getByText("Discard"));
    expect(save).not.toHaveBeenCalled();
    select();
    fireEvent.click(await screen.findByText("Apply incoming preferences"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(next));
  } finally {
    view.unmount();
  }
});
it.each([true, false])(
  "imports only selected fields and guards undo against later edits (changed %s)",
  async (changed) => {
    save.mockClear();
    const data = displayPreferences({
      zoomLevel: "125",
      autoExpandPreviewPanel: false,
    });
    const view = render(<DisplayTransfer />);
    try {
      fireEvent.change(screen.getByLabelText("Review a local file"), {
        target: { files: [file(await exportDisplay(data))] },
      });
      await screen.findByText("Apply incoming preferences");
      for (const label of [
        "Import Preview device",
        "Import Expand preview",
        "Import Show resource usage",
      ])
        fireEvent.click(screen.getByLabelText(label));
      fireEvent.click(screen.getByText("Apply incoming preferences"));
      const undo = await screen.findByText(/Undo last import/);
      expect(save).toHaveBeenCalledWith({ zoomLevel: "125" });
      refresh.mockResolvedValueOnce({ zoomLevel: changed ? "110" : "125" });
      fireEvent.click(undo);
      if (changed) {
        await screen.findByText(/Undo skipped/);
        expect(save).toHaveBeenCalledTimes(1);
      } else {
        await screen.findByText(/Previous display preferences restored/);
        expect(save).toHaveBeenLastCalledWith({
          zoomLevel: displayPreferences({}).zoomLevel,
        });
      }
    } finally {
      view.unmount();
    }
  },
);
it("supports selective v2 exports, rejects modified entries and imports only included settings", async () => {
  save.mockClear();
  const data = { zoomLevel: "125" as const };
  const text = await exportSelected(data);
  expect(text).not.toContain("previewDeviceMode");
  const parsed = JSON.parse(text);
  expect(parsed.entries).toHaveLength(1);
  expect(await importDisplay(file(text))).toEqual(data);
  for (const changed of [
    { ...parsed, entries: [] },
    { ...parsed, entries: [{ ...parsed.entries[0], bytes: 98 }] },
    { ...parsed, preferences: { ...data, enableShellTool: true } },
  ])
    await expect(
      importDisplay(file(JSON.stringify(changed))),
    ).rejects.toThrow();
  await expect(exportSelected({})).rejects.toThrow();
  const view = render(<DisplayTransfer />);
  try {
    fireEvent.change(screen.getByLabelText("Review a local file"), {
      target: { files: [file(text)] },
    });
    fireEvent.click(await screen.findByText("Apply incoming preferences"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(data));
  } finally {
    view.unmount();
  }
});
const transfer = vi.hoisted(() => vi.fn());
vi.mock("@/ipc/types", () => ({
  ipc: { settings: { transferProject: transfer } },
}));
vi.mock("@/hooks/useLoadApps", () => ({
  useLoadApps: () => ({ apps: [{ id: 11, name: "Sample" }] }),
}));
it("requires an explicit source choice and keeps restore separate", async () => {
  transfer.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const view = render(<DisplayTransfer />);
  try {
    fireEvent.click(screen.getByText("Transfer one project"));
    const button = await screen.findByText("Review source export");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Project to export"), {
      target: { value: "11" },
    });
    fireEvent.click(button);
    await screen.findByText("Cancelled.");
    expect(transfer).toHaveBeenCalledWith({ appId: 11 });
    fireEvent.click(screen.getByText("Restore source as a copy"));
    await screen.findByText(/Transfer complete/);
    expect(transfer).toHaveBeenLastCalledWith({ restore: true });
  } finally {
    view.unmount();
  }
});
