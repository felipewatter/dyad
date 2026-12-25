import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ipc } from "@/ipc/types";
import { Button } from "./ui/button";

type Usage = Awaited<ReturnType<typeof ipc.chat.appThreadUsage>>[number];

function cell(value: string) {
  const flat = value.replace(/[\x00-\x1f]/g, " ");
  const safe = /^\s*[=+@-]/.test(flat) ? "'" + flat : flat;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function usageCsv(rows: Usage[], days: number) {
  return [
    "window_days,provider,model,persona,threads,missing_usage,reported_input_tokens,reported_output_tokens",
    ...rows.map((r) =>
      [
        days,
        cell(r.provider),
        cell(r.model),
        cell(r.persona),
        r.threads,
        r.missing,
        r.missing < r.threads ? r.input : "",
        r.missing < r.threads ? r.output : "",
      ].join(","),
    ),
  ].join("\r\n");
}

function Breakdown({ data, days }: { data: Usage[]; days: number }) {
  const [filter, setFilter] = useState("");
  const [threshold, setThreshold] = useState("");
  const rows = data.filter((r) =>
    [r.provider, r.model, r.persona].some((s) =>
      s.toLowerCase().includes(filter.trim().toLowerCase()),
    ),
  );
  const totals = rows.reduce(
    (sum, r) => ({
      threads: sum.threads + r.threads,
      missing: sum.missing + r.missing,
      tokens: sum.tokens + (r.missing < r.threads ? r.input + r.output : 0),
    }),
    { threads: 0, missing: 0, tokens: 0 },
  );
  function download() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([usageCsv(rows, days)], { type: "text/csv;charset=utf-8" }),
    );
    link.href = url;
    link.download = "subagent-usage-" + days + "d.csv";
    try {
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  return (
    <div className="mt-2 space-y-2">
      <label className="block">
        Filter by provider, model or role{" "}
        <input
          type="search"
          className="rounded border px-1"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </label>
      <label className="block">
        Token warning for this view{" "}
        <input
          type="number"
          min={1}
          step={1}
          className="rounded border px-1"
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
        />
      </label>
      {rows.length === 0 ? (
        <p>No matches</p>
      ) : (
        <>
          <p>
            Reported tokens ·{" "}
            {totals.threads > totals.missing
              ? totals.tokens.toLocaleString()
              : "Unknown"}{" "}
            · Coverage {totals.threads - totals.missing}/{totals.threads}{" "}
            threads
          </p>
          {Number.isSafeInteger(Number(threshold)) &&
            Number(threshold) > 0 &&
            totals.tokens >= Number(threshold) && (
              <p role="status">
                Token threshold reached for the filtered results. This warning
                does not stop requests.
              </p>
            )}
          <Button type="button" variant="outline" size="sm" onClick={download}>
            Export filtered CSV
          </Button>
          <ul className="divide-y max-h-64 overflow-y-auto scrollbar-on-hover">
            {rows.map((r) => (
              <li
                key={JSON.stringify([r.provider, r.model, r.persona])}
                className="py-2 break-words"
              >
                <strong>
                  {r.provider} · {r.model} · {r.persona}
                </strong>
                <p>
                  Threads {r.threads} · Without reported usage {r.missing}
                </p>
                {r.missing < r.threads && (
                  <p>
                    Recorded input {r.input.toLocaleString()} · Output{" "}
                    {r.output.toLocaleString()}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function AppThreadUsage({ appId }: { appId: number }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<1 | 7 | 30>(7);
  const query = useQuery({
    queryKey: ["app-thread-usage", appId, days],
    queryFn: () => ipc.chat.appThreadUsage({ appId, days }),
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  return (
    <details
      className="mb-3 rounded border p-2 text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer">Subagent usage</summary>
      <p className="my-2">
        Cumulative tokens on saved subagent threads created during this window.
        Excludes primary requests and deleted history. Missing counters are
        unknown. Check the provider for actual billing.
      </p>
      <div className="flex gap-2 items-center">
        <select
          aria-label="Thread creation window"
          value={days}
          onChange={(e) => setDays(Number(e.target.value) as 1 | 7 | 30)}
        >
          <option value="1">Last 24 hours</option>
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh
        </Button>
      </div>
      {query.isError ? (
        <p role="alert">Usage unavailable</p>
      ) : query.isFetching ? (
        <p role="status">Loading…</p>
      ) : query.data?.length ? (
        <Breakdown
          key={JSON.stringify([appId, days])}
          data={query.data}
          days={days}
        />
      ) : (
        <p>No saved subagent threads in this period.</p>
      )}
    </details>
  );
}
