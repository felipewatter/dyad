import { useState } from "react";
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

export function Portfolio({ close }: { close: () => void }) {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const { apps, loading, error, refreshApps } = useLoadApps();
  const { collections } = useAppCollections();
  const openApp = useOpenApp();
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState("");
  const [provider, setProvider] = useState("");
  const [favorites, setFavorites] = useState(false);
  const visible = apps.filter(
    (a) =>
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
        <label>
          <input
            type="checkbox"
            checked={favorites}
            onChange={(e) => setFavorites(e.target.checked)}
          />{" "}
          {t("favorites")}
        </label>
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
            {a.githubRepo && a.githubOrg && <Provider app={a} type="GitHub" />}
            {a.gitlabProjectPath && (
              <p>
                GitLab · {a.gitlabProjectPath} ·{" "}
                {a.gitlabBranch ?? t("unknown")}
              </p>
            )}
            {a.vercelProjectId && <Provider app={a} type="Vercel" />}
            {!a.githubRepo && !a.gitlabProjectPath && !a.vercelProjectId && (
              <p>{t("local")}</p>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Provider({
  app,
  type,
}: {
  app: ListedApp;
  type: "GitHub" | "Vercel";
}) {
  const { t } = useTranslation("common", { keyPrefix: "portfolio" });
  const [pending, setPending] = useState(false);
  const [snapshot, setSnapshot] = useState<{ at: number; label: string }>();
  const github = type === "GitHub";
  const branch = app.githubBranch || "main";
  const identity = github
    ? app.githubOrg + "/" + app.githubRepo + " · " + branch
    : app.vercelProjectName || app.vercelProjectId;
  async function check() {
    setPending(true);
    let label = t("unknown");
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
          label = t("matched");
      } else {
        const result = await ipc.vercel.productionSnapshot({ appId: app.id });
        if (
          result &&
          result.projectId === app.vercelProjectId &&
          result.teamId === app.vercelTeamId
        ) {
          label = [
            t("production"),
            new Date(result.createdAt).toLocaleString(),
            result.sha?.slice(0, 10) ?? t("unknown"),
          ].join(" · ");
        }
      }
    } catch {
      // A failed verification cannot distinguish an offline provider from
      // a different commit. Never infer a clean or deployed branch from it.
    } finally {
      setSnapshot({ at: Date.now(), label });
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
              ? snapshot.label +
                " · " +
                t("checked") +
                " " +
                new Date(snapshot.at).toLocaleString()
              : t("unchecked")}
        </div>
      </div>
      <Button
        size="sm"
        variant="outline"
        aria-label={[t("check"), type, app.name].join(" ")}
        disabled={pending}
        onClick={() => void check()}
      >
        {t("check")}
      </Button>
    </div>
  );
}
