import { ipc } from "@/ipc/types";
import { useLoadApps } from "@/hooks/useLoadApps";
import { useState } from "react";
import { useSettings } from "@/hooks/useSettings";
import {
  displayPreferences,
  exportSelected,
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
function subset(values: Partial<DisplayPreferences>, chosen: Key[]) {
  return Object.fromEntries(
    chosen.map((key) => [key, values[key]]),
  ) as Partial<DisplayPreferences>;
}
function format(value: string | boolean) {
  return typeof value === "boolean" ? (value ? "On" : "Off") : value;
}

export function DisplayTransfer() {
  const { settings, updateSettings, refreshSettings } = useSettings();
  const [next, setNext] = useState<Partial<DisplayPreferences>>();
  const [outgoing, setOutgoing] = useState<Key[]>(keys);
  const [chosen, setChosen] = useState<Key[]>(keys);
  const [undo, setUndo] = useState<{
    keys: Key[];
    before: DisplayPreferences;
    after: Partial<DisplayPreferences>;
  }>();
  const [busy, setBusy] = useState(false);
  const [projects, showProjects] = useState(false);
  const [status, setStatus] = useState("");
  if (!settings) return null;
  const current = displayPreferences(settings);
  async function download() {
    setStatus("");
    try {
      const bytes = await exportSelected(subset(current, outgoing));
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
      const incoming = await importDisplay(file);
      setNext(incoming);
      setChosen(keys.filter((k) => Object.hasOwn(incoming, k)));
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
        Transfer display preferences and project source
      </summary>
      <p className="my-2">
        Choose which display preferences to include. Each entry has a size and
        checksum. Apps, conversations, account details and permissions stay on
        this device. Import only files you trust. The checksum detects damage,
        not authorship.
      </p>
      <table className="w-full text-left">
        <thead>
          <tr>
            <th>Setting</th>
            <th>Current</th>
            <th>Export</th>
            {next && <th>Incoming</th>}
          </tr>
        </thead>
        <tbody>
          {(Object.keys(fields) as (keyof DisplayPreferences)[]).map((key) => (
            <tr key={key}>
              <th className="font-normal">{fields[key]}</th>
              <td>{format(current[key])}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={"Export " + fields[key]}
                  checked={outgoing.includes(key)}
                  disabled={busy}
                  onChange={(e) =>
                    setOutgoing(
                      e.target.checked
                        ? [...outgoing, key]
                        : outgoing.filter((k) => k !== key),
                    )
                  }
                />
              </td>
              {next &&
                (next[key] === undefined ? (
                  <td>Excluded</td>
                ) : (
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
                      {format(next[key]!)}
                    </label>
                  </td>
                ))}
            </tr>
          ))}
        </tbody>
      </table>
      <Button
        size="sm"
        variant="outline"
        className="my-3"
        disabled={busy || !outgoing.length}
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
      <details onToggle={(e) => showProjects(e.currentTarget.open)}>
        <summary>Transfer one project</summary>
        {projects && <SourceTransfer />}
      </details>
    </details>
  );
}
export function SourceTransfer() {
  const { apps } = useLoadApps();
  const [id, setId] = useState("");
  const [others, setOthers] = useState<number[]>([]);
  const [password, setPassword] = useState("");
  const [protect, setProtect] = useState(false);
  const [confirm, setConfirm] = useState("");
  const valid = !protect || password.length >= 12;
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  async function transfer(restore: boolean) {
    setPending(true);
    setStatus("");
    try {
      const done = await ipc.settings.transferProject({
        ...(restore
          ? { restore: true as const }
          : others.length
            ? { appIds: [Number(id), ...others] }
            : { appId: Number(id) }),
        ...(protect ? { password } : {}),
      });
      setStatus(
        done
          ? "Transfer complete. The active project is unchanged."
          : "Cancelled.",
      );
    } catch {
      setStatus(
        "Transfer stopped. Check the backup, permissions, free space and project activity.",
      );
    } finally {
      setPassword("");
      setConfirm("");
      setPending(false);
    }
  }
  return (
    <fieldset disabled={pending} className="space-y-2">
      <p>
        Source files only. Excludes Git history, common credentials, local
        databases, dependencies and build output. Check for secrets in your code
        before exporting. Copies are unencrypted unless password protection is
        selected. Restore creates a new folder without running the project.
      </p>
      <label>
        Project to export{" "}
        <select
          value={id}
          onChange={(e) => {
            setId(e.target.value);
            setOthers([]);
          }}
        >
          <option value="">Select a project</option>
          {apps.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      {id && apps.length > 1 && (
        <details>
          <summary>Include more projects (up to 20 total)</summary>
          {apps
            .filter((a) => String(a.id) !== id)
            .map((a) => (
              <label key={a.id} className="block">
                <input
                  type="checkbox"
                  checked={others.includes(a.id)}
                  disabled={others.length >= 19 && !others.includes(a.id)}
                  onChange={(e) =>
                    setOthers(
                      e.target.checked
                        ? [...others, a.id]
                        : others.filter((n) => n !== a.id),
                    )
                  }
                />
                {a.name}
              </label>
            ))}
        </details>
      )}
      <label className="block">
        <input
          type="checkbox"
          checked={protect}
          onChange={(e) => {
            setProtect(e.target.checked);
            setPassword("");
            setConfirm("");
          }}
        />{" "}
        Password protection for export or restore
      </label>
      {protect && (
        <>
          <p>
            Use at least 12 characters. Lost passwords cannot be recovered.
            Restored files are ordinary unencrypted files.
          </p>
          <label>
            Password
            <input
              type="password"
              autoComplete="new-password"
              maxLength={256}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            Repeat for export only
            <input
              type="password"
              autoComplete="new-password"
              maxLength={256}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
        </>
      )}
      <Button
        size="sm"
        disabled={
          !valid ||
          (protect && password !== confirm) ||
          others.some((n) => !apps.some((a) => a.id === n)) ||
          !apps.some((a) => String(a.id) === id)
        }
        onClick={() => void transfer(false)}
      >
        Review source export
      </Button>
      <Button
        size="sm"
        disabled={!valid}
        variant="outline"
        onClick={() => void transfer(true)}
      >
        Restore source as a copy
      </Button>
      <p role="status">{pending ? "Verifying project files…" : status}</p>
    </fieldset>
  );
}
