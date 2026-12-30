// @vitest-environment node
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { language_model_providers, language_models } from "@/db/schema";
import { setupHandlerTestHarness } from "@/testing/handler_test_harness";
import { registerLanguageModelHandlers } from "./language_model_handlers";
import { getContextWindow } from "../utils/token_utils";
import { clearCustomCatalog } from "../utils/custom_model_discovery";
import type { FetchedCustomProviderModel } from "../types/language-model";

vi.mock("../shared/remote_language_model_catalog", () => ({
  getBuiltinLanguageModelCatalog: async () => ({
    providers: [],
    source: "test",
  }),
}));
vi.mock("../utils/get_model_client", () => ({
  getProviderApiKeyForRequest: () => undefined,
}));

it("imports an automatic limit, checks the active model on demand, and preserves an explicit edit through refresh", async () => {
  const providerId = "custom::context-test";
  const harness = setupHandlerTestHarness();
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    seen.push(path);
    response.setHeader("Content-Type", "application/json");
    switch (path) {
      case "/v1/models":
        return response.end(JSON.stringify({ data: [{ id: "demo" }] }));
      case "/api/version":
        return response.end(JSON.stringify({ version: "0.13.1" }));
      case "/api/ps":
        return response.end(
          JSON.stringify({
            models: [{ model: "demo", context_length: 65536 }],
          }),
        );
      case "/api/show":
        return response.end(
          JSON.stringify({
            model_info: {
              "general.architecture": "llama",
              "llama.context_length": 32768,
            },
          }),
        );
      default:
        response.writeHead(404);
        response.end();
    }
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No local test port");
    harness.db
      .insert(language_model_providers)
      .values({
        id: providerId,
        name: "Local",
        api_base_url: `http://127.0.0.1:${address.port}/v1`,
      })
      .run();
    registerLanguageModelHandlers();
    const models = await harness.invokeHandler<FetchedCustomProviderModel[]>(
      "fetch-custom-provider-models",
      { providerId },
    );
    expect(models[0].contextWindow).toBe(65536);
    expect(seen).toEqual(["/v1/models", "/api/version", "/api/ps"]);
    expect(
      await harness.invokeHandler("import-custom-provider-models", {
        providerId,
        models,
      }),
    ).toEqual({ added: 1, skipped: 0 });
    const row = harness.db.select().from(language_models).get()!;
    expect(row.context_window).toBeNull();
    const selected = {
      provider: providerId,
      name: "demo",
      customModelId: row.id,
    };
    expect(await getContextWindow(selected)).toBe(32768);
    expect(seen.filter((path) => path === "/api/show")).toHaveLength(1);
    await harness.invokeHandler("update-custom-language-model", {
      id: row.id,
      providerId,
      displayName: "Demo",
      apiName: "demo",
      contextWindow: 4096,
    });
    expect(
      await harness.invokeHandler("refresh-custom-provider-models", {
        providerId,
      }),
    ).toEqual({ detected: 0, unknown: 0 });
    expect(await getContextWindow(selected)).toBe(4096);
    expect(seen.filter((path) => path === "/api/show")).toHaveLength(1);
  } finally {
    clearCustomCatalog(providerId);
    server.closeAllConnections();
    server.close();
    harness.dispose();
  }
});
