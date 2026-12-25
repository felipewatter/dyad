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
    overflow: dimension,
  }),
});
type Report = z.infer<typeof Result>;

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
                <li>Skipped heading levels · {report.counts.heading}</li>
                <li>Horizontal overflow · {report.counts.overflow} px</li>
              </ul>
              <p>
                Snapshot only. Check labels, contrast and keyboard navigation
                manually. Rerun after edits or resizing.
              </p>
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
