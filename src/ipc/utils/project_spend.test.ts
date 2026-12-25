// @vitest-environment node
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { generateText, streamText } from "ai";
import { trackProjectSpend } from "./project_spend";
import { ProjectSpendStore } from "../services/project_spend";
import {
  dayMs,
  periodTotals,
  type SpendSettings,
} from "@/shared/project_spend";

const usage = {
  inputTokens: { total: 100, noCache: 70, cacheRead: 20, cacheWrite: 10 },
  outputTokens: { total: 50, text: 30, reasoning: 20 },
};
const finishReason = { unified: "stop" as const, raw: "stop" };
const rate = {
  provider: "provider",
  model: "model",
  input: 1000000,
  output: 2000000,
};
const selected = {
  provider: rate.provider,
  name: rate.model,
  connection: "api-key" as const,
};
const ctx = {
  appId: 1,
  chatId: 2,
  turn: 3,
  purpose: "chat" as const,
  provider: rate.provider,
  model: rate.model,
  connection: selected.connection,
};
const policy: SpendSettings = {
  currency: "BRL",
  days: 1,
  limit: 500,
  reserve: 300,
  rates: [rate],
};
let root: string, now: number, store: ProjectSpendStore;
const open = () =>
  new ProjectSpendStore(
    () => root,
    () => now,
  );
const read = () => store.handle(1, { action: "read" })!;
const enable = (settings = policy) =>
  store.handle(1, { action: "save", settings, version: 0 })!;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "usage-"));
  now = 100000;
  store = open();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw Error("no network");
    }),
  );
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});
it("does nothing without consent", () => {
  const m = new MockLanguageModelV3();
  expect(trackProjectSpend(m, selected, ctx, store)).toBe(m);
  expect(store.begin(ctx)).toBeUndefined();
  expect(read()).toBeNull();
});
it("reserves before parallel attempts and releases only the unused balance", async () => {
  enable();
  const starts = await Promise.allSettled(
    [ctx, { ...ctx, chatId: 7, purpose: "subagent" as const }].map(
      async (context) => store.begin(context),
    ),
  );
  expect(starts.map((s) => s.status)).toEqual(["fulfilled", "rejected"]);
  const id = read().entries[0].id;
  store = open();
  expect(() => store.begin(ctx)).toThrow(/budget/);
  store.finish(1, id, usage);
  store.finish(1, id);
  expect(read().entries[0]).toMatchObject({
    cost: 200,
    read: 20,
    write: 10,
    reserve: 0,
    status: "reported",
  });
  const second = store.begin(ctx)!;
  store.finish(1, second, usage);
  expect(() => store.begin(ctx)).toThrow();
  expect(store.begin({ ...ctx, appId: 2 })).toBeUndefined();
  now += dayMs;
  expect(store.begin(ctx)).toBeTruthy();
});
it.each(["local", "subscription", "pro", "unknown"] as const)(
  "keeps %s out of API-key budgets",
  (connection) => {
    enable();
    store.begin(ctx);
    const id = store.begin({ ...ctx, connection })!;
    store.finish(1, id, usage);
    expect(read().entries[1].cost).toBeUndefined();
  },
);
it("distinguishes an unpriced model from a free model", () => {
  enable({
    ...policy,
    rates: [rate, { ...rate, model: "free", input: 0, output: 0 }],
  });
  store.begin(ctx);
  for (const model of ["unpriced", "free"])
    store.finish(1, store.begin({ ...ctx, model })!, usage);
  expect(read().entries.map((e) => e.cost)).toEqual([undefined, undefined, 0]);
  expect(periodTotals(read().entries, 1, now)).toEqual({
    cost: 0,
    reserved: 300,
    unknown: 2,
  });
});
it("retains unknown holds after interrupted generation and prevents paid retry", async () => {
  enable();
  const generate = vi.fn(async () => {
    throw Error("interrupted");
  });
  const model = trackProjectSpend(
    new MockLanguageModelV3({ doGenerate: generate }),
    selected,
    ctx,
    store,
  );
  const run = () => generateText({ model, prompt: "private", maxRetries: 0 });
  await expect(run()).rejects.toThrow("interrupted");
  await expect(run()).rejects.toThrow(/budget/);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(read().entries[0]).toMatchObject({ reserve: 300, status: "unknown" });
  expect(read().entries[0].cost).toBeUndefined();
});
it("settles the first finish only without logging content or credentials", async () => {
  enable();
  const model = trackProjectSpend(
    new MockLanguageModelV3({
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      }),
    }),
    selected,
    ctx,
    store,
  );
  await streamText({
    model,
    prompt: "private source",
    headers: { authorization: "private key" },
  }).consumeStream();
  expect(read().entries.map((e) => e.cost)).toEqual([200]);
  expect(readFileSync(join(root, "1.json"), "utf8")).not.toContain("private");
});
it("holds unreported output, preserves past prices and rejects stale edits", () => {
  const first = enable();
  const id = store.begin(ctx)!;
  store.handle(1, {
    action: "save",
    version: first.version,
    settings: { ...policy, rates: [{ ...rate, input: 1 }] },
  });
  expect(() =>
    store.handle(1, { action: "erase", version: first.version }),
  ).toThrow();
  store.finish(1, id, usage);
  expect(read().entries[0].cost).toBe(200);
  store.finish(1, store.begin(ctx)!, {
    ...usage,
    outputTokens: { ...usage.outputTokens, total: undefined },
  });
  expect(read().entries[1].cost).toBeUndefined();
  expect(read().entries[1].reserve).toBe(300);
  now += 30 * dayMs;
  expect(read().entries).toEqual([]);
});
it("does not recreate erased history on late settlement", () => {
  const initial = enable();
  const id = store.begin(ctx)!;
  store.handle(1, { action: "erase", version: initial.version });
  store.finish(1, id, usage);
  expect(read()).toBeNull();
});
it("allows recording with the budget disabled and rounds fractional costs up once", () => {
  enable({
    ...policy,
    limit: 0,
    reserve: 0,
    rates: [{ ...rate, input: 1, output: 2 }],
  });
  for (let i = 0; i < 4; i++) store.finish(1, store.begin(ctx)!, usage);
  expect(read().entries.map((e) => e.cost)).toEqual([1, 1, 1, 1]);
});
it("rejects duplicate rates and mixed currencies", () => {
  expect(() => enable({ ...policy, rates: [rate, rate] })).toThrow();
  const initial = enable();
  expect(() =>
    store.handle(1, {
      action: "save",
      version: initial.version,
      settings: { ...policy, currency: "USD" },
    }),
  ).toThrow();
});

it("applies the smaller turn allowance to retries without blocking another chat", () => {
  enable({ ...policy, limit: 2000, turnLimit: 400 });
  store.finish(1, store.begin(ctx)!, usage);
  expect(() => store.begin(ctx)).toThrow(/budget/);
  expect(store.begin({ ...ctx, chatId: 22 })).toBeTruthy();
  expect(store.begin({ ...ctx, turn: 23 })).toBeTruthy();
});
it("keeps an interrupted stream reservation on cancellation", async () => {
  enable();
  const cancel = vi.fn();
  const m = trackProjectSpend(
    new MockLanguageModelV3({
      doStream: async () => ({ stream: new ReadableStream({ cancel }) }),
    }),
    selected,
    ctx,
    store,
  );
  if (typeof m === "string" || m.specificationVersion !== "v3") throw Error();
  const response = await m.doStream({ prompt: [] });
  await response.stream.cancel();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(read().entries[0]).toMatchObject({ status: "unknown", reserve: 300 });
  expect(() => store.begin(ctx)).toThrow(/budget/);
});
