import { useEffect, useRef, useState } from "react";
import { useLoadApps } from "@/hooks/useLoadApps";
import { useAppCollections } from "@/hooks/useAppCollections";
import { ipc } from "@/ipc/types";
import type { ReviewCounts } from "@/ipc/types/security";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "../ui/dialog";
import { Button } from "../ui/button";

export function ReviewHistory() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="rounded border px-2 py-1 text-sm">
        Saved reviews
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Saved reviews across apps</DialogTitle>
        <DialogDescription>
          Latest saved findings per app. Counts are historical and can include
          resolved findings. No new scans run. Missing records say nothing about
          safety.
        </DialogDescription>
        {open && <ReviewList />}
      </DialogContent>
    </Dialog>
  );
}

function ageGroup(value: ReviewCounts, now: number) {
  const age = now - Date.parse(value.timestamp);
  if (!Number.isFinite(age) || age < 0) return "unknown";
  return age >= 30 * 86400000 ? "older" : "recent";
}

export function reviewSummary(
  values: (ReviewCounts | null | undefined | "error")[],
  now = Date.now(),
) {
  const coverage = { available: 0, unavailable: 0, missing: 0, unread: 0 };
  const ages = { recent: 0, older: 0, unknown: 0 };
  const totals = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const value of values) {
    if (value === undefined) coverage.unread++;
    else if (value === "error") coverage.unavailable++;
    else if (value === null) coverage.missing++;
    else {
      coverage.available++;
      ages[ageGroup(value, now)]++;
      for (const k of Object.keys(totals) as (keyof typeof totals)[])
        totals[k] += value[k];
    }
  }
  return {
    version: 2,
    ages: { windowDays: 30, ...ages },
    scope: "selected apps, historical counts only",
    projects: values.length,
    coverage,
    totals: coverage.available ? totals : null,
  };
}
export function compareReviews(current: ReviewCounts, previous?: ReviewCounts) {
  if (
    !previous ||
    !(Date.parse(current.timestamp) > Date.parse(previous.timestamp))
  )
    return null;
  return {
    critical: current.critical - previous.critical,
    high: current.high - previous.high,
    medium: current.medium - previous.medium,
    low: current.low - previous.low,
  };
}
export function ReviewList() {
  const { apps, loading, error } = useLoadApps();
  const { collections } = useAppCollections();
  const [scope, setScope] = useState("");
  const [filter, setFilter] = useState("all");
  const [active, setActive] = useState<number>();
  const [results, setResults] = useState<
    Record<number, ReviewCounts | null | "error">
  >({});
  const [prior, setPrior] = useState<Record<number, ReviewCounts>>({});
  const generation = useRef(0);
  const visible = apps.filter(
    (a) => !scope || String(a.collectionId) === scope,
  );
  const failed = visible.filter((a) => results[a.id] === "error");
  const [asOf, setAsOf] = useState(Date.now);
  const summary = reviewSummary(
    visible.map((a) => results[a.id]),
    asOf,
  );
  const { totals } = summary;
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(summary, null, 2)], {
        type: "application/json",
      }),
    );
    link.download = "saved-review-counts.json";
    try {
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  }
  const filtered = visible.filter((a) => {
    const value = results[a.id];
    if (filter === "older" || filter === "unknown")
      return !!value && value !== "error" && ageGroup(value, asOf) === filter;
    if (filter === "changed") {
      const changes =
        value && value !== "error" ? compareReviews(value, prior[a.id]) : null;
      return changes && Object.values(changes).some((delta) => delta !== 0);
    }
    if (filter === "missing") return value === null;
    if (filter === "failed") return value === "error";
    if (filter === "notLoaded") return value === undefined;
    if (filter === "priority")
      return (
        value && value !== "error" && (value.critical > 0 || value.high > 0)
      );
    return true;
  });
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  function cancel() {
    generation.current++;
    setActive(undefined);
  }
  async function read(ids: number[]) {
    const id = ++generation.current;
    for (const appId of ids) {
      setActive(appId);
      let value: ReviewCounts | null | "error";
      try {
        value = await ipc.security.reviewCounts(appId);
      } catch {
        value = "error";
      }
      if (id !== generation.current) return;
      const last = results[appId];
      if (last && last !== "error")
        setPrior((old) => ({ ...old, [appId]: last }));
      setAsOf(Date.now());
      setResults((old) => ({ ...old, [appId]: value }));
    }
    setActive(undefined);
  }
  return (
    <>
      <select
        aria-label="Collection"
        value={scope}
        disabled={active !== undefined}
        onChange={(e) => setScope(e.target.value)}
      >
        <option value="">All apps</option>
        {collections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      {error && <p role="alert">Could not load apps</p>}
      {active === undefined ? (
        <Button
          disabled={loading || !visible.length}
          onClick={() => void read(visible.map((a) => a.id))}
        >
          Load saved counts
        </Button>
      ) : (
        <Button onClick={cancel}>Cancel remaining</Button>
      )}
      <div className="space-y-2 text-sm">
        <p>
          Selected scope · {summary.coverage.available}/{visible.length} apps
          with saved counts · {failed.length} unavailable
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={loading || !!error || active !== undefined || !totals}
          onClick={download}
        >
          Export selected scope totals (no names)
        </Button>
        {totals && (
          <p>
            Age at last read · {summary.ages.recent} under 30 days ·{" "}
            {summary.ages.older} at least 30 days · {summary.ages.unknown}{" "}
            unknown
          </p>
        )}
        {totals && (
          <p>
            Historical totals · {totals.critical} critical · {totals.high} high
            · {totals.medium} medium · {totals.low} low
          </p>
        )}
        <label>
          Show records{" "}
          <select
            aria-label="Show records"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All</option>
            <option value="priority">Saved critical or high</option>
            <option value="older">At least 30 days old</option>
            <option value="unknown">Unknown age</option>
            <option value="changed">Counts changed since previous load</option>
            <option value="missing">No saved findings</option>
            <option value="failed">Failed to load</option>
            <option value="notLoaded">Not loaded yet</option>
          </select>
        </label>
        {failed.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={active !== undefined}
            onClick={() => void read(failed.map((a) => a.id))}
          >
            Retry unavailable apps
          </Button>
        )}
        {!filtered.length && <p>No matching records in this view.</p>}
      </div>
      <ol className="max-h-[50vh] overflow-y-auto scrollbar-on-hover divide-y">
        {filtered.map((a) => {
          const result = results[a.id];
          const changes =
            result && result !== "error"
              ? compareReviews(result, prior[a.id])
              : null;
          return (
            <li key={a.id} className="py-2 text-sm">
              <div className="flex items-center justify-between">
                <strong>{a.name}</strong>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={active !== undefined}
                  aria-label={"Load " + a.name}
                  onClick={() => void read([a.id])}
                >
                  Load
                </Button>
              </div>
              {active === a.id ? (
                "Loading…"
              ) : result === undefined ? (
                "Not loaded"
              ) : result === "error" ? (
                "Unavailable"
              ) : !result ? (
                "No saved findings available"
              ) : (
                <>
                  {changes && (
                    <p>
                      Change since previous load ·{" "}
                      {Object.entries(changes)
                        .map(
                          ([key, value]) =>
                            key + " " + (value > 0 ? "+" : "") + value,
                        )
                        .join(" · ")}
                      . Totals alone cannot confirm individual fixes.
                    </p>
                  )}
                  <div>
                    {ageGroup(result, asOf) === "unknown"
                      ? "Date unavailable"
                      : new Date(result.timestamp).toLocaleString()}
                  </div>
                  <p>
                    Critical {result.critical} · High {result.high} · Medium{" "}
                    {result.medium} · Low {result.low}
                  </p>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}
