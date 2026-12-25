import { warningKey } from "./chat/usage_preflight";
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
  const grouped = rows.some((r) => r.chatId !== undefined);
  return [
    "window_days," +
      (grouped ? "chat_id," : "") +
      "provider,model,persona,threads,missing_usage,reported_input_tokens,reported_output_tokens",
    ...rows.map((r) =>
      [
        days,
        ...(grouped ? [r.chatId ?? ""] : []),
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

function ProjectWarning({
  appId,
  days,
  data,
}: {
  appId: number;
  days: number;
  data: Usage[];
}) {
  const key = warningKey(appId, days);
  const [ask, setAsk] = useState(() => {
    try {
      return localStorage.getItem(key + ":ask") === "1";
    } catch {
      return false;
    }
  });
  const valid = (v: string) =>
    /^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v));
  const [saved, setSaved] = useState<string | null>(() => {
    try {
      const v = localStorage.getItem(key);
      if (v === null) return "";
      if (valid(v)) return v;
    } catch {
      /* unavailable */
    }
    return null;
  });
  const [draft, setDraft] = useState(saved ?? "");
  const [failed, setFailed] = useState(false);
  const recorded = data.filter((r) => r.threads > r.missing);
  const missing = data.some((r) => r.missing > 0);
  const total = recorded.reduce((s, r) => s + r.input + r.output, 0);
  function save(v: string) {
    try {
      if (v === "") {
        localStorage.removeItem(key + ":ask");
        setAsk(false);
        localStorage.removeItem(key);
      } else if (valid(v)) localStorage.setItem(key, v);
      else return;
      setSaved(v);
      setDraft(v);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="space-y-2 rounded border p-2">
      <label>
        Project token warning ({days}d){" "}
        <input
          type="number"
          min="1"
          step="1"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <Button
        size="sm"
        variant="outline"
        disabled={!valid(draft) || draft === saved}
        onClick={() => save(draft)}
      >
        Save on this device
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={saved === ""}
        onClick={() => save("")}
      >
        Clear project warning
      </Button>
      {(failed || saved === null) && (
        <p role="alert">Project warning storage unavailable or invalid.</p>
      )}
      {saved && (
        <label className="block">
          <input
            type="checkbox"
            checked={ask}
            onChange={(e) => {
              try {
                if (e.target.checked) localStorage.setItem(key + ":ask", "1");
                else localStorage.removeItem(key + ":ask");
                setAsk(e.target.checked);
                setFailed(false);
              } catch {
                setFailed(true);
              }
            }}
          />{" "}
          Ask before sending or queuing a chat message when this threshold is
          reached or counters are incomplete
        </label>
      )}
      {saved && (
        <p role="status">
          All models · {recorded.length ? total.toLocaleString() : "Unknown"} /{" "}
          {Number(saved).toLocaleString()} reported tokens ·{" "}
          {total >= Number(saved)
            ? "Project limit reached"
            : missing
              ? "Incomplete data"
              : total >= Number(saved) * 0.8
                ? "Approaching project limit"
                : "Below limit"}
          . {missing && "Some usage is unknown. "}
          {ask
            ? "Composer confirmation enabled. Automated calls continue."
            : "Advisory only. Requests continue."}
        </p>
      )}
    </div>
  );
}
function Breakdown({
  data,
  days,
  appId,
}: {
  data: Usage[];
  days: number;
  appId: number;
}) {
  const [filter, setFilter] = useState("");
  const [threshold, setThreshold] = useState("");
  const rows = data.filter((r) =>
    [
      r.provider,
      r.model,
      r.persona,
      r.chatId === undefined ? "" : "chat #" + r.chatId,
    ].some((s) => s.toLowerCase().includes(filter.trim().toLowerCase())),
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
      <ProjectWarning appId={appId} days={days} data={data} />
      <label className="block">
        Filter by provider, model or role
        {data[0]?.chatId !== undefined && " or chat number"}{" "}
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
                key={JSON.stringify([r.provider, r.model, r.persona, r.chatId])}
                className="py-2 break-words"
              >
                <strong>
                  {r.chatId !== undefined && "Chat #" + r.chatId + " · "}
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
  const [byChat, setByChat] = useState(false);
  const query = useQuery({
    queryKey: ["app-thread-usage", appId, days, byChat],
    queryFn: () =>
      ipc.chat.appThreadUsage({
        appId,
        days,
        ...(byChat ? { byChat: true } : {}),
      }),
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
        <label>
          <input
            type="checkbox"
            checked={byChat}
            onChange={(e) => setByChat(e.target.checked)}
          />{" "}
          Group by chat
        </label>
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
          key={JSON.stringify([appId, days, byChat])}
          appId={appId}
          data={query.data}
          days={days}
        />
      ) : (
        <p>No saved subagent threads in this period.</p>
      )}
    </details>
  );
}
