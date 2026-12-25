import { expect, vi, it, afterEach } from "vitest";
import { screen, render, fireEvent, cleanup } from "@testing-library/react";
import { ProfileDraft } from "./ProfileDraft";
const createPrompt = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/usePrompts", () => ({ usePrompts: () => ({ createPrompt }) }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
function mount() {
  render(
    <ProfileDraft source={{ title: "Team", content: "Review changes" }} />,
  );
  fireEvent.click(screen.getByText("Create or transfer a profile"));
}
function load(data: unknown) {
  fireEvent.change(screen.getByLabelText("Load draft from JSON"), {
    target: { files: [new File([JSON.stringify(data)], "test.json")] },
  });
}
it("loads a template and copies a prompt without overwriting or assigning it", async () => {
  mount();
  fireEvent.click(screen.getByText("Use accessibility template"));
  screen.getByDisplayValue("Accessible UI");
  fireEvent.click(screen.getByText("Copy selected prompt"));
  expect(createPrompt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save new prompt"));
  await screen.findByText(/Saved as a new/);
  expect(createPrompt).toHaveBeenCalledWith({
    title: "Team copy",
    content: "Review changes",
  });
});
it("previews an imported draft without writing", async () => {
  mount();
  load({ version: 1, title: "Team", content: "Check labels" });
  await screen.findByDisplayValue("Check labels");
  expect(createPrompt).not.toHaveBeenCalled();
});
it.each([
  { permissions: {} },
  { content: "x".repeat(4001) },
  { content: "a".repeat(33000) },
  { version: 3 },
])("rejects invalid transfers", async (extra) => {
  mount();
  load({ version: 1, title: "Team", content: "Check labels", ...extra });
  await screen.findByText(/Invalid profile/);
  expect(createPrompt).not.toHaveBeenCalled();
});
