import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ipc } from "@/ipc/types";
import { Button } from "./ui/button";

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
        <ul className="divide-y max-h-64 overflow-y-auto scrollbar-on-hover">
          {query.data.map((r) => (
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
      ) : (
        <p>No saved subagent threads in this period.</p>
      )}
    </details>
  );
}
