import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { z } from "zod";
import { Button } from "../ui/button";

const count = z.number().int().min(0).max(3000);
const dimension = z.number().int().min(0).max(10000000);
const Result = z.object({
  type: z.literal("dyad-quality-result"),
  requestId: z.string().max(64),
  width: dimension,
  height: dimension,
  scanned: count,
  partial: z.boolean(),
  counts: z.object({
    alt: count,
    label: count,
    button: count,
    heading: count,
    main: count,
    contrastMeasured: count,
    contrastLow: count,
    contrastUnknown: count,
    duplicateId: count,
    brokenLabel: count,
    positiveTab: count,
    smallTargets: count,
    clippedTargets: count,
    unknownTargets: count,
    clickOnly: count,
    link: count,
    overflow: dimension,
  }),
});
type Report = z.infer<typeof Result>;

export function exportQuality(value: unknown) {
  const report = Result.parse(value);
  return JSON.stringify(
    {
      version: 1,
      width: report.width,
      height: report.height,
      scanned: report.scanned,
      partial: report.partial,
      counts: report.counts,
    },
    null,
    2,
  );
}
function download(report: Report) {
  const url = URL.createObjectURL(
    new Blob([exportQuality(report)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "preview-quality.json";
  try {
    a.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function useQualityReview(
  iframe: RefObject<HTMLIFrameElement | null>,
  appUrl: string | null | undefined,
  scope: string,
) {
  const [report, setReport] = useState<
    Report | "pending" | "unavailable" | null
  >(null);
  const request = useRef<{
    id: string;
    timer: ReturnType<typeof setTimeout>;
    origin: string;
  } | null>(null);
  const clear = useCallback(() => {
    clearTimeout(request.current?.timer);
    request.current = null;
  }, []);
  const close = useCallback(() => {
    clear();
    setReport(null);
  }, [clear]);
  useLayoutEffect(() => {
    close();
    return clear;
  }, [scope, appUrl, clear, close]);
  function inspect() {
    close();
    const origin = URL.parse(appUrl ?? "")?.origin;
    const target = iframe.current?.contentWindow;
    if (!target || !origin || origin === "null") {
      setReport("unavailable");
      return;
    }
    const id = crypto.randomUUID();
    setReport("pending");
    request.current = {
      id,
      origin,
      timer: setTimeout(() => {
        clear();
        setReport("unavailable");
      }, 4000),
    };
    target.postMessage({ type: "dyad-inspect-quality", requestId: id }, origin);
  }
  function receive(event: MessageEvent) {
    if (
      !request.current ||
      event.source !== iframe.current?.contentWindow ||
      event.origin !== request.current.origin
    )
      return;
    const result = Result.safeParse(event.data);
    if (!result.success || result.data.requestId !== request.current.id) return;
    clear();
    setReport(result.data);
  }
  return {
    inspect,
    receive,
    close,
    pending: report === "pending",
    panel: report && (
      <aside
        aria-label="Preview quality"
        className="absolute right-2 top-2 z-20 w-80 max-w-full max-h-[85%] overflow-y-auto scrollbar-on-hover rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-lg"
      >
        <div className="flex items-center justify-between">
          <strong>Preview quality</strong>
          <Button variant="ghost" size="sm" onClick={close}>
            {report === "pending" ? "Cancel" : "Close"}
          </Button>
        </div>
        <div role="status">
          {report === "pending" ? (
            "Checking this page…"
          ) : report === "unavailable" ? (
            "This preview could not be checked."
          ) : (
            <>
              <p>
                {report.width} × {report.height} · {report.scanned} elements{" "}
                {report.partial ? "(partial scan)" : ""}
              </p>
              <ul className="my-2 list-disc pl-5">
                <li>Images missing alt text · {report.counts.alt}</li>
                <li>Fields without a label · {report.counts.label}</li>
                <li>Possibly unnamed buttons · {report.counts.button}</li>
                <li>Possibly unnamed links · {report.counts.link}</li>
                <li>
                  Custom buttons outside the tab order ·{" "}
                  {report.counts.clickOnly}
                </li>
                <li>
                  Solid text color pairs below 4.5 to 1 ·{" "}
                  {report.counts.contrastLow} of{" "}
                  {report.counts.contrastMeasured} measured
                </li>
                <li>
                  Unmeasured text elements · {report.counts.contrastUnknown}
                </li>
                <li>
                  Controls below 24 CSS pixels in either dimension ·{" "}
                  {report.counts.smallTargets}
                </li>
                <li>
                  Controls beyond the horizontal viewport ·{" "}
                  {report.counts.clippedTargets}
                </li>
                <li>
                  Controls without measurable geometry ·{" "}
                  {report.counts.unknownTargets}
                </li>
                <li>
                  Check spacing, scrolling and inline link exceptions manually
                  at each viewport.
                </li>
                <li>Positive tab order values · {report.counts.positiveTab}</li>
                <li>Repeated visible IDs · {report.counts.duplicateId}</li>
                <li>Broken label references · {report.counts.brokenLabel}</li>
                <li>Main landmarks found · {report.counts.main}</li>
                <li>Skipped heading levels · {report.counts.heading}</li>
                <li>Horizontal overflow · {report.counts.overflow} px</li>
              </ul>
              <p>
                Contrast hints use a single threshold regardless of font size.
                Check layered backgrounds and actual rendering manually. Aim for
                one main landmark. Tab through the page in order and try Enter
                and Space on custom buttons. Check labels, contrast and keyboard
                navigation manually. Rerun after edits or resizing.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => download(report)}
              >
                Export counts JSON
              </Button>
            </>
          )}
        </div>
        {report !== "pending" && (
          <Button size="sm" variant="outline" onClick={inspect}>
            Check again
          </Button>
        )}
      </aside>
    ),
  };
}
