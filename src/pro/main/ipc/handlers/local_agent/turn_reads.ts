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
const duration = 10 * 60_000;
export function createTurnReads(
  clock = () => performance.now(),
  wall = Date.now,
) {
  const entries = new Map<string, { start: number; at: number }>();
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
    return {
      grant() {
        if (!ctx.abortSignal?.aborted)
          entries.set(key, { start: clock(), at: wall() });
      },
      valid() {
        const entry = entries.get(key);
        if (!entry) return false;
        const elapsed = clock() - entry.start;
        const age = wall() - entry.at;
        if (
          ctx.abortSignal?.aborted ||
          elapsed < 0 ||
          elapsed >= duration ||
          age < 0 ||
          age >= duration
        ) {
          entries.delete(key);
          return false;
        }
        return true;
      },
    };
  };
}
