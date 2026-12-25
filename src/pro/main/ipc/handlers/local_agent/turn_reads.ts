import type { AgentContext } from "./tools/types";

// A new instance belongs to one main-process tool set. Nothing is serialized,
// sent to children or restored on restart. Only the exact read can repeat.
type Context = Pick<
  AgentContext,
  | "appId"
  | "chatId"
  | "appPath"
  | "subagentThreadId"
  | "subagentPersona"
  | "abortSignal"
>;
// Rotate a process-local marker without retaining turns, paths or arguments.
let generation = Symbol();
type Event = {
  at: number;
  event: "granted" | "expired" | "revoked-all" | "reused";
  tool: string;
  minutes: number;
};
const events: Event[] = [];
function record(item: Event) {
  events.unshift(item);
  events.length = Math.min(events.length, 50);
}
export function temporaryReadHistory() {
  return events.map((e) => ({ ...e }));
}
export function revokeTurnReads() {
  generation = Symbol();
  record({ at: Date.now(), event: "revoked-all", tool: "all", minutes: 0 });
}

export function createTurnReads(
  clock = () => performance.now(),
  wall = Date.now,
) {
  const entries = new Map<
    string,
    { start: number; at: number; generation: symbol; minutes: number }
  >();
  return (ctx: Context, tool: string, input: unknown) => {
    if (
      ctx.subagentThreadId ||
      ctx.subagentPersona ||
      !ctx.abortSignal ||
      ctx.abortSignal.aborted ||
      !ctx.appId ||
      !ctx.chatId ||
      !ctx.appPath ||
      !input ||
      typeof input !== "object"
    )
      return;
    const args = input as Record<string, unknown>;
    if (tool === "list_files") {
      if (
        Object.keys(args).some(
          (k) => !["recursive", "include_ignored", "directory"].includes(k),
        ) ||
        args.directory !== undefined ||
        (args.recursive !== undefined && args.recursive !== false) ||
        (args.include_ignored !== undefined && args.include_ignored !== false)
      )
        return;
    } else if (tool === "read_file") {
      if (
        Object.keys(args).length !== 1 ||
        typeof args.path !== "string" ||
        !["README.md", "CONTRIBUTING.md", "CHANGELOG.md"].includes(args.path)
      )
        return;
    } else return;
    const key = JSON.stringify([
      ctx.appId,
      ctx.chatId,
      ctx.appPath,
      tool,
      args.path ?? null,
    ]);
    const opened = generation;
    let requested = false;
    return {
      requested: () => requested,
      grant(minutes: 1 | 5 | 10 = 10) {
        requested = true;
        if (
          !ctx.abortSignal?.aborted &&
          opened === generation &&
          [1, 5, 10].includes(minutes)
        ) {
          entries.set(key, { start: clock(), at: wall(), generation, minutes });
          record({ at: Date.now(), event: "granted", tool, minutes });
        }
      },
      reuse() {
        const entry = entries.get(key);
        if (entry && entry.generation === generation)
          record({
            at: Date.now(),
            event: "reused",
            tool,
            minutes: entry.minutes,
          });
      },
      valid() {
        const entry = entries.get(key);
        if (!entry || entry.generation !== generation || opened !== generation)
          return false;
        const duration = entry.minutes * 60_000;
        const elapsed = clock() - entry.start;
        const age = wall() - entry.at;
        if (
          ctx.abortSignal?.aborted ||
          elapsed < 0 ||
          elapsed >= duration ||
          age < 0 ||
          age >= duration
        ) {
          record({
            at: Date.now(),
            event: "expired",
            tool,
            minutes: entry.minutes,
          });
          entries.delete(key);
          return false;
        }
        return true;
      },
    };
  };
}
