import { randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { getUserDataPath } from "@/paths/paths";
import { DyadError, DyadErrorKind } from "@/errors/dyad_error";
import {
  projectSpend,
  spendAction,
  periodTotals,
  dayMs,
  type SpendBook,
  type SpendAction,
  type SpendItem,
} from "@/shared/project_spend";
import type { LanguageModelV3Usage } from "@ai-sdk/provider";

export type SpendContext = Pick<
  SpendItem,
  "chatId" | "turn" | "provider" | "model" | "connection" | "purpose"
> & { appId: number };
function pause(): never {
  throw new DyadError(
    "Review the project's AI budget and reserved amounts before continuing.",
    DyadErrorKind.Precondition,
  );
}
function estimate(entry: SpendItem) {
  const { input, output, price } = entry;
  if (!price || input === undefined || output === undefined) return;
  // Cache counters are subsets of total input. Price the entire input at the
  // configured standard rate once, rounding up to a millionth per request.
  const sum =
    BigInt(input) * BigInt(price.input) + BigInt(output) * BigInt(price.output);
  const value = Number((sum + 999999n) / 1000000n);
  if (!Number.isSafeInteger(value) || value > 1e12) return;
  return value;
}

// All windows call into this single Electron main process. No await between
// reading the balance, admitting a request and durably recording its hold.
export class ProjectSpendStore {
  constructor(
    private root: () => string,
    private now: () => number = Date.now,
  ) {}
  private path(appId: number) {
    if (!Number.isSafeInteger(appId) || appId < 1) pause();
    return join(this.root(), appId + ".json");
  }
  private save(appId: number, book: SpendBook) {
    const dest = this.path(appId);
    mkdirSync(this.root(), { recursive: true, mode: 0o700 });
    const temp = dest + "." + randomUUID();
    const data = JSON.stringify(projectSpend.parse(book));
    try {
      writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, dest);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
  private read(appId: number) {
    const file = this.path(appId);
    if (!existsSync(file)) return null;
    const book = projectSpend.parse(JSON.parse(readFileSync(file, "utf8")));
    const cutoff = this.now() - 30 * dayMs;
    if (book.entries.some((e) => e.at <= cutoff)) {
      book.entries = book.entries.filter((e) => e.at > cutoff);
      this.save(appId, book);
    }
    return book;
  }
  handle(appId: number, raw: SpendAction): SpendBook | null {
    const action = spendAction.parse(raw);
    const current = this.read(appId);
    if (action.action === "read") return current;
    if (action.version !== (current?.version ?? 0)) pause();
    if (action.action === "erase") {
      if (current) unlinkSync(this.path(appId));
      return null;
    }
    if (current && current.settings.currency !== action.settings.currency)
      pause();
    const next: SpendBook = {
      schema: 1,
      settings: action.settings,
      version: Math.max(this.now(), action.version + 1),
      entries: current?.entries ?? [],
    };
    this.save(appId, next);
    return next;
  }
  enabled(appId: number) {
    return existsSync(this.path(appId));
  }
  begin(ctx: SpendContext) {
    const { appId, chatId, turn, provider, model, connection, purpose } = ctx;
    const book = this.read(appId);
    if (!book) return;
    const { rates, limit, days, reserve, turnLimit } = book.settings;
    const price =
      connection === "api-key"
        ? rates.find((r) => r.provider === provider && r.model === model)
        : undefined;
    const paid = price && (price.input > 0 || price.output > 0);
    const at = this.now();
    if (book.entries.length >= 5000) {
      if (paid && limit) pause();
      return;
    }
    if (paid && limit) {
      if (turnLimit && turn !== undefined) {
        const sameTurn = book.entries.filter(
          (e) => e.chatId === chatId && e.turn === turn,
        );
        const current = periodTotals(sameTurn, 30, at);
        if (current.cost + current.reserved + reserve > turnLimit) pause();
      }
      const totals = periodTotals(book.entries, days, at);
      if (
        totals.cost + totals.reserved + reserve > limit ||
        book.entries.some(
          (e) =>
            e.at > at - dayMs * days &&
            e.price &&
            (e.price.input || e.price.output) &&
            e.cost === undefined &&
            !e.reserve,
        )
      )
        pause();
    }
    const entry: SpendItem = {
      id: randomUUID(),
      at,
      chatId,
      turn,
      provider,
      model,
      connection,
      purpose,
      status: "pending",
      price,
      version: book.version,
      reserve: paid ? reserve : 0,
    };
    book.entries.push(entry);
    this.save(appId, book);
    return entry.id;
  }
  finish(appId: number, id: string, usage?: LanguageModelV3Usage) {
    const book = this.read(appId);
    const entry = book?.entries.find((e) => e.id === id);
    if (!book || !entry || entry.status !== "pending") return;
    const valid = (n?: number) =>
      n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    entry.input = valid(usage?.inputTokens?.total);
    entry.output = valid(usage?.outputTokens?.total);
    entry.read = valid(usage?.inputTokens?.cacheRead);
    entry.write = valid(usage?.inputTokens?.cacheWrite);
    entry.status =
      entry.input === undefined || entry.output === undefined
        ? "unknown"
        : "reported";
    entry.cost = estimate(entry);
    if (entry.cost !== undefined) entry.reserve = 0;
    this.save(appId, book);
  }
}
export const spending = new ProjectSpendStore(() =>
  join(getUserDataPath(), "local-ai-spending"),
);
