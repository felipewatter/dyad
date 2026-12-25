import { expect, it, vi } from "vitest";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import { AdvisoryProfilesSettings } from "./AdvisoryProfilesSettings";
const data = vi.hoisted(() => ({
  assigned: false,
  name: "Sample",
  instructions: "Use legible fonts",
}));
const { save } = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/hooks/useLoadApps", () => ({
  useLoadApps: () => ({
    apps: [{ id: 3, name: data.name, collectionId: null }],
  }),
}));
vi.mock("@/hooks/useSettings", () => ({
  useSettings: () => ({
    settings: data.assigned
      ? {
          advisoryProfiles: {
            revision: 1,
            assignments: { global: { promptId: 1, digest: "a".repeat(64) } },
          },
        }
      : {},
    updateSettings: save,
  }),
}));
vi.mock("@/hooks/useAppCollections", () => ({
  useAppCollections: () => ({ collections: [] }),
}));
vi.mock("@/hooks/usePrompts", () => ({
  usePrompts: () => ({
    prompts: [{ id: 1, title: "Design", content: data.instructions }],
  }),
}));
it("previews before explicitly assigning a revision to just one app", async () => {
  const view = render(<AdvisoryProfilesSettings />);
  try {
    const [scope, prompt] = screen.getAllByRole("combobox");
    fireEvent.change(scope, { target: { value: "app-3" } });
    fireEvent.change(prompt, { target: { value: "1" } });
    screen.getByText("Use legible fonts");
    screen.getByText("Apps in scope · 1");
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Apply to App · Sample"));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        advisoryProfiles: {
          revision: 1,
          assignments: {
            "app-3": {
              promptId: 1,
              digest: expect.stringMatching(/^[a-f0-9]{64}$/),
            },
          },
        },
      }),
    );
  } finally {
    view.unmount();
  }
});
it("requires broad confirmation again after scope or content changes", async () => {
  save.mockClear();
  const view = render(<AdvisoryProfilesSettings />);
  try {
    fireEvent.change(screen.getAllByRole("combobox")[1], {
      target: { value: "1" },
    });
    const action = screen.getByText("Apply to All apps") as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(action.disabled).toBe(false);
    data.name = "Renamed";
    view.rerender(<AdvisoryProfilesSettings />);
    expect(action.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    data.instructions = "Updated instructions";
    view.rerender(<AdvisoryProfilesSettings />);
    expect(action.disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(action);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  } finally {
    view.unmount();
    data.name = "Sample";
    data.instructions = "Use legible fonts";
  }
});

it("requires explicit acknowledgement before overriding an inherited choice", async () => {
  data.assigned = true;
  save.mockClear();
  const view = render(<AdvisoryProfilesSettings />);
  try {
    const [scope, choice] = screen.getAllByRole("combobox");
    fireEvent.change(scope, { target: { value: "app-3" } });
    fireEvent.change(choice, { target: { value: "off" } });
    const action = screen.getByText(
      "Apply to App · Sample",
    ) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/override it for this app/));
    expect(action.disabled).toBe(false);
    fireEvent.change(choice, { target: { value: "1" } });
    expect(action.disabled).toBe(true);
  } finally {
    data.assigned = false;
    view.unmount();
  }
});
