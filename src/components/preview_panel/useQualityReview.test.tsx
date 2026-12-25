import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useQualityReview } from "./useQualityReview";

function inspect(markup: string) {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = markup;
  Object.defineProperty(doc.documentElement, "scrollWidth", { value: 440 });
  Object.defineProperty(doc.documentElement, "clientWidth", { value: 390 });
  const parent = { postMessage: vi.fn() };
  let handle!: (event: unknown) => void;
  runInNewContext(readFileSync("worker/dyad-screenshot-client.js", "utf8"), {
    document: doc,
    window: {
      parent,
      innerWidth: 390,
      innerHeight: 844,
      addEventListener: (_: string, fn: typeof handle) => {
        handle = fn;
      },
    },
  });
  const data = { type: "dyad-inspect-quality", requestId: "test" };
  handle({ source: {}, data });
  expect(parent.postMessage).not.toHaveBeenCalled();
  handle({ source: parent, data });
  return parent.postMessage.mock.calls[0][0];
}
it("counts likely issues without returning text, form data or element identifiers", () => {
  const result = inspect(
    '<h1>Private</h1><h3>Sample</h3><img><img alt=""><input id="Private" value="Private"><input aria-label="Private"><button></button><button>Private</button><div hidden><img></div>',
  );
  expect(result.counts).toEqual({
    alt: 1,
    button: 1,
    label: 1,
    heading: 1,
    overflow: 50,
  });
  expect(JSON.stringify(result)).not.toContain("Private");
  expect(result.partial).toBe(false);
});
it("marks large documents as partial", () => {
  const result = inspect("<span></span>".repeat(3010));
  expect(result.scanned).toBe(3000);
  expect(result.partial).toBe(true);
});
it("accepts only a bounded response from the requested frame and invalidates it on navigation", () => {
  const target = { postMessage: vi.fn() };
  const frame = {
    current: { contentWindow: target } as unknown as HTMLIFrameElement,
  };
  const origin = "http://localhost:3200";
  const hook = renderHook(
    ({ route }) => useQualityReview(frame, origin, route),
    { initialProps: { route: "a" } },
  );
  try {
    act(() => hook.result.current.inspect());
    const requestId = target.postMessage.mock.calls[0][0].requestId;
    const data = { ...inspect("<p></p>"), requestId };
    const receive = (overrides: {
      origin?: string;
      source?: object;
      data?: unknown;
    }) => {
      const event = new MessageEvent("message", {
        origin: overrides.origin ?? origin,
        data: overrides.data ?? data,
      });
      Object.defineProperty(event, "source", {
        value: overrides.source ?? target,
      });
      act(() => hook.result.current.receive(event));
    };
    receive({ origin: "https://example.org" });
    receive({ source: {} });
    receive({ data: { ...data, requestId: "old" } });
    receive({ data: { ...data, scanned: 999999 } });
    expect(hook.result.current.pending).toBe(true);
    receive({});
    expect(hook.result.current.pending).toBe(false);
    expect(hook.result.current.panel).toBeTruthy();
    hook.rerender({ route: "b" });
    expect(hook.result.current.panel).toBeNull();
    act(() => hook.result.current.inspect());
    const next = target.postMessage.mock.calls[1][0].requestId;
    act(() => hook.result.current.close());
    receive({ data: { ...data, requestId: next } });
    expect(hook.result.current.panel).toBeNull();
  } finally {
    hook.unmount();
  }
});
