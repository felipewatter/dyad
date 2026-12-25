import { useState, useEffect, useSyncExternalStore } from "react";
import { ipc } from "@/ipc/types";
import type { TestSpec, TestsRunStatePayload } from "@/ipc/types/tests";
import { Button } from "@/components/ui/button";

// Requirements live in the existing versioned plan. A checkbox is a plan
// annotation only. Neither a checked box nor a title match is a test result.
export function requirements(content: string) {
  const rows: {
    id: string;
    goal: string;
    checked: boolean;
    criteria: string[];
  }[] = [];
  let current: (typeof rows)[number] | undefined;
  let fence: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      current = undefined;
      continue;
    }
    const requirement = /^\s*[-*] \[([ xX])\] \[(REQ-[\w-]+)\]\s+(.+)$/.exec(
      line,
    );
    if (requirement) {
      current = {
        id: requirement[2],
        checked: requirement[1] !== " ",
        goal: requirement[3],
        criteria: [],
      };
      rows.push(current);
    } else if (current) {
      const criterion = /^\s+[-*] (.+)$/.exec(line);
      if (criterion) current.criteria.push(criterion[1]);
      else if (line.trim()) current = undefined;
    }
  }
  return rows;
}

export function trace(content: string, specs?: TestSpec[]) {
  const rows = requirements(content);
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of rows) {
    if (ids.has(row.id)) duplicates.add(row.id);
    ids.add(row.id);
  }
  const locations = new Map<string, string[]>();
  for (const spec of specs ?? []) {
    for (const test of spec.tests) {
      for (const match of test.title.matchAll(/\[(REQ-[\w-]+)\]/g)) {
        const id = match[1];
        if (!ids.has(id)) continue;
        const values = locations.get(id) ?? [];
        values.push(spec.file + ":" + test.line);
        locations.set(id, values);
      }
    }
  }
  return rows.map((row) => ({
    ...row,
    duplicate: duplicates.has(row.id),
    links: duplicates.has(row.id) ? [] : (locations.get(row.id) ?? []),
    validation: "unverified",
  }));
}

const decisions = [
  "Not reviewed",
  "Blocked",
  "Manually accepted",
  "Needs changes",
] as const;
type Decision = (typeof decisions)[number];
const eventName = "dyad-plan-review-change";
function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(eventName, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(eventName, refresh);
  };
}
function decision(key: string): Decision {
  try {
    const value = localStorage.getItem(key);
    return decisions.find((item) => item === value) ?? decisions[0];
  } catch {
    return decisions[0];
  }
}

function ManualReview({ storageKey, id }: { storageKey: string; id: string }) {
  const current = useSyncExternalStore(subscribe, () => decision(storageKey));
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <label>
        Manual review for {id}{" "}
        <select
          className="border rounded p-1"
          value={current}
          onChange={(e) => {
            try {
              const value = e.target.value;
              if (value === decisions[0]) localStorage.removeItem(storageKey);
              else if (decisions.some((item) => item === value))
                localStorage.setItem(storageKey, value);
              window.dispatchEvent(new Event(eventName));
              setFailed(false);
            } catch {
              setFailed(true);
            }
          }}
        >
          {decisions.map((item) => (
            <option key={item}>{item}</option>
          ))}
        </select>
      </label>
      {failed && (
        <p role="alert">Could not save your decision on this device.</p>
      )}
    </div>
  );
}

export function matrixCell(text: string) {
  return Array.from(text.replace(/[\r\n]+/g, " "), (c) =>
    /[a-zA-Z0-9 _-]/.test(c) ? c : "&#" + c.codePointAt(0) + ";",
  ).join("");
}
export function linkedResult(
  run: TestsRunStatePayload,
  id: string,
  locations: string[],
) {
  if (
    run.state !== "finished" ||
    run.wasStopped ||
    run.infraError ||
    !locations.length
  )
    return "inconclusive";
  const seen = new Set<string>();
  for (const result of run.results ?? []) {
    const linked = locations.filter((loc) => loc.startsWith(result.file + ":"));
    if (!linked.length) continue;
    if (result.incomplete || result.status === "inconclusive")
      return "inconclusive";
    for (const item of result.tests ?? []) {
      const location = result.file + ":" + item.line;
      if (!linked.includes(location) || !item.title.includes("[" + id + "]"))
        continue;
      if (item.status === "failed") return "failed";
      if (item.status !== "passed" || seen.has(location)) return "inconclusive";
      seen.add(location);
    }
    if (result.status !== "passed") return "inconclusive";
  }
  return seen.size === locations.length ? "passed" : "inconclusive";
}
async function cleanCommit(appId: number) {
  try {
    const { commitHash } = await ipc.app.getCurrentCommitHash({ appId });
    if (!commitHash || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commitHash))
      return null;
    return (await ipc.git.getUncommittedFiles({ appId })).length
      ? null
      : commitHash;
  } catch {
    return null;
  }
}
export function Requirements({
  content,
  chatId,
  revision,
  appId,
  accepted,
}: {
  content: string;
  chatId?: number | null;
  revision: string;
  appId: number;
  accepted: boolean;
}) {
  const [source, setSource] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [specs, setSpecs] = useState<TestSpec[]>();
  const [state, setState] = useState<"idle" | "loading" | "loaded" | "error">(
    "idle",
  );
  const rows = trace(content, specs);
  const reviewable = accepted && !!chatId && !!revision;
  const [run, setRun] = useState<{
    id: number;
    at: number;
    results: Record<string, string>;
    sandboxed?: boolean;
    isolation?: string;
  }>();
  useEffect(() => {
    setRun(undefined);
    if (!specs || !source || !reviewable || !ipc.events?.tests?.onRunState)
      return;
    let token = 0,
      active: number | undefined,
      begin: Promise<string | null> | undefined;
    const unsubscribe = ipc.events.tests.onRunState((event) => {
      if (event.appId !== appId || event.source !== "panel") return;
      if (event.state === "started") {
        token++;
        active = event.runId;
        begin = cleanCommit(appId);
        setRun(undefined);
      } else if (
        event.state === "finished" &&
        active === event.runId &&
        begin
      ) {
        active = undefined;
        const current = token;
        const results = Object.fromEntries(
          trace(content, specs)
            .filter((row) => !row.duplicate && row.links.length)
            .map((row) => [row.id, linkedResult(event, row.id, row.links)]),
        );
        const summary = {
          id: event.runId,
          at: Date.now(),
          results,
          sandboxed: event.sandboxed,
          isolation: event.isolation?.mode,
        };
        void Promise.all([begin, cleanCommit(appId)]).then(([a, b]) => {
          if (current !== token) return;
          if (a === source && b === source) setRun(summary);
          else {
            setChanged(true);
            setSpecs(undefined);
            setSource(null);
            setState("idle");
          }
        });
      }
    });
    return () => {
      token++;
      unsubscribe();
    };
  }, [appId, chatId, revision, content, source, specs, reviewable]);
  const keyFor = (id: string) =>
    "dyad:plan-review:v1:" + JSON.stringify([appId, chatId, revision, id]);

  const criterionKey = (id: string, position: number, text: string) =>
    keyFor(id) + ":criterion:" + JSON.stringify([position, text]);
  useSyncExternalStore(subscribe, () =>
    reviewable
      ? JSON.stringify(
          rows.map((r) =>
            r.duplicate
              ? null
              : r.criteria.map((c, i) => decision(criterionKey(r.id, i, c))),
          ),
        )
      : "",
  );
  const criteria = reviewable
    ? rows.flatMap((r) =>
        r.duplicate
          ? []
          : r.criteria.map((c, i) => decision(criterionKey(r.id, i, c))),
      )
    : [];
  async function link() {
    setState("loading");
    setSpecs(undefined);
    setSource(null);
    setChanged(false);
    try {
      const before = await cleanCommit(appId);
      const result = await ipc.tests.listAppTests({ appId });
      const after = await cleanCommit(appId);
      if (before !== after) {
        setChanged(true);
        setState("idle");
        return;
      }
      setSource(after);
      setSpecs(result.specs);
      setState("loaded");
    } catch {
      setState("error");
    }
  }
  async function download(markdown: boolean) {
    if (source && (await cleanCommit(appId)) !== source) {
      setSpecs(undefined);
      setSource(null);
      setChanged(true);
      setState("idle");
      return;
    }
    const snapshot = {
      lookupCommit: source,
      version: 5,
      observedPanelRun: run ?? null,
      chatId,
      appId,
      revision,
      planStatus: accepted ? "accepted" : "proposed",
      discovery: state,
      scope: "app folder",
      requirements: rows.map((row) => ({
        ...row,
        manualCriteriaReview:
          reviewable && !row.duplicate
            ? row.criteria.map((criterion, i) => ({
                criterion,
                position: i + 1,
                decision: decision(criterionKey(row.id, i, criterion)),
              }))
            : null,
        manualPlanReview:
          reviewable && !row.duplicate ? decision(keyFor(row.id)) : null,
      })),
    };
    const lines = [
      "# Requirements review",
      "",
      "Project " +
        appId +
        " · Chat " +
        (chatId ?? "unknown") +
        " · Revision " +
        matrixCell(revision) +
        " · " +
        snapshot.planStatus,
      "",
      "Test discovery " + state + " · Source " + (source ?? "unverified"),
      "",
      "Manual decisions and title matches do not prove test execution.",
      "",
      "| ID | Goal or criterion | Manual review | Test locations |",
      "| --- | --- | --- | --- |",
    ];
    for (const row of snapshot.requirements) {
      const location = row.duplicate
        ? "Duplicate ID"
        : row.links.length
          ? row.links.join(", ")
          : state === "loaded"
            ? "No match"
            : "Unknown";
      lines.push(
        "| " +
          matrixCell(row.id) +
          " | " +
          matrixCell(row.goal) +
          " | " +
          (row.manualPlanReview ?? "Unavailable") +
          " | " +
          matrixCell(
            location +
              (run?.results[row.id]
                ? " · Linked tests: " + run.results[row.id]
                : ""),
          ) +
          " |",
      );
      row.criteria.forEach((criterion, i) =>
        lines.push(
          "| " +
            matrixCell(row.id) +
            " · " +
            (i + 1) +
            " | " +
            matrixCell(criterion) +
            " | " +
            (row.manualCriteriaReview?.[i].decision ?? "Unavailable") +
            " | — |",
        ),
      );
    }
    const blob = new Blob(
      [markdown ? lines.join("\n") + "\n" : JSON.stringify(snapshot, null, 2)],
      { type: markdown ? "text/markdown;charset=utf-8" : "application/json" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download =
      "requirements-" + revision.slice(0, 12) + (markdown ? ".md" : ".json");
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <details className="my-2 rounded border p-3 text-sm">
      <summary className="cursor-pointer">Requirements · {rows.length}</summary>
      <p className="my-2">
        Mark goals in the plan with <code>- [ ] [REQ-1] Goal</code> and indent
        acceptance criteria as bullets. Include the same bracketed ID in a test
        title.
      </p>
      {rows.length > 0 && (
        <>
          <p>
            {accepted ? "Accepted plan" : "Proposed plan"} ·{" "}
            {revision.slice(0, 12)}
          </p>
          <p>
            Links refer to the app folder at lookup time. Checkboxes and linked
            tests do not prove validation. Refresh after changes.
          </p>
          <div className="flex flex-wrap gap-2 py-2">
            <Button
              size="sm"
              variant="outline"
              disabled={state === "loading"}
              onClick={() => void link()}
            >
              {state === "loading" ? "Looking up tests…" : "Find linked tests"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state === "loading"}
              onClick={() => void download(false)}
            >
              Export requirements JSON
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state === "loading"}
              onClick={() => void download(true)}
            >
              Export Markdown matrix
            </Button>
          </div>
          {source && reviewable && (
            <p>
              Keep this view mounted while running linked cases in Tests. Only
              completed panel runs observed at the same clean revision are
              matched. Passing cases do not by themselves establish acceptance.
            </p>
          )}
          {run && (
            <p>
              Observed test run {run.id} · {new Date(run.at).toLocaleString()}
            </p>
          )}
          {changed && (
            <p role="alert">
              Source changed. Refresh test links before exporting.
            </p>
          )}
          {state === "loaded" && (
            <p>Lookup commit · {source ?? "Unverified working copy"}</p>
          )}
          {state === "error" && <p role="alert">Test list unavailable</p>}
          {reviewable && (
            <p>
              Manual decisions apply only to this accepted plan revision on this
              device. They do not verify code or test execution.
            </p>
          )}
          {criteria.length > 0 && (
            <p>
              Criteria manually accepted ·{" "}
              {criteria.filter((v) => v === "Manually accepted").length}/
              {criteria.length} · Blocked or needs changes ·{" "}
              {
                criteria.filter((v) => v === "Blocked" || v === "Needs changes")
                  .length
              }
              . Excludes duplicate IDs.
            </p>
          )}
          {rows.map((r, i) => (
            <div key={i} className="border-t py-2 break-words">
              <strong>
                {r.id} · {r.goal}
              </strong>
              <ul className="list-disc pl-4">
                {r.criteria.map((c, j) => (
                  <li key={j}>
                    {c}
                    {reviewable && !r.duplicate && (
                      <ManualReview
                        key={criterionKey(r.id, j, c)}
                        storageKey={criterionKey(r.id, j, c)}
                        id={"criterion " + (j + 1) + " of " + r.id}
                      />
                    )}
                  </li>
                ))}
              </ul>
              <p>
                {r.checked ? "Checked in plan" : "Open in plan"} · Unverified
              </p>
              {reviewable && !r.duplicate && (
                <ManualReview
                  key={keyFor(r.id)}
                  storageKey={keyFor(r.id)}
                  id={r.id}
                />
              )}
              {r.duplicate ? (
                <p>Duplicate ID — resolve in plan</p>
              ) : (
                state === "loaded" && (
                  <p>
                    {r.links.join(", ") || "No matching test title"}
                    {run?.results[r.id] &&
                      " · Linked tests: " + run.results[r.id]}
                  </p>
                )
              )}
            </div>
          ))}
        </>
      )}
    </details>
  );
}
