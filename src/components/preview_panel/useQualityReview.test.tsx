import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useQualityReview, exportQuality } from "./useQualityReview";

function inspect(markup: string, getComputedStyle?: (el: Element) => unknown) {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = markup;
  Object.defineProperty(doc.documentElement, "scrollWidth", { value: 440 });
  Object.defineProperty(doc.documentElement, "clientWidth", { value: 390 });
  const parent = { postMessage: vi.fn() };
  let handle!: (event: unknown) => void;
  runInNewContext(readFileSync("worker/dyad-screenshot-client.js", "utf8"), {
    document: doc,
    window: {
      getComputedStyle,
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
    main: 0,
    contrastMeasured: 0,
    contrastLow: 0,
    contrastUnknown: 3,
    duplicateId: 0,
    brokenLabel: 0,
    positiveTab: 0,
    smallTargets: 0,
    clippedTargets: 0,
    unknownTargets: 4,
    clickOnly: 0,
    link: 0,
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
it("flags keyboard and landmark hints, omitting hidden and disabled controls", () => {
  const report = inspect(
    '<main></main><div role="main"></div><div tabindex="3"></div><div role="button">Open</div><div role="button" tabindex="0">Help</div><a href="/private"></a><a href="/x" aria-label="Help"></a><div hidden><main></main><a href=""></a></div><div role="button" aria-disabled="true"></div>',
  );
  expect(report.counts).toMatchObject({
    main: 2,
    link: 1,
    positiveTab: 1,
    clickOnly: 1,
  });
});
it("exports validated counters and dimensions only", () => {
  const report = inspect("<main>Private content</main>");
  report.requestId = "Private identifier";
  report.counts.text = "Private text";
  const body = exportQuality({ ...report, url: "Private location" });
  expect(body).not.toContain("Private");
  expect(JSON.parse(body)).toMatchObject({
    version: 1,
    counts: { main: 1 },
    width: 390,
    partial: false,
  });
  expect(() =>
    exportQuality({ ...report, counts: { ...report.counts, link: -2 } }),
  ).toThrow();
});
it("flags missing label targets and repeated IDs without disclosing their values", () => {
  const result = inspect(
    '<span id="secret">Caption</span><input aria-labelledby="secret"><input aria-labelledby="missing"><div id="secret"></div><label for="lost">Caption</label><button><img alt=""></button>',
  );
  expect(result.counts).toMatchObject({
    duplicateId: 1,
    brokenLabel: 2,
    label: 1,
    button: 1,
  });
  expect(JSON.stringify(result)).not.toMatch(/secret|Caption|missing|lost/);
});
it("bounds long reference lists and marks partial results", () => {
  expect(
    inspect('<input aria-labelledby="' + "id ".repeat(60) + '">').partial,
  ).toBe(true);
});
it("separates low solid contrast from transparent, hidden and complex backgrounds", () => {
  const report = inspect(
    "<p>private</p><b>dark</b><i>translucent</i><em>layer</em><span>hidden</span>",
    (el) => ({
      color: el.tagName === "P" ? "rgb(170, 170, 170)" : "rgb(0,0,0)",
      backgroundColor:
        el.tagName === "I" ? "rgba(0,0,0,0)" : "rgb(255,255,255)",
      backgroundImage: el.tagName === "EM" ? "gradient" : "none",
      opacity: "1",
      textShadow: "none",
      filter: "none",
      mixBlendMode: "normal",
      display: el.tagName === "SPAN" ? "none" : "block",
    }),
  );
  expect(report.counts).toMatchObject({
    contrastLow: 1,
    contrastMeasured: 2,
    contrastUnknown: 2,
  });
  expect(exportQuality(report)).not.toMatch(/private|rgb|gradient/);
});
it("bounds style lookups for text-heavy views", () => {
  const get = vi.fn(() => ({}));
  const result = inspect("<p>text</p>".repeat(400), get);
  expect(get).toHaveBeenCalledTimes(300);
  expect(result.counts.contrastUnknown).toBe(400);
});

it("distinguishes small and offscreen controls and omits disabled and hidden targets", () => {
  const spy = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      const left = this.tagName === "A" ? 380 : 10;
      const size = this.tagName === "BUTTON" ? 23 : 24;
      return { left, right: left + size, width: size, height: size } as DOMRect;
    });
  try {
    const report = inspect(
      '<button>Private</button><a href="/private">Go</a><button disabled>Skip</button><button hidden>Skip</button><input>',
    );
    expect(report.counts).toMatchObject({
      smallTargets: 1,
      clippedTargets: 1,
      unknownTargets: 0,
    });
    expect(JSON.stringify(report)).not.toMatch(/private/i);
  } finally {
    spy.mockRestore();
  }
});
