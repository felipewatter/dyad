// A planning fallback, not a limit advertised by the provider.
export const DEFAULT_CONTEXT_WINDOW = 128_000;

export function contextWindowAssumption() {
  return `Dyad assumes ${DEFAULT_CONTEXT_WINDOW.toLocaleString()} tokens`;
}

export function parseContextWindow(input: string) {
  if (!input) return undefined;
  const tokens = Number(input);
  if (!Number.isSafeInteger(tokens) || tokens <= 0) {
    throw new Error("Context Window must be a positive whole number");
  }
  return tokens;
}
