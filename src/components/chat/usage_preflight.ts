type WindowDays = 1 | 7 | 30;
export const warningKey = (id: number, days: number) =>
  "dyad:thread-warning:v1:" + id + ":" + days;
export function readLimits(id: number) {
  const limits: { days: WindowDays; limit: number }[] = [];
  for (const days of [1, 7, 30] as const) {
    const key = warningKey(id, days);
    if (localStorage.getItem(key + ":ask") !== "1") continue;
    const raw = localStorage.getItem(key);
    if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      throw Error("Unknown limit");
    limits.push({ days, limit: Number(raw) });
  }
  return limits;
}
export async function projectWarnings(
  limits: ReturnType<typeof readLimits>,
  load: (
    days: WindowDays,
  ) => Promise<{ input: number; output: number; missing: number }[]>,
) {
  const warnings: string[] = [];
  for (const { days, limit } of limits) {
    try {
      const rows = await load(days);
      const total = rows.reduce((sum, row) => sum + row.input + row.output, 0);
      if (total >= limit)
        warnings.push(
          days + "d: " + total + " of " + limit + " recorded subagent tokens.",
        );
      else if (
        !Number.isSafeInteger(total) ||
        rows.some((row) => row.missing > 0)
      )
        warnings.push(days + "d: Incomplete usage.");
    } catch {
      warnings.push(days + "d: Usage unavailable.");
    }
  }
  return warnings;
}
