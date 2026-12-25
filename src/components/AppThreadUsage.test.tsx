import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppThreadUsage, usageCsv } from "./AppThreadUsage";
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
const row = {
  provider: "Vendor",
  model: "rapid",
  persona: "reader",
  threads: 2,
  missing: 1,
  input: 200,
  output: 30,
};
it("quotes CSV cells, neutralizes spreadsheet formulas and preserves missing counters", () => {
  const csv = usageCsv(
    [
      {
        ...row,
        provider: " =1+2",
        model: 'A,"B"',
        persona: "a\nb",
        missing: 2,
      },
      row,
    ],
    7,
  );
  expect(csv.split("\r\n")).toEqual([
    expect.stringContaining("missing_usage"),
    `7,"' =1+2","A,""B""","a b",2,2,,`,
    `7,"Vendor","rapid","reader",2,1,200,30`,
  ]);
});
it("filters totals, coverage and threshold together", async () => {
  const client = new QueryClient();
  usage.mockResolvedValueOnce([row, { ...row, model: "deep", input: 100 }]);
  const view = render(
    <QueryClientProvider client={client}>
      <AppThreadUsage appId={8} />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(screen.getByText("Subagent usage"));
    await screen.findByText(/360 · Coverage 2\/4/);
    fireEvent.change(screen.getByLabelText(/Token warning/), {
      target: { value: "300" },
    });
    screen.getByText(/threshold reached/);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "RAPID" },
    });
    screen.getByText(/230 · Coverage 1\/2/);
    expect(screen.queryByText(/threshold reached/)).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "other" },
    });
    expect(screen.queryByText("Export filtered CSV")).toBeNull();
  } finally {
    view.unmount();
    client.clear();
  }
});
it("persists project warnings across refresh, isolated from filters and period", async () => {
  const client = new QueryClient();
  usage.mockResolvedValue([row, { ...row, model: "deep", input: 100 }]);
  const view = render(
    <QueryClientProvider client={client}>
      <AppThreadUsage appId={26} />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(screen.getByText("Subagent usage"));
    fireEvent.change(await screen.findByLabelText(/Project token warning/), {
      target: { value: "300" },
    });
    fireEvent.click(screen.getByText("Save on this device"));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "other" },
    });
    screen.getByText(/Project limit reached/);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "1" } });
    await screen.findByLabelText(/warning \(1d\)/);
    expect(screen.queryByText(/Project limit reached/)).toBeNull();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "7" } });
    await screen.findByText(/Project limit reached/);
    fireEvent.click(screen.getByText("Clear project warning"));
    expect(screen.queryByText(/Project limit reached/)).toBeNull();
  } finally {
    view.unmount();
    client.clear();
    localStorage.clear();
    usage.mockReset();
  }
});
it("splits identical model rows by chat on request and filters the export", async () => {
  const client = new QueryClient();
  const split = [
    { ...row, chatId: 41 },
    { ...row, chatId: 52 },
  ];
  usage.mockResolvedValueOnce([row]).mockResolvedValueOnce(split);
  const view = render(
    <QueryClientProvider client={client}>
      <AppThreadUsage appId={15} />
    </QueryClientProvider>,
  );
  try {
    fireEvent.click(screen.getByText("Subagent usage"));
    await screen.findByText(/230 · Coverage/);
    fireEvent.click(screen.getByLabelText("Group by chat"));
    await screen.findByText(/Chat #41/);
    expect(usage).toHaveBeenLastCalledWith({
      appId: 15,
      days: 7,
      byChat: true,
    });
    screen.getByText(/460 · Coverage/);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "#52" },
    });
    expect(screen.queryByText(/Chat #41/)).toBeNull();
    screen.getByText(/230 · Coverage/);
    expect(usageCsv(split.slice(1), 7).split("\r\n")).toEqual([
      expect.stringContaining("window_days,chat_id,provider"),
      '7,52,"Vendor","rapid","reader",2,1,200,30',
    ]);
  } finally {
    view.unmount();
    client.clear();
    usage.mockReset();
  }
});

import {
  readLimits,
  projectWarnings,
  warningKey,
} from "./chat/usage_preflight";
it("checks only enabled windows of this project before submitting", async () => {
  const key = warningKey(78, 7);
  try {
    localStorage.setItem(key, "230");
    expect(readLimits(78)).toEqual([]);
    localStorage.setItem(key + ":ask", "1");
    expect(readLimits(79)).toEqual([]);
    const limits = readLimits(78);
    expect(await projectWarnings(limits, async () => [row])).toEqual([
      "7d: 230 of 230 recorded subagent tokens.",
    ]);
    expect(
      await projectWarnings(limits, async () => [{ ...row, input: 1 }]),
    ).toEqual(["7d: Incomplete usage."]);
    expect(
      await projectWarnings(limits, async () => {
        throw Error();
      }),
    ).toEqual(["7d: Usage unavailable."]);
    expect(
      await projectWarnings(limits, async () => [
        { ...row, input: 1, missing: 0 },
      ]),
    ).toEqual([]);
  } finally {
    localStorage.clear();
  }
});
