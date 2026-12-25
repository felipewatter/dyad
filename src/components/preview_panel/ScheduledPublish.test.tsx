import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduledPublish } from "./ScheduledPublish";
const schedule = vi.hoisted(() => vi.fn());
vi.mock("@/ipc/types", () => ({
  ipc: { vercel: { scheduledPublish: schedule } },
}));
afterEach(() => {
  cleanup();
  schedule.mockReset();
});
const record = {
  id: "review",
  due: 5000,
  sha: "f".repeat(40),
  project: "site",
  status: "queued",
};
it("requests a review only on demand and cancels the specific approval", async () => {
  schedule.mockResolvedValue(null);
  render(<ScheduledPublish appId={9} linked />);
  await waitFor(() =>
    expect(schedule).toHaveBeenCalledWith({ action: "status", appId: 9 }),
  );
  expect(schedule).toHaveBeenCalledTimes(1);
  const value = "2030-04-04T13:10";
  fireEvent.change(screen.getByLabelText(/Release within/), {
    target: { value },
  });
  schedule.mockResolvedValue(record);
  fireEvent.click(screen.getByText("Verify and review automatic release"));
  const cancel = await screen.findByText("Cancel automatic release");
  expect(schedule).toHaveBeenCalledWith({
    action: "schedule",
    appId: 9,
    due: new Date(value).getTime(),
  });
  schedule.mockResolvedValue({ ...record, status: "cancelled" });
  fireEvent.click(cancel);
  await screen.findByText(/Cancelled/);
  expect(schedule).toHaveBeenCalledWith({
    action: "cancel",
    appId: 9,
    id: "review",
  });
});
it("exposes uncertain outcomes without automatic resubmission", async () => {
  schedule.mockResolvedValue({ ...record, status: "uncertain" });
  render(<ScheduledPublish appId={9} linked={false} />);
  await screen.findByText(/Result unknown/);
  expect(screen.queryByRole("button")).toBeNull();
  expect(schedule).toHaveBeenCalledTimes(1);
});
it("binds replacement review to the displayed release", async () => {
  schedule.mockResolvedValue(record);
  render(<ScheduledPublish appId={12} linked />);
  const button = await screen.findByText("Review replacement release");
  const value = "2030-04-04T13:10";
  fireEvent.change(screen.getByLabelText(/Release within/), {
    target: { value },
  });
  fireEvent.click(button);
  await waitFor(() =>
    expect(schedule).toHaveBeenCalledWith({
      action: "replace",
      appId: 12,
      id: record.id,
      due: new Date(value).getTime(),
    }),
  );
});
