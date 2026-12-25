import { useRef, useState, type SyntheticEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Button } from "../ui/button";

type Shots = Map<string, string>;
export function ScreenshotReview({
  shots,
  appId,
}: {
  shots: Shots;
  appId?: number | null;
}) {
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
        {open && (
          <Comparison
            key={JSON.stringify([...shots])}
            shots={shots}
            appId={appId}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const MAX_PIXELS = 4096 * 2160;
type Zone = {
  left: number;
  top: number;
  width: number;
  height: number;
  reason: string;
};
export function pixelDiff(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  width?: number,
  zone?: Zone,
) {
  if (
    !a.length ||
    a.length !== b.length ||
    a.length % 4 ||
    a.length > 4 * MAX_PIXELS
  )
    throw Error("Invalid image sizes");
  let ignored = 0;
  if (zone) {
    if (
      !width ||
      ![width, zone.left, zone.top, zone.width, zone.height].every(
        Number.isSafeInteger,
      ) ||
      width < 1 ||
      a.length % (width * 4) !== 0 ||
      zone.left < 0 ||
      zone.top < 0 ||
      zone.width <= 0 ||
      zone.height <= 0 ||
      zone.left + zone.width > width ||
      zone.top + zone.height > a.length / (4 * width) ||
      zone.width * zone.height >= a.length / 4 ||
      !zone.reason.trim()
    )
      throw Error("Invalid comparison mask");
    ignored = zone.width * zone.height;
  }
  let changed = 0;
  const mask = new Uint8ClampedArray(a.length);
  for (let i = 0; i < a.length; i += 4) {
    if (zone && width) {
      const x = (i / 4) % width,
        y = Math.floor(i / (4 * width));
      if (
        x >= zone.left &&
        x < zone.left + zone.width &&
        y >= zone.top &&
        y < zone.top + zone.height
      ) {
        mask[i + 1] = 140;
        mask[i + 2] = 255;
        mask[i + 3] = 210;
        continue;
      }
    }
    if (
      a[i] === b[i] &&
      a[i + 1] === b[i + 1] &&
      a[i + 2] === b[i + 2] &&
      a[i + 3] === b[i + 3]
    )
      continue;
    changed++;
    mask[i] = 255;
    mask[i + 1] = 85;
    mask[i + 2] = 32;
    mask[i + 3] = 255;
  }
  return { changed, mask, ignored };
}

function Diff({
  images,
}: {
  images: { current: Array<HTMLImageElement | null> };
}) {
  const output = useRef<HTMLCanvasElement>(null);
  const [summary, setSummary] = useState("");
  const [zone, setZone] = useState<Zone>();
  function edit(value?: Zone) {
    setZone(value);
    setSummary("");
    if (output.current) output.current.hidden = true;
  }
  function compare() {
    const [a, b] = images.current;
    const target = output.current;
    if (!target || !a || !b) return;
    target.hidden = true;
    const w = a.naturalWidth,
      h = a.naturalHeight;
    if (
      !a.complete ||
      !b.complete ||
      !w ||
      !h ||
      w !== b.naturalWidth ||
      h !== b.naturalHeight ||
      w * h > MAX_PIXELS ||
      Math.max(w, h) > 8192
    ) {
      setSummary(
        "Need two loaded images of equal size up to 8.85 MP and 8192 pixels per side.",
      );
      return;
    }
    try {
      const source = document.createElement("canvas");
      source.width = w;
      source.height = h;
      const ctx = source.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw Error("No canvas");
      const read = (img: HTMLImageElement) => {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const { changed, mask, ignored } = pixelDiff(read(a), read(b), w, zone);
      const compared = w * h - ignored;
      target.width = w;
      target.height = h;
      const view = target.getContext("2d");
      if (!view) throw Error("No canvas");
      view.putImageData(new ImageData(mask, w, h), 0, 0);
      target.hidden = changed === 0 && !ignored;
      setSummary(
        changed +
          " of " +
          compared +
          " pixels differ (" +
          ((100 * changed) / compared).toFixed(3) +
          "%). Orange marks exact differences. " +
          (zone
            ? "Blue excludes " + ignored + " pixels · " + zone.reason
            : "Review capture conditions before drawing conclusions."),
      );
    } catch {
      setSummary(
        zone
          ? "Check the mask bounds, reason and image access. Keep some pixels visible."
          : "Pixel comparison unavailable. Use the manual comparison.",
      );
    }
  }
  return (
    <div>
      <label>
        <input
          type="checkbox"
          checked={!!zone}
          onChange={(e) =>
            edit(
              e.target.checked
                ? { left: 0, top: 0, width: 1, height: 1, reason: "" }
                : undefined,
            )
          }
        />{" "}
        Mask a dynamic region for this comparison
      </label>
      {zone && (
        <div className="flex flex-wrap gap-2 text-sm">
          {(["left", "top", "width", "height"] as const).map((key) => (
            <label key={key}>
              {key} (px){" "}
              <input
                type="number"
                className="w-20 border"
                min={key === "width" || key === "height" ? 1 : 0}
                value={Number.isFinite(zone[key]) ? zone[key] : ""}
                onChange={(e) =>
                  edit({ ...zone, [key]: e.target.valueAsNumber })
                }
              />
            </label>
          ))}
          <label>
            Reason{" "}
            <input
              maxLength={100}
              className="border"
              value={zone.reason}
              onChange={(e) => edit({ ...zone, reason: e.target.value })}
            />
          </label>
        </div>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={!!zone && !zone.reason.trim()}
        onClick={compare}
      >
        Highlight changed pixels
      </Button>
      <p role="status" className="text-sm">
        {summary}
      </p>
      <canvas
        ref={output}
        hidden
        className="w-full bg-neutral-900"
        aria-label="Changed pixels"
      />
    </div>
  );
}

type BaselineEvent = { at: number; hash: string; kind: "saved" | "removed" };
function readHistory(key: string): BaselineEvent[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 8192) return [];
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) &&
      rows.length <= 20 &&
      rows.every(
        (row) =>
          row &&
          Number.isSafeInteger(row.at) &&
          row.at > 0 &&
          row.at <= Date.now() &&
          ["saved", "removed"].includes(row.kind) &&
          typeof row.hash === "string" &&
          /^[a-z0-9_-]{1,64}$/i.test(row.hash),
      )
      ? rows
      : [];
  } catch {
    return [];
  }
}
export function Comparison({
  shots,
  appId,
}: {
  shots: Shots;
  appId?: number | null;
}) {
  const images = useRef<Array<HTMLImageElement | null>>([]);
  const commits = [...shots.keys()];
  const key = "dyad:reviewed-baseline:v1:" + appId;
  const [saved, setSaved] = useState(() => {
    try {
      return appId ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  });
  const ledger = key + ":history";
  const [history, setHistory] = useState(() =>
    appId ? readHistory(ledger) : [],
  );
  function record(kind: BaselineEvent["kind"], hash: string) {
    try {
      const next = [
        { kind, hash, at: Date.now() },
        ...readHistory(ledger),
      ].slice(0, 20);
      localStorage.setItem(ledger, JSON.stringify(next));
      setHistory(next);
      setNotice("");
    } catch {
      setNotice("Reference changed, but history could not be saved.");
    }
  }
  const [notice, setNotice] = useState("");
  const [base, setBase] = useState(
    saved && shots.has(saved) ? saved : commits[1],
  );
  const [candidate, setCandidate] = useState(
    base === commits[0] ? commits[1] : commits[0],
  );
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
          ref={(node) => {
            images.current[reference ? 0 : 1] = node;
          }}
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
      {appId && (
        <div className="space-y-1 text-sm">
          <p>
            {saved
              ? shots.has(saved)
                ? "Saved reference commit · " + saved.slice(0, 12)
                : "Saved reference unavailable. Review a replacement."
              : "No saved reference."}{" "}
            Up to 20 reference changes are kept locally without image copies.
            Recheck the image and capture conditions each time.
          </p>
          {history.length > 0 && (
            <details>
              <summary>Reference history · {history.length}</summary>
              <ol>
                {history.map((row, index) => (
                  <li key={index}>
                    {new Date(row.at).toLocaleString()} · {row.kind} ·{" "}
                    {row.hash.slice(0, 12)}
                    {shots.has(row.hash) && row.hash !== candidate && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setBase(row.hash);
                          setApproved(false);
                        }}
                      >
                        Inspect previous reference
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
              <Button
                variant="outline"
                onClick={() => {
                  try {
                    localStorage.removeItem(ledger);
                    setHistory([]);
                  } catch {
                    setNotice("Cannot remove history.");
                  }
                }}
              >
                Clear reference history
              </Button>
            </details>
          )}
          {overlay && saved !== base && (
            <Button
              variant="outline"
              onClick={() => {
                try {
                  if (localStorage.getItem(key) !== saved) throw Error();
                  localStorage.setItem(key, base);
                  setSaved(base);
                  record("saved", base);
                } catch {
                  setNotice(
                    "Could not update the reference. Close and reopen the comparison.",
                  );
                }
              }}
            >
              {saved
                ? "Replace saved reference"
                : "Remember reviewed reference"}
            </Button>
          )}
          {saved && (
            <Button
              variant="outline"
              onClick={() => {
                try {
                  if (localStorage.getItem(key) !== saved) throw Error();
                  localStorage.removeItem(key);
                  setSaved(null);
                  setApproved(false);
                  record("removed", saved);
                } catch {
                  setNotice(
                    "Could not update the reference. Close and reopen the comparison.",
                  );
                }
              }}
            >
              Forget saved reference
            </Button>
          )}
          {notice && <p role="alert">{notice}</p>}
        </div>
      )}
      {overlay && <Diff images={images} />}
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
