import { useState } from "react";
import { z } from "zod";
import { usePrompts } from "@/hooks/usePrompts";
import { Button } from "../ui/button";

const Draft = z.strictObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(100),
  content: z.string().trim().min(1).max(4000),
});
const template = {
  title: "Accessible UI",
  content:
    "Use descriptive labels, visible keyboard focus and clear form feedback. Check small screens and keyboard navigation before handoff.",
};
export function ProfileDraft({
  source,
}: {
  source?: { title: string; content: string };
}) {
  const { createPrompt } = usePrompts();
  const [value, setValue] = useState({ title: "", content: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const draft = Draft.safeParse({ version: 1, ...value });
  async function read(file: File) {
    setBusy(true);
    setMessage("");
    try {
      if (file.size > 32768) throw Error("Too large");
      const parsed = Draft.parse(JSON.parse(await file.text()));
      setValue({ title: parsed.title, content: parsed.content });
      setMessage("Review this draft before saving. Nothing has been assigned.");
    } catch {
      setValue({ title: "", content: "" });
      setMessage("Invalid profile file. No changes saved.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft.success) return;
    setBusy(true);
    try {
      await createPrompt({
        title: draft.data.title,
        content: draft.data.content,
      });
      setValue({ title: "", content: "" });
      setMessage(
        "Saved as a new Library prompt. Select it separately to assign it.",
      );
    } catch {
      setMessage("Unable to save the draft.");
    } finally {
      setBusy(false);
    }
  }
  function exportFile() {
    if (!draft.success) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(draft.data, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.download = "development-profile.json";
    link.href = url;
    try {
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  return (
    <details className="rounded border p-2 text-sm">
      <summary className="cursor-pointer">Create or transfer a profile</summary>
      <p>
        Review imported instructions and remove private information before
        saving or exporting. Only the title and instructions travel with the
        file. Loading another draft replaces unsaved text.
      </p>
      <fieldset disabled={busy} className="space-y-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setValue(template);
            setMessage("");
          }}
        >
          Use accessibility template
        </Button>
        {source && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setValue({
                title: source.title.slice(0, 95) + " copy",
                content: source.content,
              });
              setMessage("");
            }}
          >
            Copy selected prompt
          </Button>
        )}
        <label className="block">
          Load draft from JSON{" "}
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void read(file);
            }}
          />
        </label>
        <label className="block">
          Draft title
          <input
            className="block w-full rounded border p-1"
            maxLength={100}
            value={value.title}
            onChange={(e) => setValue({ ...value, title: e.target.value })}
          />
        </label>
        <label className="block">
          Draft instructions
          <textarea
            className="block w-full rounded border p-1"
            rows={4}
            maxLength={4000}
            value={value.content}
            onChange={(e) => setValue({ ...value, content: e.target.value })}
          />
        </label>
        <Button
          type="button"
          size="sm"
          disabled={!draft.success}
          onClick={() => void save()}
        >
          Save new prompt
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!draft.success}
          onClick={exportFile}
        >
          Export draft JSON
        </Button>
      </fieldset>
      <p role="status">{message}</p>
    </details>
  );
}
