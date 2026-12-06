// When a naira price alert fires (SABI_PLAN.md ISSUE-15). Pure functions, unit tested.

export type AlertDirection = "above" | "below";

/** The direction is fixed when the alert is made: a target above today's price waits for a rise. */
export function directionFor(targetNgn: number, priceNgn: number): AlertDirection {
  return targetNgn > priceNgn ? "above" : "below";
}

/** True once the price has reached the target in the alert's direction. */
export function hasCrossed(
  direction: AlertDirection,
  targetNgn: number,
  priceNgn: number,
): boolean {
  if (!Number.isFinite(priceNgn) || priceNgn <= 0) return false;
  return direction === "above" ? priceNgn >= targetNgn : priceNgn <= targetNgn;
}

export type TargetProblem = "bad_target" | "too_far" | "at_price";

/**
 * A target must be a positive number within 100× either way of today's price, and not (almost)
 * today's price itself, which would fire at once.
 */
export function targetProblem(targetNgn: number, priceNgn: number): TargetProblem | null {
  if (!Number.isFinite(targetNgn) || targetNgn <= 0) return "bad_target";
  if (targetNgn > priceNgn * 100 || targetNgn < priceNgn / 100) return "too_far";
  if (Math.abs(targetNgn - priceNgn) / priceNgn < 0.001) return "at_price";
  return null;
}
