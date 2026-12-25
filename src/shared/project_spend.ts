import { z } from "zod";

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const label = z.string().min(1).max(256);
const rate = z.object({
  provider: label,
  model: label,
  // Millionths of one currency unit per million tokens.
  input: count.max(1e12),
  output: count.max(1e12),
});
const settings = z
  .object({
    currency: z.enum(["USD", "BRL"]),
    days: z.union([z.literal(1), z.literal(7), z.literal(30)]),
    limit: count.max(1e12),
    turnLimit: count.max(1e12).optional(),
    reserve: count.max(1e12),
    rates: z.array(rate).max(100),
  })
  .refine(
    (s) =>
      (!s.limit ||
        (s.reserve > 0 &&
          s.reserve <= s.limit &&
          s.rates.some((r) => r.input || r.output))) &&
      (!s.turnLimit || (s.turnLimit <= s.limit && s.turnLimit >= s.reserve)) &&
      new Set(s.rates.map((r) => JSON.stringify([r.provider, r.model])))
        .size === s.rates.length,
  );
const item = z.object({
  id: z.string().uuid(),
  at: count,
  chatId: count,
  turn: count.optional(),
  provider: label,
  model: label,
  connection: z.enum(["api-key", "pro", "subscription", "local", "unknown"]),
  purpose: z.enum(["chat", "agent", "subagent", "code", "history"]),
  input: count.optional(),
  output: count.optional(),
  read: count.optional(),
  write: count.optional(),
  status: z.enum(["pending", "unknown", "reported"]),
  reserve: count,
  cost: count.optional(),
  price: rate.optional(),
  version: count,
});
export const projectSpend = z.object({
  schema: z.literal(1),
  version: count,
  settings,
  entries: z.array(item).max(5000),
});
export const spendAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }),
  z.object({ action: z.literal("save"), version: count, settings }),
  z.object({ action: z.literal("erase"), version: count }),
]);
export type SpendBook = z.infer<typeof projectSpend>;
export type SpendSettings = z.infer<typeof settings>;
export type SpendItem = z.infer<typeof item>;
export type SpendAction = z.infer<typeof spendAction>;
export const dayMs = 86400000;
export function periodTotals(entries: SpendItem[], days: number, now: number) {
  let cost = 0,
    reserved = 0,
    unknown = 0;
  for (const e of entries) {
    if (e.at <= now - days * dayMs) continue;
    if (e.cost !== undefined) cost += e.cost;
    else {
      reserved += e.reserve;
      unknown++;
    }
  }
  return { cost, reserved, unknown };
}
export function money(micro: number) {
  return (
    Math.trunc(micro / 1e6) +
    "." +
    String(micro % 1e6)
      .padStart(6, "0")
      .replace(/0{1,4}$/, "")
  );
}
