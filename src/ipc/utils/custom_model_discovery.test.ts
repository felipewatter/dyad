import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  language_models as models,
  language_model_providers as providers,
} from "@/db/schema";
import { createInMemoryTestDb, type TestDb } from "@/testing/test_db";
import {
  clearCustomCatalog,
  listCustomModels,
  refreshCustomModels,
  resolveCustomContext,
} from "./custom_model_discovery";

const h = vi.hoisted(() => ({ db: undefined as TestDb | undefined }));
vi.mock("@/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/main/settings", () => ({
  readSettings: () => ({
    providerSettings: { "custom::local": { apiKey: { value: "test-only" } } },
  }),
}));
vi.mock("./get_model_client", () => ({
  getProviderApiKeyForRequest: (key: string) => key,
}));
vi.mock("./read_env", () => ({ getEnvVar: vi.fn() }));

const providerId = "custom::local";
const base = "http://localhost:11434/team/v1";
let db: TestDb;
let requests: ReturnType<typeof vi.fn>;
const add = (apiName: string, manual?: number) =>
  Number(
    db
      .insert(models)
      .values({
        apiName,
        displayName: apiName,
        customProviderId: providerId,
        context_window: manual,
      })
      .run().lastInsertRowid,
  );
function fakeServer({
  window = 65536,
  ceiling = 262144,
  version = "0.12.0",
  loaded = true,
} = {}) {
  requests = vi.fn(async (url: string, options: RequestInit) => {
    if (url === base + "/models")
      return Response.json({
        data: [
          { id: "alpha" },
          { id: "beta" },
          { id: "manual" },
          { id: "other", max_model_len: 8192 },
        ],
      });
    if (url === base.replace("/v1", "/api/version"))
      return Response.json({ version });
    if (url === base.replace("/v1", "/api/ps"))
      return Response.json({
        models: loaded
          ? [
              { name: "alpha:latest", context_length: window },
              { model: "manual", context_length: 9000 },
            ]
          : [],
      });
    if (url === base.replace("/v1", "/api/show") && options.method === "POST")
      return Response.json({
        model_info: {
          "general.architecture": "llama",
          "llama.context_length": ceiling,
        },
      });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", requests);
}

beforeEach(() => {
  db = createInMemoryTestDb();
  h.db = db;
  db.insert(providers)
    .values({ id: providerId, name: "Local", api_base_url: base + "/" })
    .run();
  fakeServer();
});
afterEach(() => {
  clearCustomCatalog(providerId);
  vi.unstubAllGlobals();
  db.$client.close();
});

describe("custom provider context discovery", () => {
  it("uses one Ollama inspection for the default tag and its shorthand", async () => {
    add("alpha");
    add("alpha:latest");
    add("alpha:small");
    expect(await refreshCustomModels(providerId)).toEqual({
      detected: 2,
      unknown: 1,
    });
    expect(
      requests.mock.calls.filter(([url]) => url.endsWith("/show")),
    ).toHaveLength(1);
    expect(
      db.select().from(models).where(eq(models.apiName, "alpha:small")).get()
        ?.detected_context_window,
    ).toBeNull();
  });

  it("matches a saved shorthand to the running default tag", async () => {
    const id = add("alpha");
    requests.mockResolvedValueOnce(
      Response.json({ data: [{ id: "alpha:latest" }] }),
    );
    expect(await resolveCustomContext(providerId, id, "alpha")).toBe(65536);
  });

  it("does not infer tags for a generic compatible service", async () => {
    const id = add("alpha:latest");
    requests.mockResolvedValueOnce(
      Response.json({ data: [{ id: "alpha", max_model_len: 2048 }] }),
    );
    expect(
      await resolveCustomContext(providerId, id, "alpha:latest"),
    ).toBeUndefined();
  });

  it("matches only the running model, preserves direct limits and never forwards credentials to sibling paths", async () => {
    expect(await listCustomModels(providerId)).toEqual([
      { apiName: "alpha", displayName: "alpha", contextWindow: 65536 },
      { apiName: "beta", displayName: "beta", contextWindow: undefined },
      { apiName: "manual", displayName: "manual", contextWindow: 9000 },
      { apiName: "other", displayName: "other", contextWindow: 8192 },
    ]);
    expect(requests).toHaveBeenCalledTimes(3);
    expect(requests.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer test-only",
    );
    expect(requests.mock.calls.slice(1)).toEqual([
      [
        base.replace("/v1", "/api/version"),
        expect.objectContaining({ redirect: "error", credentials: "omit" }),
      ],
      [
        base.replace("/v1", "/api/ps"),
        expect.objectContaining({ redirect: "error", credentials: "omit" }),
      ],
    ]);
    expect(JSON.stringify(requests.mock.calls.slice(1))).not.toContain(
      "test-only",
    );
  });

  it.each([
    [65536, 262144, 65536],
    [65536, 32768, 32768],
    [65536, -1, 65536],
  ])(
    "bounds %i by the architecture's ceiling %i on first use only",
    async (window, ceiling, expected) => {
      fakeServer({ window, ceiling });
      const id = add("alpha");
      const get = () => resolveCustomContext(providerId, id, "alpha");
      expect(await Promise.all([get(), get()])).toEqual([expected, expected]);
      expect(await get()).toBe(expected);
      expect(requests).toHaveBeenCalledTimes(4);
      expect(requests.mock.calls[3][1].body).toBe(
        JSON.stringify({ model: "alpha" }),
      );
      expect(db.select().from(models).get()).toMatchObject({
        context_window: null,
        detected_context_window: expected,
      });
    },
  );

  it("does not use the architecture ceiling or another model's window for an unloaded model", async () => {
    const id = add("beta");
    expect(await resolveCustomContext(providerId, id, "beta")).toBeUndefined();
    expect(requests).toHaveBeenCalledTimes(3);
  });

  it("refreshes server values without adding or deleting models, changing manual limits or touching another provider", async () => {
    add("alpha");
    add("manual", 4096);
    add("missing");
    db.insert(providers)
      .values({
        id: "custom::other",
        name: "other",
        api_base_url: "http://localhost/v1",
      })
      .run();
    db.insert(models)
      .values({
        apiName: "alpha",
        displayName: "Alpha",
        customProviderId: "custom::other",
        detected_context_window: 9999,
      })
      .run();
    expect(await refreshCustomModels(providerId)).toEqual({
      detected: 1,
      unknown: 1,
    });
    fakeServer({ window: 16384 });
    await refreshCustomModels(providerId);
    const rows = db.select().from(models).orderBy(models.id).all();
    expect(
      rows.map((m) => [m.context_window, m.detected_context_window]),
    ).toEqual([
      [null, 16384],
      [4096, null],
      [null, null],
      [null, 9999],
    ]);
    fakeServer({ loaded: false });
    expect(await refreshCustomModels(providerId)).toEqual({
      detected: 0,
      unknown: 2,
    });
    expect(
      db.select().from(models).where(eq(models.apiName, "alpha")).get()
        ?.detected_context_window,
    ).toBeNull();
  });

  it("respects a manual override made during discovery", async () => {
    const id = add("alpha");
    const pending = resolveCustomContext(providerId, id, "alpha");
    db.update(models)
      .set({ context_window: 8192 })
      .where(eq(models.id, id))
      .run();
    expect(await pending).toBe(8192);
    expect(db.select().from(models).get()?.detected_context_window).toBeNull();
  });

  it("skips native probes for a direct limit and rejects a stale refresh", async () => {
    add("alpha");
    requests.mockResolvedValueOnce(
      Response.json({ data: [{ id: "alpha", max_model_len: 1234 }] }),
    );
    const pending = refreshCustomModels(providerId);
    clearCustomCatalog(providerId);
    await expect(pending).rejects.toThrow("changed");
    expect(requests).toHaveBeenCalledTimes(1);
    expect(db.select().from(models).get()?.detected_context_window).toBeNull();
  });

  it("keeps the model list usable if native metadata is unavailable or unrelated", async () => {
    fakeServer({ version: "unrelated" });
    expect(
      (await listCustomModels(providerId))[0].contextWindow,
    ).toBeUndefined();
    expect(requests).toHaveBeenCalledTimes(2);
    requests
      .mockResolvedValueOnce(Response.json({ data: [{ id: "alpha" }] }))
      .mockRejectedValueOnce(new Error("not available"));
    expect(await listCustomModels(providerId)).toEqual([
      { apiName: "alpha", displayName: "alpha", contextWindow: undefined },
    ]);
  });

  it("leaves detected values intact on a catalog failure and allows immediate manual retry", async () => {
    add("alpha");
    await refreshCustomModels(providerId);
    requests.mockRejectedValueOnce(new Error("offline"));
    await expect(refreshCustomModels(providerId)).rejects.toThrow();
    expect(db.select().from(models).get()?.detected_context_window).toBe(65536);
    await expect(refreshCustomModels(providerId)).resolves.toEqual({
      detected: 1,
      unknown: 0,
    });
  });

  it("applies the model ceiling on refresh and keeps the last limit when metadata is unavailable", async () => {
    add("alpha");
    fakeServer({ ceiling: 16384 });
    await refreshCustomModels(providerId);
    expect(db.select().from(models).get()?.detected_context_window).toBe(16384);
    fakeServer({ version: "unavailable" });
    expect(await refreshCustomModels(providerId)).toEqual({
      detected: 0,
      unknown: 1,
    });
    expect(db.select().from(models).get()?.detected_context_window).toBe(16384);
  });

  it("refreshes after expiry without repeatedly probing for each token count", async () => {
    const id = add("alpha");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      expect(await resolveCustomContext(providerId, id, "alpha")).toBe(65536);
      fakeServer({ window: 8192 });
      expect(await resolveCustomContext(providerId, id, "alpha")).toBe(65536);
      expect(requests).not.toHaveBeenCalled();
      clock.mockReturnValue(now + 61000);
      expect(await resolveCustomContext(providerId, id, "alpha")).toBe(8192);
    } finally {
      clock.mockRestore();
    }
  });
});
