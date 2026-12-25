import { useState, type SyntheticEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Button } from "../ui/button";

type Shots = Map<string, string>;
export function ScreenshotReview({ shots }: { shots: Shots }) {
  const [open, setOpen] = useState(false);
  if (shots.size < 2) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="rounded border px-2 py-1 text-xs">
        Compare screenshots
      </DialogTrigger>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto scrollbar-on-hover">
        <DialogTitle>Review saved screenshots</DialogTitle>
        <DialogDescription>
          Manual comparison for this session. Verify the route, theme, test
          account and viewport yourself. Saved images do not record those
          conditions or establish a test pass.
        </DialogDescription>
        {open && <Comparison key={JSON.stringify([...shots])} shots={shots} />}
      </DialogContent>
    </Dialog>
  );
}

export function Comparison({ shots }: { shots: Shots }) {
  const commits = [...shots.keys()];
  const [base, setBase] = useState(commits[1]);
  const [candidate, setCandidate] = useState(commits[0]);
  const [approved, setApproved] = useState(false);
  const [split, setSplit] = useState(50);
  const [sizes, setSizes] = useState<Record<string, string>>({});
  function measure(hash: string, event: SyntheticEvent<HTMLImageElement>) {
    const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
    setSizes((prev) => ({
      ...prev,
      [hash]: w && h ? w + " × " + h : "unavailable",
    }));
  }
  const valid = (key: string) => !!sizes[key] && sizes[key] !== "unavailable";
  const comparable =
    valid(base) &&
    valid(candidate) &&
    sizes[base] === sizes[candidate] &&
    base !== candidate;
  const overlay = comparable && approved;
  function shot(hash: string, reference: boolean) {
    return (
      <div
        className={overlay && reference ? "absolute inset-0" : ""}
        style={
          overlay && reference
            ? { clipPath: "inset(0 " + (100 - split) + "% 0 0)" }
            : undefined
        }
      >
        <img
          key={hash}
          alt={reference ? "Reference screenshot" : "Candidate screenshot"}
          className="w-full"
          src={shots.get(hash)}
          onLoad={(event) => measure(hash, event)}
          onError={() => {
            setApproved(false);
            setSizes((prev) => ({ ...prev, [hash]: "unavailable" }));
          }}
        />
      </div>
    );
  }
  return (
    <>
      <div className="grid grid-cols-2 gap-2 text-sm">
        {([true, false] as const).map((reference) => {
          const hash = reference ? base : candidate;
          return (
            <div key={String(reference)}>
              <label>
                {reference ? "Reference commit" : "Candidate commit"}{" "}
                <select
                  value={hash}
                  onChange={(e) => {
                    setApproved(false);
                    setSplit(50);
                    if (reference) setBase(e.target.value);
                    else setCandidate(e.target.value);
                  }}
                >
                  {commits.map((c) => (
                    <option value={c} key={c}>
                      {c.slice(0, 12)}
                    </option>
                  ))}
                </select>
              </label>
              <p>{sizes[hash] ?? "Loading…"}</p>
            </div>
          );
        })}
      </div>
      {base === candidate ? (
        <p>Select different commits.</p>
      ) : valid(base) && valid(candidate) && !comparable ? (
        <p>Image dimensions differ. Overlay disabled.</p>
      ) : null}
      <Button
        disabled={!comparable}
        variant="outline"
        onClick={() => setApproved(!approved)}
      >
        {overlay
          ? "Return to side by side"
          : "Use reference for this comparison"}
      </Button>
      {overlay && (
        <label>
          Reference on left · {split}%
          <input
            type="range"
            className="w-full"
            min={0}
            max={100}
            value={split}
            aria-label="Comparison divider"
            onChange={(e) => setSplit(Number(e.target.value))}
          />
        </label>
      )}
      <div
        className={
          overlay ? "relative isolate" : "grid grid-cols-2 gap-2 items-start"
        }
      >
        <div
          className={overlay ? "relative z-10" : ""}
          style={overlay ? { position: "absolute", inset: 0 } : undefined}
        >
          {shot(base, true)}
        </div>
        {shot(candidate, false)}
      </div>
    </>
  );
}
