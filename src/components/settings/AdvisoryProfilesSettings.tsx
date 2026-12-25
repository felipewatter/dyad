import { ProfileDraft } from "./ProfileDraft";
import { useEffect, useState } from "react";
import { useSettings } from "@/hooks/useSettings";
import { useAppCollections } from "@/hooks/useAppCollections";
import { useLoadApps } from "@/hooks/useLoadApps";
import { usePrompts } from "@/hooks/usePrompts";
import { SETTING_IDS } from "@/lib/settingsSearchIndex";
import {
  effectiveProfile,
  profileDigest,
  affectedApps,
} from "@/shared/advisory_profiles";
import { Button } from "../ui/button";

export function AdvisoryProfilesSettings() {
  const { settings, updateSettings, refreshSettings } = useSettings();
  const { apps, loading, error: appsError } = useLoadApps();
  const { collections } = useAppCollections();
  const { prompts } = usePrompts();
  const [scope, setScope] = useState("global");
  const [selection, setSelection] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [digest, setDigest] = useState("");
  const config = settings?.advisoryProfiles;
  const assignments = config?.assignments ?? {};
  const app = apps.find((a) => "app-" + a.id === scope);
  const scopes = new Map<string, string>([
    ["global", "All apps"],
    ...collections.map(
      (c) => ["collection-" + c.id, "Collection · " + c.name] as const,
    ),
    ...apps.map((a) => ["app-" + a.id, "App · " + a.name] as const),
  ]);
  const current = effectiveProfile(assignments, scope, app?.collectionId);
  const active = prompts.find((p) => p.id === current?.profile?.promptId);
  const selected = prompts.find((p) => String(p.id) === selection);
  const inherited = { ...assignments };
  delete inherited[scope];
  const parent = effectiveProfile(inherited, scope, app?.collectionId);
  const parentPrompt = prompts.find((p) => p.id === parent?.profile?.promptId);
  useEffect(() => {
    let cancelled = false;
    setDigest("");
    if (active)
      void profileDigest(active.content).then((d) => {
        if (!cancelled) setDigest(d);
      });
    return () => {
      cancelled = true;
    };
  }, [active?.content]);
  const affected = affectedApps(
    apps,
    assignments,
    scope,
    selection === "inherit",
  );
  const [approved, setApproved] = useState("");
  const [parentHash, setParentHash] = useState("");
  useEffect(() => {
    let current = true;
    setParentHash("");
    if (parentPrompt)
      void profileDigest(parentPrompt.content)
        .then((value) => {
          if (current) setParentHash(value);
        })
        .catch(() => {
          if (current) setParentHash("");
        });
    return () => {
      current = false;
    };
  }, [parentPrompt?.content]);
  const changedParent =
    selection === "inherit" &&
    !!parent?.profile &&
    (!parentPrompt || parentHash !== parent.profile.digest);
  const broad = !scope.startsWith("app-");
  const override =
    !!selection &&
    !broad &&
    !!current &&
    selection !== "inherit" &&
    (selection === "off"
      ? !!current.profile
      : current.profile?.promptId !== selected?.id ||
        current.profile?.digest !== digest);
  const protectedApps = broad
    ? apps.filter(
        (a) =>
          (scope === "global" || "collection-" + a.collectionId === scope) &&
          !affected.some((v) => v.id === a.id),
      )
    : [];
  const fingerprint = JSON.stringify([
    scope,
    selection,
    config?.revision,
    current,
    active?.content,
    app?.collectionId,
    protectedApps.map((a) => [a.id, a.name]),
    selected?.content,
    parentPrompt?.content,
    affected.map((a) => [a.id, a.name, a.collectionId]),
  ]);
  const blocked =
    !!loading ||
    !!appsError ||
    changedParent ||
    ((broad || override) && approved !== fingerprint);
  async function save() {
    if (blocked) return;
    setSaving(true);
    setError(false);
    try {
      const next = { ...assignments };
      if (selection === "inherit") delete next[scope];
      else if (selection === "off") next[scope] = null;
      else if (
        selected &&
        selected.content.trim() &&
        selected.content.length <= 4000
      )
        next[scope] = {
          promptId: selected.id,
          digest: await profileDigest(selected.content),
        };
      else return;
      await updateSettings({
        advisoryProfiles: {
          revision: (config?.revision ?? 0) + 1,
          assignments: next,
        },
      });
      setApproved("");
      setSelection("");
    } catch {
      setError(true);
      await refreshSettings();
      setApproved("");
      setSelection("");
    } finally {
      setSaving(false);
    }
  }
  return (
    <section id={SETTING_IDS.advisoryProfiles} className="space-y-2">
      <h3 className="font-medium">Development profiles</h3>
      <p className="text-sm text-muted-foreground">
        Choose a reviewed Library prompt for future turns. App choices replace
        collection and global preferences. These are advisory instructions,
        never tool approvals. The text is sent to the model. Exclude secrets and
        private data.
      </p>
      <label className="block">
        Scope{" "}
        <select
          value={scope}
          disabled={saving}
          onChange={(e) => {
            setScope(e.target.value);
            setApproved("");
            setSelection("");
            setError(false);
          }}
        >
          {Array.from(scopes, ([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="text-sm">
        Effective profile · {current ? scopes.get(current.key) : "Default"} ·{" "}
        {!current?.profile
          ? "Off"
          : active && digest === current.profile.digest
            ? active.title + " @ " + digest.slice(0, 12)
            : "Paused — review the changed or missing prompt"}
      </p>
      {active && digest === current?.profile?.digest && (
        <details>
          <summary>Current instructions</summary>
          <pre className="whitespace-pre-wrap break-words">
            {active.content}
          </pre>
        </details>
      )}
      <label className="block">
        New assignment{" "}
        <select
          value={selection}
          disabled={saving}
          onChange={(e) => {
            setApproved("");
            setSelection(e.target.value);
          }}
        >
          <option value="">Choose a preference</option>
          {scope !== "global" && (
            <option value="inherit">
              Inherit · {parentPrompt?.title ?? "Off"}
            </option>
          )}
          <option value="off">Off for this scope</option>
          {prompts.map((p) => (
            <option
              key={p.id}
              value={p.id}
              disabled={!p.content.trim() || p.content.length > 4000}
            >
              {p.title}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs">
        Prompts must contain 1–4,000 characters. Editing a prompt pauses its
        assignment until reviewed again.
      </p>
      {changedParent && (
        <p role="alert">
          Review the changed or missing parent profile before inheriting it.
        </p>
      )}
      {(selected || (selection === "inherit" && !changedParent)) && (
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-sm">
          {selected?.content ?? parentPrompt?.content ?? "Off"}
        </pre>
      )}
      {selection && (
        <details className="rounded border p-2 text-sm">
          <summary>Apps in scope · {affected.length}</summary>
          <p>
            Current apps only. More specific choices take precedence. Global or
            collection preferences also apply to future apps in scope.
          </p>
          <ul>
            {affected.map((a) => (
              <li key={a.id}>{a.name}</li>
            ))}
          </ul>
        </details>
      )}
      {selection && protectedApps.length > 0 && (
        <details>
          <summary>
            Unchanged by this assignment · {protectedApps.length}
          </summary>
          <ul>
            {protectedApps.map((a) => (
              <li key={a.id}>
                {a.name} ·{" "}
                {scopes.get(
                  effectiveProfile(assignments, "app-" + a.id, a.collectionId)
                    ?.key ?? "",
                ) ?? "Default"}
              </li>
            ))}
          </ul>
        </details>
      )}
      {override && (
        <label className="block text-sm">
          <input
            type="checkbox"
            disabled={saving}
            checked={approved === fingerprint}
            onChange={(e) => setApproved(e.target.checked ? fingerprint : "")}
          />{" "}
          I reviewed the current preference and want to override it for this app
          only
        </label>
      )}
      {selection && broad && (
        <label className="block text-sm">
          <input
            type="checkbox"
            disabled={saving || !!loading || !!appsError || changedParent}
            checked={approved === fingerprint}
            onChange={(e) => setApproved(e.target.checked ? fingerprint : "")}
          />{" "}
          I reviewed the scope including current and future apps
        </label>
      )}
      <Button
        disabled={
          blocked ||
          !settings ||
          !scopes.has(scope) ||
          saving ||
          !selection ||
          (!selected && !["off", "inherit"].includes(selection))
        }
        onClick={() => void save()}
      >
        Apply to {scopes.get(scope)}
      </Button>
      {error && (
        <p role="alert">
          Could not save. Review the latest settings and try again.
        </p>
      )}
      <ProfileDraft source={selected} />
    </section>
  );
}
