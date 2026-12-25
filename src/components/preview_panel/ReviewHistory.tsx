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
  const [active, setActive] = useState<number>();
  const [results, setResults] = useState<
    Record<number, ReviewCounts | null | "error">
  >({});
  const generation = useRef(0);
  const visible = apps.filter(
    (a) => !scope || String(a.collectionId) === scope,
  );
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
      <ol className="max-h-[50vh] overflow-y-auto scrollbar-on-hover divide-y">
        {visible.map((a) => {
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
