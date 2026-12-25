import { app } from "electron";
import { join } from "node:path";
import { reviewBackups } from "../services/backup_review";
import { getSubscriptionAccount } from "../services/codex_subscription_account";
import { createTypedHandler } from "./base";
import { settingsContracts } from "../types/settings";
import {
  writeSettings,
  readEffectiveSettings,
  readSettings,
} from "../../main/settings";
import { validateProviderApiKey } from "../services/provider_api_key_validation_service";
import { clearSupabaseLogCacheWithoutCredentials } from "../../supabase_admin/supabase_edge_logs_service";
import {
  connectCodexSubscription,
  disconnectCodexSubscription,
  acknowledgeSubscriptionConnection,
} from "../services/codex_subscription_auth";

let reviewing: ReturnType<typeof reviewBackups> | undefined;
export function registerSettingsHandlers() {
  createTypedHandler(settingsContracts.reviewBackups, async () => {
    reviewing ??= reviewBackups(
      join(app.getPath("userData"), "backups"),
    ).finally(() => {
      reviewing = undefined;
    });
    return reviewing;
  });
  createTypedHandler(
    settingsContracts.acknowledgeSubscriptionConnection,
    async () => acknowledgeSubscriptionConnection(),
  );
  createTypedHandler(settingsContracts.getCodexSubscriptionStatus, async () =>
    getSubscriptionAccount(),
  );
  createTypedHandler(
    settingsContracts.connectCodexSubscription,
    async (_, options) =>
      connectCodexSubscription({ selectModel: options.selectModel }),
  );
  createTypedHandler(settingsContracts.disconnectCodexSubscription, async () =>
    disconnectCodexSubscription(),
  );
  // Note: Settings handlers intentionally use createTypedHandler without logging
  // to avoid logging sensitive data (API keys, tokens, etc.) from args/return values.

  createTypedHandler(settingsContracts.getUserSettings, async () => {
    return readEffectiveSettings();
  });

  createTypedHandler(settingsContracts.setUserSettings, async (_, settings) => {
    writeSettings(settings);
    // "Disconnect All" removes Supabase credentials through this generic
    // write, so logs fetched with them must be invalidated here too.
    clearSupabaseLogCacheWithoutCredentials(readSettings());
    return readEffectiveSettings();
  });

  createTypedHandler(
    settingsContracts.validateProviderApiKey,
    async (_, params) => {
      return validateProviderApiKey(params);
    },
  );
}
