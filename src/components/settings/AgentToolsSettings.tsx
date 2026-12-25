import { ipc } from "@/ipc/types";
import { useSettings } from "@/hooks/useSettings";
import React, { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import {
  useAgentTools,
  type AgentToolName,
  type AgentTool,
} from "@/hooks/useAgentTools";
import { Loader2, ChevronRight } from "lucide-react";
import { AgentToolConsent } from "@/lib/schemas";
import { useTranslation } from "react-i18next";

export function AgentToolsSettings() {
  const { tools, isLoading, setConsent } = useAgentTools();
  const { t } = useTranslation("settings");
  const { settings, refreshSettings } = useSettings();
  const [revoke, setRevoke] = useState<"idle" | "busy" | "done" | "failed">(
    "idle",
  );
  async function endTemporary() {
    setRevoke("busy");
    try {
      await ipc.agent.revokeTemporaryReads();
      setTemporary(undefined);
      setRevoke("done");
    } catch {
      setRevoke("failed");
    }
  }
  const [temporary, setTemporary] = useState<Awaited<
    ReturnType<typeof ipc.agent.temporaryReadHistory>
  > | null>();
  const history = settings?.agentConsentHistory ?? [];
  const [search, setSearch] = useState("");
  const visible = history.filter((item) =>
    item.tool.includes(search.trim().toLowerCase()),
  );
  const label = (value: AgentToolConsent | null) => {
    switch (value) {
      case "always":
        return t("agentPermissions.alwaysAllow");
      case "never":
        return t("agentPermissions.neverAllow");
      case "ask":
        return t("agentPermissions.ask");
      case null:
        return t("consentHistory.default");
    }
  };
  const [showAutoApproved, setShowAutoApproved] = useState(false);

  const handleConsentChange = (
    toolName: AgentToolName,
    consent: AgentToolConsent,
  ) => {
    setConsent({ toolName, consent });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const autoApprovedTools =
    tools?.filter((t: AgentTool) => t.isAllowedByDefault) || [];
  const requiresApprovalTools =
    tools?.filter((t: AgentTool) => !t.isAllowedByDefault) || [];

  return (
    <div className="space-y-6">
      <div className="text-sm">
        <button
          type="button"
          className="underline"
          onClick={() =>
            void ipc.agent
              .temporaryReadHistory()
              .then(setTemporary, () => setTemporary(null))
          }
        >
          Refresh temporary read history
        </button>
        {temporary === null && <p role="alert">History unavailable</p>}
        {temporary && (
          <>
            <p>
              Last 50 events in this session. Expiry is recorded when checked.
              This history does not show current access.
            </p>
            <ol className="max-h-40 overflow-y-auto scrollbar-on-hover">
              {temporary.map((e, i) => (
                <li key={i}>
                  {new Date(e.at).toLocaleString()} · {e.tool} · {e.event}{" "}
                  {e.minutes > 0 && e.minutes + " min"}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {t("agentPermissions.description")}
      </p>

      <div className="text-sm space-y-1">
        <button
          type="button"
          disabled={revoke === "busy"}
          className="rounded border px-3 py-2"
          onClick={() => void endTemporary()}
        >
          {t("consentHistory.endReads")}
        </button>
        <p className="text-muted-foreground">{t("consentHistory.endHelp")}</p>
        {revoke === "done" && <p role="status">{t("consentHistory.ended")}</p>}
        {revoke === "failed" && (
          <p role="alert">{t("consentHistory.endError")}</p>
        )}
      </div>
      <details
        className="text-sm"
        onToggle={(event) => {
          if (event.currentTarget.open) void refreshSettings();
        }}
      >
        <summary className="cursor-pointer font-medium">
          {t("consentHistory.title")}
        </summary>
        <p className="my-2 text-muted-foreground">{t("consentHistory.help")}</p>
        <label className="block my-2">
          {t("consentHistory.filter")}{" "}
          <input
            type="search"
            className="border rounded p-1"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {visible.length === 0 ? (
          <p>{t("consentHistory.empty")}</p>
        ) : (
          <ol className="max-h-60 overflow-y-auto divide-y">
            {[...visible]
              .reverse()
              .map(({ tool, timestamp, from, to, source }, index) => (
                <li key={index} className="py-1 break-words">
                  <time
                    dateTime={new Date(timestamp).toISOString()}
                    className="block text-xs text-muted-foreground"
                  >
                    {new Date(timestamp).toLocaleString()}
                  </time>
                  <span className="text-xs">
                    {source === "approval"
                      ? t("consentHistory.approval")
                      : source === "settings"
                        ? t("consentHistory.settings")
                        : t("consentHistory.unknown")}
                  </span>
                  {" · "}
                  <code>{tool}</code> · {label(from)} → {label(to)}
                </li>
              ))}
          </ol>
        )}
      </details>
      {/* Requires approval tools */}
      <div className="space-y-2">
        {requiresApprovalTools.map((tool: AgentTool) => (
          <ToolConsentRow
            key={tool.name}
            name={tool.name}
            description={tool.description}
            consent={tool.consent}
            onConsentChange={(consent) =>
              handleConsentChange(tool.name as AgentToolName, consent)
            }
          />
        ))}
      </div>

      {/* Auto-approved tools (collapsed by default) */}
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setShowAutoApproved(!showAutoApproved)}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ChevronRight
            className={`size-4 transition-transform ${showAutoApproved ? "rotate-90" : ""}`}
          />
          <span>
            {t("agentPermissions.defaultAllowedTools", {
              count: autoApprovedTools.length,
            })}
          </span>
        </button>
        {showAutoApproved && (
          <div className="space-y-2 pl-6">
            {autoApprovedTools.map((tool: AgentTool) => (
              <ToolConsentRow
                key={tool.name}
                name={tool.name}
                description={tool.description}
                consent={tool.consent}
                onConsentChange={(consent) =>
                  handleConsentChange(tool.name as AgentToolName, consent)
                }
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ToolConsentRow({
  name,
  description,
  consent,
  onConsentChange,
}: {
  name: string;
  description: string;
  consent: AgentToolConsent;
  onConsentChange: (consent: AgentToolConsent) => void;
}) {
  const { t } = useTranslation("settings");
  return (
    <div className="border rounded p-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-sm">{name}</div>
          <div className="text-xs text-muted-foreground truncate">
            {description?.slice(0, 100)} {description?.length > 100 && "..."}
          </div>
        </div>
        <Select
          value={consent}
          onValueChange={(v) => onConsentChange(v as AgentToolConsent)}
        >
          <SelectTrigger className="w-[140px] h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ask">{t("agentPermissions.ask")}</SelectItem>
            <SelectItem value="always">
              {t("agentPermissions.alwaysAllow")}
            </SelectItem>
            <SelectItem value="never">
              {t("agentPermissions.neverAllow")}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
