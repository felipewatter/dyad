import { useState } from "react";
import { useSettings } from "@/hooks/useSettings";
import {
  displayPreferences,
  exportDisplay,
  importDisplay,
  type DisplayPreferences,
} from "@/lib/display_preferences";
import { SETTING_IDS } from "@/lib/settingsSearchIndex";
import { Button } from "../ui/button";

const fields = {
  zoomLevel: "Zoom (%)",
  previewDeviceMode: "Preview device",
  autoExpandPreviewPanel: "Expand preview",
  showSystemResourceUsage: "Show resource usage",
};
type Key = keyof DisplayPreferences;
const keys = Object.keys(fields) as Key[];
function subset(values: DisplayPreferences, chosen: Key[]) {
  return Object.fromEntries(
    chosen.map((key) => [key, values[key]]),
  ) as Partial<DisplayPreferences>;
}
function format(value: string | boolean) {
  return typeof value === "boolean" ? (value ? "On" : "Off") : value;
}

export function DisplayTransfer() {
  const { settings, updateSettings, refreshSettings } = useSettings();
  const [next, setNext] = useState<DisplayPreferences>();
  const [chosen, setChosen] = useState<Key[]>(keys);
  const [undo, setUndo] = useState<{
    keys: Key[];
    before: DisplayPreferences;
    after: DisplayPreferences;
  }>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  if (!settings) return null;
  const current = displayPreferences(settings);
  async function download() {
    setStatus("");
    try {
      const bytes = await exportDisplay(current);
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "dyad-display.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setStatus("Could not prepare the export.");
    }
  }
  async function review(file: File) {
    setBusy(true);
    setNext(undefined);
    setStatus("");
    try {
      setNext(await importDisplay(file));
      setChosen(keys);
    } catch {
      setStatus(
        "Unable to verify this preferences file. Nothing was imported.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!next || !chosen.length) return;
    setBusy(true);
    try {
      const actual = await refreshSettings();
      if (
        !actual ||
        chosen.some((k) => displayPreferences(actual)[k] !== current[k])
      ) {
        setStatus(
          "Settings changed. Review the latest values before applying.",
        );
        return;
      }
      await updateSettings(subset(next, chosen));
      setUndo({ keys: chosen, before: current, after: next });
      setNext(undefined);
      setStatus("Display settings saved. Restart Dyad if needed.");
    } catch {
      setStatus("Could not apply these settings.");
    } finally {
      setBusy(false);
    }
  }
  async function revert() {
    if (!undo) return;
    setBusy(true);
    try {
      const actual = await refreshSettings();
      if (
        !actual ||
        undo.keys.some((k) => displayPreferences(actual)[k] !== undo.after[k])
      ) {
        setStatus(
          "Settings changed since import. Undo skipped to preserve newer edits.",
        );
        return;
      }
      await updateSettings(subset(undo.before, undo.keys));
      setUndo(undefined);
      setStatus("Previous display preferences restored.");
    } catch {
      setStatus("Could not undo the import.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details id={SETTING_IDS.displayTransfer} className="text-sm">
      <summary className="cursor-pointer font-medium">
        Transfer display preferences
      </summary>
      <p className="my-2">
        Only the four settings below are included. Apps, conversations, account
        details and permissions stay on this device. Import only files you
        trust. The checksum detects damage, not authorship.
      </p>
      <table className="w-full text-left">
        <thead>
          <tr>
            <th>Setting</th>
            <th>Current</th>
            {next && <th>Incoming</th>}
          </tr>
        </thead>
        <tbody>
          {(Object.keys(fields) as (keyof DisplayPreferences)[]).map((key) => (
            <tr key={key}>
              <th className="font-normal">{fields[key]}</th>
              <td>{format(current[key])}</td>
              {next && (
                <td className={current[key] !== next[key] ? "font-bold" : ""}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={"Import " + fields[key]}
                      checked={chosen.includes(key)}
                      disabled={busy}
                      onChange={(e) =>
                        setChosen(
                          e.target.checked
                            ? [...chosen, key]
                            : chosen.filter((k) => k !== key),
                        )
                      }
                    />{" "}
                    {format(next[key])}
                  </label>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <Button
        size="sm"
        variant="outline"
        className="my-3"
        disabled={busy}
        onClick={() => void download()}
      >
        Export current preferences
      </Button>
      <label className="block">
        Review a local file{" "}
        <input
          disabled={busy}
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void review(file);
          }}
        />
      </label>
      {next && (
        <div className="my-2 flex gap-2">
          <Button
            size="sm"
            disabled={busy || !chosen.length}
            onClick={() => void apply()}
          >
            Apply incoming preferences
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setNext(undefined)}
          >
            Discard
          </Button>
        </div>
      )}
      {undo && !next && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void revert()}
        >
          Undo last import in this session
        </Button>
      )}
      <div role="status">{status}</div>
    </details>
  );
}
