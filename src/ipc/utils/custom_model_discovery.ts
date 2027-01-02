import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  language_models as models,
  language_model_providers as providers,
} from "@/db/schema";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import type { FetchedCustomProviderModel } from "@/ipc/types/language-model";
import { readSettings } from "@/main/settings";
import { fetchOpenAICompatibleModels } from "../handlers/fetch_openai_compatible_models";
import { getEnvVar } from "./read_env";
import { getProviderApiKeyForRequest } from "./get_model_client";

export function getCustomProvider(providerId: string) {
  // Custom discovery must work without the remote built-in catalog.
  const provider = db
    .select()
    .from(providers)
    .where(eq(providers.id, providerId))
    .get();
  if (!provider)
    throw new DyadError("Custom provider not found", DyadErrorKind.NotFound);
  return provider;
}

function validWindow(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

// Native Ollama metadata is optional. Keep the configured reverse-proxy
// prefix and never forward a /v1 credential to a sibling endpoint.
function nativeRoot(base: string) {
  const url = new URL(base);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !/\/v1\/*$/.test(url.pathname)
  )
    return;
  url.pathname = url.pathname.replace(/\/v1\/*$/, "/api/");
  return url.href;
}

async function metadata(url: string, model?: string) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(1500),
      redirect: "error",
      credentials: "omit",
      ...(model
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model }),
          }
        : {}),
    });
    if (response.ok) return await response.json();
  } catch {
    // OpenAI-compatible servers need not implement the native API.
  }
  return undefined;
}

function modelName(name: string) {
  return name.endsWith(":latest") ? name.slice(0, -7) : name;
}

async function loadCatalog(
  providerId: string,
  provider: ReturnType<typeof getCustomProvider>,
  interactive: boolean,
) {
  const apiKey = getProviderApiKeyForRequest(
    readSettings().providerSettings?.[providerId]?.apiKey?.value ||
      (provider.env_var_name ? getEnvVar(provider.env_var_name) : undefined),
    provider.name,
  );
  const list = await fetchOpenAICompatibleModels(
    provider.api_base_url,
    apiKey,
    interactive ? undefined : 2000,
  );
  const root = nativeRoot(provider.api_base_url);
  const running = new Map<string, number>();
  let hasRuntimeList = false;
  if (root && list.some((m) => !m.contextWindow)) {
    const version = await metadata(root + "version");
    if (
      typeof version?.version === "string" &&
      /^\d+\.\d+\.\d+/.test(version.version)
    ) {
      const status = await metadata(root + "ps");
      if (Array.isArray(status?.models)) {
        hasRuntimeList = true;
        for (const entry of status.models) {
          const name = entry?.name ?? entry?.model;
          if (typeof name !== "string" || !validWindow(entry.context_length))
            continue;
          const key = modelName(name);
          running.set(
            key,
            Math.min(running.get(key) ?? Infinity, entry.context_length),
          );
        }
      }
    }
  }
  // Another model on the same daemon may have a different runtime limit.
  const available = list.map((m) =>
    m.contextWindow
      ? m
      : { ...m, contextWindow: running.get(modelName(m.apiName)) },
  );
  const byName = new Map(list.map((m) => [m.apiName, m]));
  const details = new Map<string, Promise<number | undefined>>();
  async function inspect(model: FetchedCustomProviderModel) {
    if (model.contextWindow) return model.contextWindow;
    const limit = running.get(modelName(model.apiName));
    if (!limit || !root) return;
    const info = (await metadata(root + "show", model.apiName))?.model_info;
    const architecture = info?.["general.architecture"];
    const ceiling =
      typeof architecture === "string"
        ? info[architecture + ".context_length"]
        : undefined;
    return validWindow(ceiling) ? Math.min(limit, ceiling) : limit;
  }
  return {
    available,
    hasRuntimeList,
    limitFor(name: string) {
      // Only a running Ollama model establishes the default-tag alias.
      // A registry host may contain a port, so check just the final segment.
      let model = byName.get(name);
      if (!model && running.has(modelName(name))) {
        const base = modelName(name);
        if (!base.slice(base.lastIndexOf("/") + 1).includes(":"))
          model = byName.get(name === base ? base + ":latest" : base);
      }
      if (!model) return;
      let item = details.get(model.apiName);
      if (!item) {
        item = inspect(model);
        details.set(model.apiName, item);
      }
      return item;
    },
  };
}

type Entry = {
  url: string;
  expires: number;
  data: ReturnType<typeof loadCatalog>;
};
const cache = new Map<string, Entry>();
function catalog(providerId: string, refresh = false) {
  const provider = getCustomProvider(providerId);
  const current = cache.get(providerId);
  if (
    !refresh &&
    current &&
    current.url === provider.api_base_url &&
    current.expires > Date.now()
  )
    return current;
  const entry: Entry = {
    url: provider.api_base_url,
    expires: Date.now() + 60000,
    data: loadCatalog(providerId, provider, refresh),
  };
  cache.set(providerId, entry);
  // Don't repeat a failed request on each token-count update.
  void entry.data.catch(() => {
    entry.expires = Date.now() + 5000;
  });
  return entry;
}

export function clearCustomCatalog(providerId: string) {
  cache.delete(providerId);
}

export async function listCustomModels(providerId: string) {
  return (await catalog(providerId, true).data).available;
}

function saveLimit(
  providerId: string,
  id: number,
  apiName: string,
  limit: number | undefined,
) {
  db.update(models)
    .set({ detected_context_window: limit ?? null })
    .where(
      and(
        eq(models.id, id),
        eq(models.customProviderId, providerId),
        eq(models.apiName, apiName),
        isNull(models.context_window),
      ),
    )
    .run();
}

export async function resolveCustomContext(
  providerId: string,
  id: number,
  apiName: string,
) {
  const entry = catalog(providerId);
  const { limitFor, hasRuntimeList } = await entry.data;
  const value = await limitFor(apiName);
  const row = db.select().from(models).where(eq(models.id, id)).get();
  if (!row || row.apiName !== apiName || row.customProviderId !== providerId)
    return;
  if (row.context_window) return row.context_window;
  if (entry !== cache.get(providerId) || (!value && !hasRuntimeList))
    return row.detected_context_window ?? undefined;
  if (row.detected_context_window !== (value ?? null))
    saveLimit(providerId, id, apiName, value);
  return value;
}

export async function refreshCustomModels(providerId: string) {
  const entry = catalog(providerId, true);
  const { limitFor, hasRuntimeList } = await entry.data;
  const automaticRows = () =>
    db
      .select()
      .from(models)
      .where(
        and(
          eq(models.customProviderId, providerId),
          isNull(models.context_window),
        ),
      )
      .all();
  // Only inspect saved, running models on explicit refresh. Keep large
  // /show responses sequential and discard them after extracting the limit.
  const limits = new Map<string, number | undefined>();
  for (const row of automaticRows()) {
    if (entry !== cache.get(providerId)) break;
    limits.set(row.apiName, await limitFor(row.apiName));
  }
  if (entry !== cache.get(providerId))
    throw new DyadError(
      "The model list changed. Refresh again.",
      DyadErrorKind.Precondition,
    );
  return db.transaction(() => {
    let detected = 0;
    let unknown = 0;
    // A user can configure an override while the requests are in flight.
    for (const row of automaticRows()) {
      if (!limits.has(row.apiName)) continue;
      const limit = limits.get(row.apiName);
      if (limit) detected++;
      else unknown++;
      if (
        (limit || hasRuntimeList) &&
        row.detected_context_window !== (limit ?? null)
      )
        saveLimit(providerId, row.id, row.apiName, limit);
    }
    return { detected, unknown };
  });
}
