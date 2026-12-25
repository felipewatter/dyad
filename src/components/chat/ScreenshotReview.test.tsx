import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { it, afterEach, expect } from "vitest";
import { Comparison, ScreenshotReview } from "./ScreenshotReview";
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
