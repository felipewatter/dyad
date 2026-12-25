import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ipc } from "@/ipc/types";
import {
  dayMs,
  periodTotals,
  money,
  type SpendAction,
  type SpendBook,
  type SpendSettings,
} from "@/shared/project_spend";
import { Button } from "./ui/button";

function decimal(raw: string) {
  const match = /^(\d{1,7})(?:[.,](\d{1,6}))?$/.exec(raw.trim());
  if (!match) throw Error();
  return Number(match[1]) * 1e6 + Number((match[2] ?? "").padEnd(6, "0"));
}
function quote(value: string) {
  const clean = value.replace(/[\x00-\x1f]/g, " ");
  return (
    '"' +
    (/^\s*[=+@-]/.test(clean) ? "'" : "") +
    clean.replaceAll('"', '""') +
    '"'
  );
}
export function spendCsv(book: SpendBook) {
  return [
    "request_id,start_utc,chat,turn,purpose,connection,provider,model,input,output,cache_read,cache_write,status,currency,input_per_million,output_per_million,rate_version,estimated,reserved",
    ...book.entries.map((e) =>
      [
        e.id,
        new Date(e.at).toISOString(),
        e.chatId,
        e.turn,
        e.purpose,
        e.connection,
        quote(e.provider),
        quote(e.model),
        e.input,
        e.output,
        e.read,
        e.write,
        e.status,
        book.settings.currency,
        e.price && money(e.price.input),
        e.price && money(e.price.output),
        e.version,
        e.cost === undefined ? "" : money(e.cost),
        money(e.reserve),
      ].join(","),
    ),
  ].join("\r\n");
}
function download(book: SpendBook) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([spendCsv(book)], { type: "text/csv;charset=utf-8" }),
  );
  try {
    link.href = url;
    link.download = "project-usage.csv";
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
const initial: SpendSettings = {
  currency: "USD",
  days: 7,
  limit: 0,
  reserve: 0,
  rates: [],
};
function Editor({
  book,
  submit,
  busy,
}: {
  book: SpendBook | null;
  submit: (request: SpendAction) => void;
  busy: boolean;
}) {
  const settings = book?.settings ?? initial;
  const [currency, setCurrency] = useState(settings.currency);
  const [days, setDays] = useState(settings.days);
  const [limit, setLimit] = useState(money(settings.limit));
  const [turnLimit, setTurnLimit] = useState(money(settings.turnLimit ?? 0));
  const [reserve, setReserve] = useState(money(settings.reserve));
  const [rates, setRates] = useState(() =>
    settings.rates.map((r) => ({
      ...r,
      input: money(r.input),
      output: money(r.output),
    })),
  );
  const [invalid, setInvalid] = useState(false);
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState("");
  const now = Date.now();
  const entries = book?.entries ?? [];
  const { cost, reserved, unknown } = periodTotals(entries, settings.days, now);
  const recent = entries.filter((e) => e.at > now - dayMs * settings.days);
  const rows = recent.filter(
    (e) =>
      (!scope || e.purpose === scope) &&
      [e.provider, e.model, String(e.chatId)].some((s) =>
        s.toLowerCase().includes(filter.trim().toLowerCase()),
      ),
  );
  const lastModels = Array.from(
    new Set(
      entries
        .filter((e) => e.connection === "api-key")
        .map((e) => JSON.stringify([e.provider, e.model])),
    ),
  );
  function save() {
    try {
      const policy = {
        currency,
        days,
        limit: decimal(limit),
        turnLimit: decimal(turnLimit),
        reserve: decimal(reserve),
        rates: rates.map((r) => ({
          ...r,
          provider: r.provider.trim(),
          model: r.model.trim(),
          input: decimal(r.input),
          output: decimal(r.output),
        })),
      };
      if (
        policy.limit &&
        (!policy.reserve ||
          policy.reserve > policy.limit ||
          !policy.rates.some((r) => r.input || r.output))
      )
        throw Error();
      if (
        policy.turnLimit &&
        (policy.turnLimit > policy.limit || policy.turnLimit < policy.reserve)
      )
        throw Error();
      if (policy.rates.some((r) => !r.provider || !r.model)) throw Error();
      setInvalid(false);
      submit({ action: "save", version: book?.version ?? 0, settings: policy });
    } catch {
      setInvalid(true);
    }
  }
  return (
    <div className="space-y-2">
      {book && (
        <>
          <p role="status">
            Last {settings.days}d · Estimated {settings.currency}{" "}
            {recent.some((e) => e.cost !== undefined) ? money(cost) : "unknown"}{" "}
            · Reserved {money(reserved)} · {unknown} without an estimate
            {settings.limit > 0 && (
              <>
                {" "}
                · Remaining{" "}
                {money(Math.max(0, settings.limit - cost - reserved))} /{" "}
                {money(settings.limit)}
                {cost + reserved + settings.reserve > settings.limit
                  ? " · Next priced request paused"
                  : (cost + reserved) * 5 >= settings.limit * 4
                    ? " · Near limit"
                    : ""}
              </>
            )}
          </p>
          {entries.length >= 5000 && (
            <p role="alert">
              History full. Budgeted paid calls pause and new usage cannot be
              logged. Export and clear the history or wait for expiry.
            </p>
          )}
          <label>
            Search provider, model or chat{" "}
            <input
              className="border"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          <label>
            {" "}
            Purpose{" "}
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="">All</option>
              {["chat", "agent", "subagent", "code", "history"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <ul className="max-h-48 overflow-auto">
            {rows
              .slice(-100)
              .reverse()
              .map((e) => (
                <li key={e.id} className="break-words border-b py-1">
                  {new Date(e.at).toLocaleString()} · Chat {e.chatId} ·{" "}
                  {e.purpose} · {e.provider} / {e.model} ({e.connection}) · In{" "}
                  {e.input ?? "?"} · Out {e.output ?? "?"} · Cache read/write{" "}
                  {e.read ?? "?"}/{e.write ?? "?"} ·{" "}
                  {e.cost === undefined
                    ? e.status === "pending"
                      ? "Pending or interrupted"
                      : "Unknown cost"
                    : settings.currency + " " + money(e.cost)}
                </li>
              ))}
          </ul>
          <p>
            Showing {Math.min(rows.length, 100)} of {rows.length} matches.
            Filters do not affect the budget.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => download(book)}
          >
            Export retained usage
          </Button>
        </>
      )}
      <fieldset disabled={busy} className="space-y-2">
        <legend>Optional local estimates</legend>
        <label>
          Currency{" "}
          <select
            disabled={!!book}
            value={currency}
            onChange={(e) =>
              setCurrency(e.target.value as SpendSettings["currency"])
            }
          >
            <option>USD</option>
            <option>BRL</option>
          </select>
        </label>
        <label>
          {" "}
          Rolling period{" "}
          <select
            value={days}
            onChange={(e) =>
              setDays(Number(e.target.value) as SpendSettings["days"])
            }
          >
            {[1, 7, 30].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <p>
          Enter your own API-key rates per million tokens. Use exact provider
          and model names. Changes apply to future requests. All input uses the
          standard rate, including cached tokens. No conversion or account
          reconciliation.
        </p>
        {rates.map((rate, i) => (
          <div className="grid grid-cols-2 gap-2" key={i}>
            {(["provider", "model", "input", "output"] as const).map((k) => (
              <label key={k}>
                {k}{" "}
                <input
                  maxLength={256}
                  className="w-full border"
                  value={rate[k]}
                  onChange={(e) =>
                    setRates(
                      rates.map((r, j) =>
                        j === i ? { ...r, [k]: e.target.value } : r,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <Button
              type="button"
              variant="outline"
              onClick={() => setRates(rates.filter((_, j) => i !== j))}
            >
              Remove rate
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={rates.length >= 100}
          onClick={() =>
            setRates([
              ...rates,
              { provider: "", model: "", input: "", output: "" },
            ])
          }
        >
          Add model rate
        </Button>
        {lastModels.map((key) => {
          const [provider, model] = JSON.parse(key) as [string, string];
          return rates.some(
            (r) => r.provider === provider && r.model === model,
          ) ? null : (
            <Button
              key={key}
              type="button"
              variant="outline"
              disabled={rates.length >= 100}
              onClick={() =>
                setRates([...rates, { provider, model, input: "", output: "" }])
              }
            >
              Price {provider} / {model}
            </Button>
          );
        })}
        <label className="block">
          Budget (0 disables){" "}
          <input
            className="border"
            inputMode="decimal"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <label className="block">
          Primary turn limit (0 disables)
          <input
            className="border"
            inputMode="decimal"
            value={turnLimit}
            onChange={(e) => setTurnLimit(e.target.value)}
          />
        </label>
        <label className="block">
          Reserve per priced request{" "}
          <input
            className="border"
            inputMode="decimal"
            value={reserve}
            onChange={(e) => setReserve(e.target.value)}
          />
        </label>
        <p>
          An optional turn limit applies to primary chat and agent attempts
          sharing a turn ID. Other calls share the project budget. Only
          explicitly priced API-key models pause when the next reservation
          exceeds the budget. One request may cost more than its reservation.
          Missing usage keeps its reservation until expiry. Free, local,
          unknown, Pro and subscription routes stay separate.
        </p>
        {invalid && (
          <p role="alert">
            Check names and prices. Use up to six decimal places. A budget needs
            a positive rate and a positive reservation within the limit.
          </p>
        )}
        <Button type="button" onClick={save}>
          {book ? "Save budget settings" : "Enable local tracking"}
        </Button>
        {book && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (
                window.confirm(
                  "Erase local history and disable budget checks for this project? Active calls will continue.",
                )
              )
                submit({ action: "erase", version: book.version });
            }}
          >
            Erase and disable
          </Button>
        )}
      </fieldset>
    </div>
  );
}
export function ProjectSpend({ appId }: { appId: number }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const query = useQuery({
    queryKey: ["project-spend", appId],
    enabled: open,
    queryFn: () =>
      ipc.chat.projectSpend({ appId, request: { action: "read" } }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  async function submit(request: SpendAction) {
    setBusy(true);
    setError(false);
    try {
      await ipc.chat.projectSpend({ appId, request });
      await query.refetch();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="mb-3 rounded border p-2 text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer">Project AI spending</summary>
      <p>
        Off until enabled. Records supported chat, agent and exploration
        requests on this device. No prompts or keys. Up to 5,000 records,
        trimmed to 30 days on access. Estimates exclude unpriced routes and
        other tools. Check your provider for actual charges.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={busy || query.isFetching}
        onClick={() => void query.refetch()}
      >
        Refresh usage
      </Button>
      {(query.isError || error) && (
        <p role="alert">
          Could not verify settings. Refresh and check for duplicate rates or
          changes in another window.
        </p>
      )}
      {open && query.data !== undefined && (
        <Editor
          key={query.data?.version ?? 0}
          book={query.data}
          busy={busy}
          submit={submit}
        />
      )}
    </details>
  );
}
