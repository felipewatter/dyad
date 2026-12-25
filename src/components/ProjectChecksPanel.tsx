import { useOpenApp } from "@/hooks/useOpenApp";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListChecks } from "lucide-react";
import { useSettings } from "@/hooks/useSettings";
import { ipc } from "@/ipc/types";
import type { ProjectCheckAction } from "@/ipc/types/github";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Button } from "./ui/button";

export function ProjectChecksPanel() {
  const openApp = useOpenApp();
  const [incoming, setIncoming] = useState(false);
  const { t } = useTranslation("home", { keyPrefix: "projectChecks" });
  const { settings, updateSettings } = useSettings();
  const [data, setData] =
    useState<Awaited<ReturnType<typeof ipc.github.projectChecks>>>();
  const [error, setError] = useState(false);
  const sequence = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback(async function request(
    action: ProjectCheckAction,
    onlyAppId?: number,
  ) {
    const id = ++sequence.current;
    clearTimeout(timer.current);
    try {
      const snapshot = await ipc.github.projectChecks({
        action,
        ...(onlyAppId !== undefined ? { onlyAppId } : {}),
      });
      if (sequence.current !== id) return;
      setData(snapshot);
      setError(false);
      if (snapshot.running)
        timer.current = setTimeout(() => void request("status"), 750);
    } catch {
      if (sequence.current === id) setError(true);
    }
  }, []);
  useEffect(() => {
    void refresh("startup");
    return () => {
      sequence.current++;
      clearTimeout(timer.current);
    };
  }, [refresh]);
  const excluded = settings?.skipGithubStartupAppIds ?? [];
  const automatic = settings?.githubStartupFastForwards ?? [];
  const rows = data?.rows ?? [];
  const done = rows.filter(
    (r) => r.state !== "waiting" && r.state !== "checking",
  ).length;
  const active = rows.find((row) => row.state === "checking");
  const behind = rows.filter((row) => row.state === "behind");
  const label =
    t("title") + (rows.length ? " · " + done + "/" + rows.length : "");
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) void refresh("status");
      }}
    >
      <PopoverTrigger
        title={label}
        aria-label={label}
        className="relative flex h-10 w-10 items-center justify-center rounded-xl hover:bg-sidebar-accent"
      >
        <ListChecks size={18} />
        {data?.running && (
          <span className="absolute bottom-0 text-[10px]">
            {done}/{rows.length}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" className="w-80 space-y-3">
        <h3 aria-live="polite" className="font-semibold">
          {label}
        </h3>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={!settings}
            checked={!!settings?.checkGithubUpdatesOnStartup}
            onChange={(e) =>
              void updateSettings({
                checkGithubUpdatesOnStartup: e.target.checked,
              }).catch(() => setError(true))
            }
          />
          {t("startup")}
        </label>
        <p className="text-xs text-muted-foreground">{t("scope")}</p>
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={() => void refresh(data?.running ? "cancel" : "start")}
          >
            {data?.running ? t("cancel") : t("start")}
          </Button>
          {!data?.running && data?.canRetry && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refresh("retry")}
            >
              {t("retry")}
            </Button>
          )}
        </div>
        {error && <p role="alert">{t("unavailable")}</p>}
        {active && (
          <p role="status" className="break-words text-sm">
            {t("checking")} · {active.name}
          </p>
        )}
        {rows.length > 0 && (
          <button
            type="button"
            className="text-xs underline"
            aria-pressed={incoming}
            onClick={() => setIncoming((value) => !value)}
          >
            {t("incoming")} ({behind.length})
          </button>
        )}
        <ol className="max-h-[45vh] overflow-y-auto scrollbar-on-hover divide-y">
          {(incoming ? behind : rows).map((r) => (
            <li key={r.appId} className="py-2 break-all">
              <strong>{r.name}</strong> · {t(r.state)}
              <div className="text-xs">
                {r.owner}/{r.repo} · {r.branch}
              </div>
              <button
                className="mr-2 text-xs underline"
                type="button"
                disabled={!settings || data?.running}
                onClick={() =>
                  void updateSettings({
                    skipGithubStartupAppIds: excluded.includes(r.appId)
                      ? excluded.filter((id) => id !== r.appId)
                      : [...excluded, r.appId],
                  }).catch(() => setError(true))
                }
              >
                {excluded.includes(r.appId) ? t("include") : t("exclude")}
              </button>
              <button
                type="button"
                className="mr-2 text-xs underline"
                disabled={!!data?.running}
                onClick={() => void refresh("start", r.appId)}
              >
                {t("checkOne")}
              </button>
              <label className="block text-xs">
                <input
                  type="checkbox"
                  disabled={
                    !settings || data?.running || excluded.includes(r.appId)
                  }
                  checked={automatic.some(
                    (a) =>
                      a.appId === r.appId &&
                      a.owner === r.owner &&
                      a.repo === r.repo &&
                      a.branch === r.branch,
                  )}
                  onChange={(e) => {
                    const entries = automatic.filter(
                      (a) => a.appId !== r.appId,
                    );
                    if (e.target.checked) {
                      if (
                        !window.confirm(
                          t("approve") +
                            "\n" +
                            r.owner +
                            "/" +
                            r.repo +
                            " · " +
                            r.branch,
                        )
                      )
                        return;
                      entries.push({
                        appId: r.appId,
                        owner: r.owner,
                        repo: r.repo,
                        branch: r.branch,
                      });
                    }
                    void updateSettings({
                      githubStartupFastForwards: entries,
                    }).catch(() => setError(true));
                  }}
                />
                {t("automatic")}
              </label>
              {r.state === "behind" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => openApp(r.appId)}
                >
                  {t("open")}
                </Button>
              )}
              {r.checkedAt && (
                <div className="text-xs text-muted-foreground">
                  {t("last")} {new Date(r.checkedAt).toLocaleString()}
                </div>
              )}
            </li>
          ))}
        </ol>
      </PopoverContent>
    </Popover>
  );
}
