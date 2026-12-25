import { createHash } from "node:crypto";
import { stripDynamic } from "./tools/test_failure_signature";

// Advisory only. Never treat a period of silence, exploratory reads, a
// provider retry or an unrecognized tool as evidence of a failed edit loop.
const observed = new Set([
  "run_build",
  "run_tests",
  "write_file",
  "search_replace",
  "rename_file",
  "delete_file",
  "copy_file",
]);
const reads = new Set(["read_file", "list_files", "code_search"]);
export const cycleWarning =
  "The same tool failures repeated. Review the last error and try a different approach before retrying.";

export function createFailureCycleMonitor() {
  const recent: string[] = [];
  let warned = false;
  return (content: unknown) => {
    if (warned || !Array.isArray(content)) return false;
    for (const part of content) {
      if (!part || (part.type !== "tool-error" && part.type !== "tool-result"))
        continue;
      const tool = part.toolName;
      if (reads.has(tool)) continue;
      const failure =
        part.type === "tool-error"
          ? part.error
          : typeof part.output === "string" && part.output.startsWith("Error:")
            ? part.output
            : null;
      const message = failure instanceof Error ? failure.message : failure;
      if (
        !observed.has(tool) ||
        typeof message !== "string" ||
        !message.trim() ||
        /timeout|timed out|aborted|cancelled|rate limit|ECONN|network|permission denied/i.test(
          message.slice(0, 4096),
        )
      ) {
        recent.length = 0;
        continue;
      }
      let args: string;
      try {
        args = JSON.stringify(part.input ?? null);
        if (!args || args.length > 8192) {
          recent.length = 0;
          continue;
        }
      } catch {
        recent.length = 0;
        continue;
      }
      const signature = createHash("sha256")
        .update(tool)
        .update("\0")
        .update(args)
        .update("\0")
        .update(stripDynamic(message.slice(0, 4096)))
        .digest("hex");
      recent.push(signature);
      if (recent.length > 9) recent.shift();
    }
    for (const period of [1, 2, 3]) {
      const tail = recent.slice(-3 * period);
      if (
        tail.length === 3 * period &&
        tail.every((item, i) => item === tail[i % period])
      ) {
        warned = true;
        return true;
      }
    }
    return false;
  };
}
