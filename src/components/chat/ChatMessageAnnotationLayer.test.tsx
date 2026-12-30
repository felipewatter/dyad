import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "jotai";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatMessageAnnotationLayer } from "./ChatMessageAnnotationLayer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function selectReply(rect: DOMRect, bounds = rect) {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("innerHeight", 600);
  const containerRef = createRef<HTMLDivElement>();
  render(
    <Provider>
      <div ref={containerRef}>Copy this reply</div>
      <ChatMessageAnnotationLayer
        containerRef={containerRef}
        chatId={1}
        messageId={2}
      />
    </Provider>,
  );
  const reply = screen.getByText("Copy this reply");
  const range = document.createRange();
  range.selectNodeContents(reply);
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue({
    length: 1,
    0: rect,
    item: () => rect,
    [Symbol.iterator]: () => [rect].values(),
  });
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(bounds);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent.mouseUp(reply);
  return screen.findByRole("button", { name: "annotations.addToChat" });
}

it("keeps the selection clear at the right edge and repositions after a resize", async () => {
  const rect = new DOMRect(240, 120, 550, 20);
  const button = await selectReply(rect);
  expect(parseFloat(button.style.top)).toBeGreaterThan(rect.bottom);
  expect(window.getSelection()?.toString()).toBe("Copy this reply");
  vi.stubGlobal("innerWidth", 1200);
  fireEvent.resize(window);
  expect(parseFloat(button.style.left)).toBeGreaterThanOrEqual(rect.right + 15);
  expect(parseFloat(button.style.top)).toBe(rect.top);
});

it("moves above a bottom-right selection and still opens the editor inside the window", async () => {
  const rect = new DOMRect(100, 570, 690, 18);
  const bounds = new DOMRect(100, 440, 690, 148);
  const button = await selectReply(rect, bounds);
  expect(parseFloat(button.style.top) + 32).toBeLessThan(bounds.top);
  fireEvent.click(button);
  const dialog = screen.getByRole("dialog");
  expect(parseFloat(dialog.style.left) + 288).toBeLessThanOrEqual(
    window.innerWidth,
  );
  expect(parseFloat(dialog.style.top) + 180).toBeLessThanOrEqual(
    window.innerHeight,
  );
});
