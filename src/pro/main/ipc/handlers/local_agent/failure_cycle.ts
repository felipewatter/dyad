import { createHash } from "node:crypto";
import { stripDynamic } from "./tools/test_failure_signature";

// Never treat a period of silence, exploratory reads, a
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

// Stable key ordering prevents a reordered JSON object from hiding the
// same retry. Array order, literal strings and scalar types remain significant.
function canonicalInput(value: unknown, depth = 0): unknown {
  if (depth > 24) throw Error("Deep input");
  if (Array.isArray(value))
    return value.map((item) => canonicalInput(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(fields)
        .sort()
        .map((k) => [k, canonicalInput(fields[k], depth + 1)]),
    );
  }
  return value;
}
export function createFailureCycleMonitor() {
  const recent: string[] = [];
  let warned = false;
  let expected: string[] = [];
  let afterWarning = 0;
  function reset() {
    warned = false;
    recent.length = 0;
    expected = [];
    afterWarning = 0;
  }
  return (content: unknown) => {
    if (!Array.isArray(content)) return false;
    let pause = false;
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
        reset();
        pause = false;
        continue;
      }
      let args: string;
      try {
        args = JSON.stringify(part.input ?? null);
        if (!args || args.length > 8192) {
          reset();
          pause = false;
          continue;
        }
        args = JSON.stringify(canonicalInput(JSON.parse(args)));
      } catch {
        reset();
        pause = false;
        continue;
      }
      const signature = createHash("sha256")
        .update(tool)
        .update("\0")
        .update(args)
        .update("\0")
        .update(stripDynamic(message.slice(0, 4096)))
        .digest("hex");
      if (warned) {
        if (
          !expected.length ||
          expected[afterWarning % expected.length] !== signature
        ) {
          reset();
          pause = false;
          // The different attempt can start a new, independent cycle.
        } else {
          if (++afterWarning >= expected.length) pause = true;
          continue;
        }
      }
      recent.push(signature);
      if (recent.length > 12) recent.shift();
    }
    if (warned) return pause ? "pause" : false;
    for (const period of [1, 2, 3, 4]) {
      const tail = recent.slice(-3 * period);
      if (
        tail.length === 3 * period &&
        tail.every((item, i) => item === tail[i % period])
      ) {
        warned = true;
        expected = tail.slice(0, period);
        return "warn";
      }
    }
    return false;
  };
}

// Account for completed steps even on attempts whose result is discarded.
// Mandatory explorer synthesis still needs one closing step for its response.
export function turnSteps(limit: number) {
  let spent = 0;
  return {
    remaining: () => Math.max(0, limit - spent),
    begin() {
      let observed = 0;
      return {
        step() {
          spent++;
          observed++;
        },
        reconcile(count: number) {
          if (Number.isSafeInteger(count) && count > observed) {
            spent += count - observed;
            observed = count;
          }
        },
      };
    },
  };
}

// Independent for each child run. Only a fresh root instruction or a
// genuinely different result should reset the escalation.
export function childFailureGuard() {
  let monitor = createFailureCycleMonitor();
  let warning = false;
  let paused = false;
  return {
    observe(content: unknown) {
      if (paused) return;
      const result = monitor(content);
      if (result === "warn") warning = true;
      if (result === "pause") paused = true;
    },
    guidance(hasNewAssignment: boolean) {
      if (paused) return [];
      if (hasNewAssignment) {
        warning = false;
        monitor = createFailureCycleMonitor();
      }
      if (!warning) return [];
      warning = false;
      return [
        cycleWarning +
          " If the problem persists, report what is blocked and stop.",
      ];
    },
    paused: () => paused,
  };
}
