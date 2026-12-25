import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { it, afterEach, expect } from "vitest";
import { Comparison, ScreenshotReview, pixelDiff } from "./ScreenshotReview";
const shots = new Map([
  ["new", "new.png"],
  ["old", "old.png"],
  ["third", "third.png"],
]);
afterEach(cleanup);
function load(alt: string, width: number) {
  const img = screen.getByAltText(alt);
  Object.defineProperties(img, {
    naturalWidth: { value: width },
    naturalHeight: { value: 600 },
  });
  fireEvent.load(img);
}
it("needs two screenshots", () => {
  const { container } = render(
    <ScreenshotReview shots={new Map([["a", "a.png"]])} />,
  );
  expect(container.innerHTML).toBe("");
});
it("requires explicit approval and resets it after either commit changes", () => {
  render(<Comparison shots={shots} />);
  load("Reference screenshot", 800);
  load("Candidate screenshot", 800);
  expect(screen.queryByRole("slider")).toBeNull();
  fireEvent.click(screen.getByText("Use reference for this comparison"));
  fireEvent.change(screen.getByRole("slider"), { target: { value: "32" } });
  screen.getByText(/32%/);
  fireEvent.change(screen.getByLabelText("Candidate commit"), {
    target: { value: "third" },
  });
  expect(screen.queryByRole("slider")).toBeNull();
});
it("declines to overlay mismatched dimensions and missing images", () => {
  render(<Comparison shots={shots} />);
  load("Reference screenshot", 400);
  load("Candidate screenshot", 800);
  screen.getByText(/dimensions differ/);
  const button = screen.getByRole("button") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.error(screen.getByAltText("Candidate screenshot"));
  screen.getByText("unavailable");
  expect(button.disabled).toBe(true);
});

it("marks exact color and alpha changes only and preserves the inputs", () => {
  const a = new Uint8ClampedArray(12);
  const b = a.slice();
  b[4] = 1;
  b[11] = 1;
  const result = pixelDiff(a, b);
  expect(result.changed).toBe(2);
  expect([...result.mask]).toEqual([
    0, 0, 0, 0, 255, 85, 32, 255, 255, 85, 32, 255,
  ]);
  expect(pixelDiff(a, a).changed).toBe(0);
  expect(a.some(Boolean)).toBe(false);
});
it("rejects incomparable buffers", () => {
  const a = new Uint8ClampedArray(4);
  expect(() => pixelDiff(a, a.slice(1))).toThrow();
  expect(() => pixelDiff(a.slice(1), a.slice(1))).toThrow();
});
it("clears the diff when changing the reference", () => {
  render(<Comparison shots={shots} />);
  load("Reference screenshot", 800);
  load("Candidate screenshot", 800);
  expect(screen.queryByText("Highlight changed pixels")).toBeNull();
  fireEvent.click(screen.getByText("Use reference for this comparison"));
  screen.getByText("Highlight changed pixels");
  fireEvent.change(screen.getByLabelText("Reference commit"), {
    target: { value: "third" },
  });
  expect(screen.queryByLabelText("Changed pixels")).toBeNull();
});
it("remembers the reviewed commit only for its project, never auto-approves", () => {
  const mount = (appId: number) =>
    render(<Comparison shots={shots} appId={appId} />);
  try {
    let v = mount(1);
    fireEvent.change(screen.getByLabelText("Reference commit"), {
      target: { value: "third" },
    });
    load("Reference screenshot", 800);
    load("Candidate screenshot", 800);
    fireEvent.click(screen.getByText("Use reference for this comparison"));
    fireEvent.click(screen.getByText("Remember reviewed reference"));
    v.unmount();
    v = mount(2);
    screen.getByText(/No saved reference/);
    v.unmount();
    v = mount(1);
    expect(
      (screen.getByLabelText("Reference commit") as HTMLSelectElement).value,
    ).toBe("third");
    expect(screen.queryByRole("slider")).toBeNull();
    screen.getByText("Reference history · 1");
    fireEvent.click(screen.getByText("Forget saved reference"));
    screen.getByText(/No saved reference/);
    screen.getByText("Reference history · 2");
    fireEvent.click(screen.getAllByText("Inspect previous reference")[0]);
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(screen.getByText("Clear reference history"));
    expect(screen.queryByText(/Reference history/)).toBeNull();
    v.unmount();
  } finally {
    localStorage.clear();
  }
});
it("flags a missing reference and refuses to overwrite another window's selection", () => {
  const key = "dyad:reviewed-baseline:v1:1";
  try {
    localStorage.setItem(key, "missing");
    render(<Comparison shots={shots} appId={1} />);
    screen.getByText(/Saved reference unavailable/);
    localStorage.setItem(key, "third");
    fireEvent.click(screen.getByText("Forget saved reference"));
    screen.getByRole("alert");
    expect(localStorage.getItem(key)).toBe("third");
  } finally {
    localStorage.clear();
  }
});
it("marks excluded pixels in blue without hiding nearby differences", () => {
  const a = new Uint8ClampedArray(24),
    b = a.slice();
  b[4] = 100;
  b[20] = 3;
  const zone = { left: 1, top: 0, width: 1, height: 2, reason: "Clock" };
  const diff = pixelDiff(a, b, 3, zone);
  expect(diff.changed).toBe(1);
  expect(diff.ignored).toBe(2);
  expect(Array.from(diff.mask.slice(4, 8))).toEqual([0, 140, 255, 210]);
  expect(pixelDiff(a, b).changed).toBe(2);
  for (const bad of [
    { reason: " " },
    { width: 3 },
    { left: -1 },
    { height: 3 },
    { top: 0.5 },
    { left: 0, width: 3 },
  ])
    expect(() => pixelDiff(a, b, 3, { ...zone, ...bad })).toThrow();
});
it("requires a reason and resets the region when changing images", () => {
  render(<Comparison shots={shots} />);
  load("Reference screenshot", 800);
  load("Candidate screenshot", 800);
  fireEvent.click(screen.getByText("Use reference for this comparison"));
  fireEvent.click(screen.getByLabelText(/Mask a dynamic/));
  const compare = screen.getByText(
    "Highlight changed pixels",
  ) as HTMLButtonElement;
  expect(compare.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Clock" },
  });
  expect(compare.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Candidate commit"), {
    target: { value: "third" },
  });
  expect(screen.queryByText("Reason")).toBeNull();
});
