import { z } from "zod";
import { useState, useEffect, useRef, useLayoutEffect, useMemo } from "react";
import { LayoutDashboard } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLoadApps } from "@/hooks/useLoadApps";
import { useOpenApp } from "@/hooks/useOpenApp";
import { useAppCollections } from "@/hooks/useAppCollections";
import { ipc } from "@/ipc/types";
import type { ListedApp } from "@/ipc/types/app";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "./ui/dialog";

export function ProjectDashboard() {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={t("title")}
        title={t("title")}
        className="rounded-md border p-2 hover:bg-accent"
      >
        <LayoutDashboard size={16} />
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("scope")}</DialogDescription>
        {open && <Portfolio close={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

type Jobs = Map<string, () => Promise<void>>;
const organization = z.object({
  priority: z.enum(["", "high", "normal", "low"]),
  tags: z.array(z.string().min(1).max(32)).max(8),
});
type Organization = z.infer<typeof organization>;
const preferenceKey = (id: number) => "dyad:portfolio-labels:v1:" + id;
function readOrganization(id: number): Organization {
  try {
    const raw = localStorage.getItem(preferenceKey(id));
    if (raw) return organization.parse(JSON.parse(raw));
  } catch {
    /* Label metadata is optional. */
  }
  return { priority: "", tags: [] };
}
function Labels({
  app,
  value,
  refresh,
}: {
  app: ListedApp;
  value: Organization;
  refresh: () => void;
}) {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const [tags, setTags] = useState(value.tags.join(", "));
  const [priority, setPriority] = useState(value.priority);
  const [error, setError] = useState(false);
  function save() {
    try {
      const clean = [
        ...new Set(
          tags
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ),
      ];
      const data = organization.parse({ tags: clean, priority });
      if (!data.tags.length && !priority)
        localStorage.removeItem(preferenceKey(app.id));
      else localStorage.setItem(preferenceKey(app.id), JSON.stringify(data));
      setTags(clean.join(", "));
      setError(false);
      refresh();
    } catch {
      setError(true);
    }
  }
  return (
    <details className="my-1">
      <summary className="cursor-pointer">
        {[t("labels"), value.priority ? t(value.priority) : "", ...value.tags]
          .filter(Boolean)
          .join(" · ")}
      </summary>
      <label>
        {t("priority")}{" "}
        <select
          aria-label={t("priority") + " " + app.name}
          value={priority}
          onChange={(e) =>
            setPriority(e.target.value as Organization["priority"])
          }
        >
          <option value="">—</option>
          {(["high", "normal", "low"] as const).map((v) => (
            <option key={v} value={v}>
              {t(v)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("tags")}{" "}
        <input
          className="border"
          aria-label={t("tags") + " " + app.name}
          maxLength={300}
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={t("saveLabels") + " " + app.name}
        onClick={save}
      >
        {t("saveLabels")}
      </Button>
      {error && <p role="alert">{t("labelsFailed")}</p>}
    </details>
  );
}
export function Portfolio({ close }: { close: () => void }) {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const { apps, loading, error, refreshApps } = useLoadApps();
  const { collections } = useAppCollections();
  const openApp = useOpenApp();
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState("");
  const [provider, setProvider] = useState("");
  const [priority, setPriority] = useState("");
  const [tag, setTag] = useState("");
  const [labelVersion, reload] = useState(0);
  const metadata = useMemo(
    () => new Map(apps.map((a) => [a.id, readOrganization(a.id)])),
    [apps, labelVersion],
  );
  const tags = [
    ...new Set(
      [...metadata.values()].flatMap((m) => m.tags).concat(tag ? [tag] : []),
    ),
  ].sort();
  useEffect(() => {
    const update = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith("dyad:portfolio-labels:v1:"))
        reload((n) => n + 1);
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  const [freshness, setFreshness] = useState("");
  const [, tick] = useState(0);
  useEffect(() => {
    if (!freshness) return;
    const update = () => tick((n) => n + 1);
    const timer = window.setInterval(update, 60000);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener("storage", update);
      clearInterval(timer);
    };
  }, [freshness]);
  const [favorites, setFavorites] = useState(false);
  const jobs = useRef<Jobs>(new Map());
  const batch = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  useEffect(
    () => () => {
      batch.current?.abort();
      batch.current = null;
    },
    [],
  );
  async function runBatch() {
    if (batch.current) {
      batch.current.abort();
      return;
    }
    const tasks = [...jobs.current.keys()];
    const controller = new AbortController();
    batch.current = controller;
    try {
      for (const [index, id] of tasks.entries()) {
        if (controller.signal.aborted) break;
        setProgress(index + 1 + "/" + tasks.length);
        await jobs.current.get(id)?.();
      }
    } finally {
      if (batch.current === controller) {
        batch.current = null;
        setProgress("");
        tick((n) => n + 1);
      }
    }
  }
  const visible = apps.filter(
    (a) =>
      (!priority || metadata.get(a.id)?.priority === priority) &&
      (!tag || metadata.get(a.id)?.tags.includes(tag)) &&
      (!freshness || portfolioFreshness(a) === freshness) &&
      (!favorites || a.isFavorite) &&
      (!collection || String(a.collectionId) === collection) &&
      (!provider ||
        (provider === "GitHub" && a.githubRepo) ||
        (provider === "GitLab" && a.gitlabProjectId) ||
        (provider === "Vercel" && a.vercelProjectId)) &&
      [
        a.name,
        a.githubOrg,
        a.githubRepo,
        a.githubBranch,
        a.gitlabProjectPath,
        a.gitlabBranch,
        a.vercelProjectName,
        ...(metadata.get(a.id)?.tags ?? []),
      ].some((v) => v?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input
          type="search"
          className="rounded border px-2 py-1"
          aria-label={t("search")}
          placeholder={t("search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label={t("collections")}
          value={collection}
          onChange={(e) => setCollection(e.target.value)}
        >
          <option value="">{t("collections")}</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label={t("providers")}
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
        >
          <option value="">{t("providers")}</option>
          {["GitHub", "GitLab", "Vercel"].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <select
          aria-label={t("freshness")}
          disabled={!!progress}
          value={freshness}
          onChange={(e) => setFreshness(e.target.value)}
        >
          <option value="">{t("freshness")}</option>
          {(["recentChecks", "stale", "unknown", "unchecked"] as const).map(
            (k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ),
          )}
        </select>
        <select
          aria-label={t("priority")}
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
        >
          <option value="">{t("priority")}</option>
          {(["high", "normal", "low"] as const).map((v) => (
            <option key={v} value={v}>
              {t(v)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("labels")}
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        >
          <option value="">{t("labels")}</option>
          {tags.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={favorites}
            onChange={(e) => setFavorites(e.target.checked)}
          />{" "}
          {t("favorites")}
        </label>
        <Button
          size="sm"
          disabled={
            !progress &&
            !visible.some(
              (a) => (a.githubRepo && a.githubOrg) || a.vercelProjectId,
            )
          }
          variant="outline"
          onClick={() => void runBatch()}
        >
          {progress ? t("stopBatch") + " " + progress : t("checkVisible")}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void refreshApps()}>
          {t("refresh")}
        </Button>
      </div>
      {loading
        ? t("checking")
        : error
          ? t("unknown")
          : !visible.length
            ? t("empty")
            : null}
      <ul className="max-h-[50vh] divide-y overflow-y-auto scrollbar-on-hover">
        {visible.map((a) => (
          <li
            className="py-3 text-sm break-words"
            key={JSON.stringify([
              a.id,
              a.githubOrg,
              a.githubRepo,
              a.githubBranch,
              a.vercelProjectId,
              a.vercelTeamId,
            ])}
          >
            <button
              className="font-semibold underline"
              onClick={() => {
                close();
                openApp(a.id);
              }}
            >
              {a.name}
            </button>
            <Labels
              app={a}
              value={metadata.get(a.id)!}
              key={JSON.stringify(metadata.get(a.id))}
              refresh={() => reload((n) => n + 1)}
            />
            {a.githubRepo && a.githubOrg && (
              <Provider
                jobs={jobs.current}
                batchActive={!!progress}
                app={a}
                type="GitHub"
              />
            )}
            {a.gitlabProjectPath && (
              <p>
                GitLab · {a.gitlabProjectPath} ·{" "}
                {a.gitlabBranch ?? t("unknown")}
              </p>
            )}
            {a.vercelProjectId && (
              <Provider
                jobs={jobs.current}
                batchActive={!!progress}
                app={a}
                type="Vercel"
              />
            )}
            {!a.githubRepo && !a.gitlabProjectPath && !a.vercelProjectId && (
              <p>{t("local")}</p>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

const time = z.number().int().nonnegative().max(8640000000000000);
const entry = z
  .object({
    at: time,
    status: z.enum(["matched", "production", "unknown"]),
    createdAt: time.optional(),
    local: z
      .string()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i)
      .optional(),
    dirty: z.boolean().optional(),
    sha: z
      .string()
      .regex(/^[a-f0-9]{7,64}$/i)
      .optional(),
  })
  .strict();
type Entry = z.infer<typeof entry>;
function historyFor(key: string, identity: string): Entry[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 8192) return [];
    const saved = z
      .object({ identity: z.string(), values: z.array(entry).max(5) })
      .parse(JSON.parse(raw));
    return saved.identity === identity
      ? saved.values.filter((v) => v.at <= Date.now())
      : [];
  } catch {
    return [];
  }
}

function portfolioFreshness(a: ListedApp) {
  const latest: Entry[] = [];
  const add = (provider: string, identity: unknown[]) => {
    const item = historyFor(
      "dyad:portfolio:v1:" + a.id + ":" + provider,
      JSON.stringify(identity),
    )[0];
    if (item) latest.push(item);
    return !!item;
  };
  const git = !!a.githubRepo && !!a.githubOrg;
  const production = !!a.vercelProjectId;
  if (!git && !production) return "unchecked";
  const missingGit =
    git &&
    !add("GitHub", [a.githubOrg, a.githubRepo, a.githubBranch || "main"]);
  const missingProd =
    production && !add("Vercel", [a.vercelProjectId, a.vercelTeamId]);
  if (latest.some((item) => item.status === "unknown")) return "unknown";
  if (latest.some((item) => Date.now() - item.at >= 86400000)) return "stale";
  return missingGit || missingProd ? "unchecked" : "recentChecks";
}
function Provider({
  jobs,
  batchActive,
  app,
  type,
}: {
  jobs: Jobs;
  batchActive: boolean;
  app: ListedApp;
  type: "GitHub" | "Vercel";
}) {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const [pending, setPending] = useState(false);

  const github = type === "GitHub";
  const branch = app.githubBranch || "main";
  const identity = github
    ? app.githubOrg + "/" + app.githubRepo + " · " + branch
    : app.vercelProjectName || app.vercelProjectId;
  const key = "dyad:portfolio:v1:" + app.id + ":" + type;
  const target = JSON.stringify(
    github
      ? [app.githubOrg, app.githubRepo, branch]
      : [app.vercelProjectId, app.vercelTeamId],
  );
  const [history, setHistory] = useState(() => historyFor(key, target));
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const snapshot = history[0];
  const staleAt = snapshot ? snapshot.at + 86400000 : 0;
  useEffect(() => {
    if (!staleAt || now >= staleAt) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, staleAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [staleAt, now]);
  function save(values: Entry[]) {
    setHistory(values);
    setNow(Date.now());
    try {
      if (values.length)
        localStorage.setItem(key, JSON.stringify({ identity: target, values }));
      else localStorage.removeItem(key);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  async function localCommit() {
    try {
      const params = { appId: app.id };
      const before = (await ipc.app.getCurrentCommitHash(params)).commitHash;
      if (!before || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(before))
        return {};
      const dirty = (await ipc.git.getUncommittedFiles(params)).length > 0;
      const after = (await ipc.app.getCurrentCommitHash(params)).commitHash;
      return before === after ? { local: before, dirty } : {};
    } catch {
      return {};
    }
  }
  function describe(v: Entry) {
    const label =
      v.status === "production" && v.createdAt !== undefined
        ? [
            t("production"),
            new Date(v.createdAt).toLocaleString(),
            v.sha?.slice(0, 10) ?? t("unknown"),
            ...(v.local
              ? [
                  t("localHead") + " " + v.local.slice(0, 10),
                  v.dirty
                    ? t("uncommitted")
                    : !v.sha || v.sha.length !== v.local.length
                      ? t("unknown")
                      : v.sha.toLowerCase() === v.local.toLowerCase()
                        ? t("sameCommit")
                        : t("differentCommit"),
                ]
              : [t("localHead") + " " + t("unknown")]),
          ].join(" · ")
        : v.status === "matched"
          ? t("matched")
          : t("unknown");
    return (
      label +
      " · " +
      t("checked") +
      " " +
      new Date(v.at).toLocaleString() +
      (now - v.at >= 86400000 ? " · " + t("stale") : "")
    );
  }
  const busy = useRef(false);
  useLayoutEffect(() => {
    const id = key + target;
    jobs.set(id, check);
    return () => {
      jobs.delete(id);
    };
  });
  async function check() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    let resultEntry: Entry = { at: Date.now(), status: "unknown" };
    try {
      if (github) {
        const result = await ipc.github.verifyConnection({
          appId: app.id,
          requireSynced: true,
        });
        if (
          result.owner === app.githubOrg &&
          result.repo === app.githubRepo &&
          result.branch === branch
        )
          resultEntry.status = "matched";
      } else {
        const result = await ipc.vercel.productionSnapshot({ appId: app.id });
        if (
          result &&
          result.projectId === app.vercelProjectId &&
          result.teamId === app.vercelTeamId
        ) {
          resultEntry = entry.parse({
            at: Date.now(),
            status: "production",
            createdAt: result.createdAt,
            sha: result.sha ?? undefined,
            ...(await localCommit()),
          });
        }
      }
    } catch {
      // A failed verification cannot distinguish an offline provider from
      // a different commit. Never infer a clean or deployed branch from it.
    } finally {
      save([{ ...resultEntry, at: Date.now() }, ...history].slice(0, 5));
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <div className="mt-1 flex items-center justify-between gap-2">
      <div>
        {type} · {identity}
        <div role="status" className="text-xs text-muted-foreground">
          {pending
            ? t("checking")
            : snapshot
              ? describe(snapshot)
              : t("unchecked")}
        </div>
        {history.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer">{t("history")}</summary>
            <ul>
              {history.slice(1).map((item, index) => (
                <li key={index}>{describe(item)}</li>
              ))}
            </ul>
            <button
              type="button"
              disabled={pending || batchActive}
              className="underline"
              onClick={() => save([])}
            >
              {t("clear")}
            </button>
          </details>
        )}
        {failed && <p role="status">{t("historyFailed")}</p>}
      </div>
      <Button
        size="sm"
        variant="outline"
        aria-label={[t("check"), type, app.name].join(" ")}
        disabled={pending || batchActive}
        onClick={() => void check()}
      >
        {t("check")}
      </Button>
    </div>
  );
}
