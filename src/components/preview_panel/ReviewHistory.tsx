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

export function ReviewList() {
  const { apps, loading, error } = useLoadApps();
  const { collections } = useAppCollections();
  const [scope, setScope] = useState("");
  const [filter, setFilter] = useState("all");
  const [active, setActive] = useState<number>();
  const [results, setResults] = useState<
    Record<number, ReviewCounts | null | "error">
  >({});
  const generation = useRef(0);
  const visible = apps.filter(
    (a) => !scope || String(a.collectionId) === scope,
  );
  const failed = visible.filter((a) => results[a.id] === "error");
  const records = visible.flatMap((a) => {
    const value = results[a.id];
    return value && value !== "error" ? [value] : [];
  });
  const totals = records.reduce(
    (sum, r) => ({
      critical: sum.critical + r.critical,
      high: sum.high + r.high,
      medium: sum.medium + r.medium,
      low: sum.low + r.low,
    }),
    { critical: 0, high: 0, medium: 0, low: 0 },
  );
  const filtered = visible.filter((a) => {
    const value = results[a.id];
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
          Selected scope · {records.length}/{visible.length} apps with saved
          counts · {failed.length} unavailable
        </p>
        {records.length > 0 && (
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
                  <div>{new Date(result.timestamp).toLocaleString()}</div>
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
