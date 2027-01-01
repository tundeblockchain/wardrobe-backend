/**
 * Request-wide shopping-links budget.
 *
 * Worst-case Lens (12s) + OpenAI (15s) + keyword SERP (8s) is 35s, which
 * exceeds the 29s Lambda / API Gateway ceiling. Cap the whole request at
 * 26s so a slow Lens still leaves time for the keyword path, or we skip
 * remaining steps and return the soft upstream warning instead of a 5xx.
 */
export const SHOPPING_LINKS_REQUEST_DEADLINE_MS = 26_000;
/** Leave a little for the Dynamo cache write and API Gateway response. */
export const SHOPPING_LINKS_DEADLINE_SAFETY_MS = 500;
/** Skip a vendor call when remaining time is too small to be useful. */
export const SHOPPING_LINKS_MIN_STEP_MS = 500;
/** ShoppingLinksFn timeout. Must stay above the request deadline. */
export const SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS = 29;

export interface ShoppingLinksBudget {
  remainingMs(): number;
  /**
   * Cap for the next vendor call, or `undefined` when the step should be
   * skipped because the request budget is exhausted.
   */
  timeoutFor(capMs: number): number | undefined;
}

export function createShoppingLinksBudget(options: {
  nowMs?: () => number;
  remainingTimeInMillis?: () => number;
  deadlineMs?: number;
  safetyMs?: number;
  minStepMs?: number;
}): ShoppingLinksBudget {
  const nowMs = options.nowMs ?? Date.now;
  const startedAt = nowMs();
  const safetyMs = options.safetyMs ?? SHOPPING_LINKS_DEADLINE_SAFETY_MS;
  const minStepMs = options.minStepMs ?? SHOPPING_LINKS_MIN_STEP_MS;
  const requestDeadline =
    options.deadlineMs ?? SHOPPING_LINKS_REQUEST_DEADLINE_MS;
  const lambdaRemaining = options.remainingTimeInMillis?.();
  const initialBudget = Math.min(
    requestDeadline,
    lambdaRemaining ?? requestDeadline,
  );
  const deadlineAt = startedAt + Math.max(0, initialBudget);

  function remainingMs(): number {
    const fromClock = deadlineAt - nowMs();
    const fromLambda = options.remainingTimeInMillis?.();
    if (fromLambda === undefined) {
      return fromClock;
    }
    return Math.min(fromClock, fromLambda);
  }

  return {
    remainingMs,
    timeoutFor(capMs: number): number | undefined {
      const remaining = remainingMs() - safetyMs;
      if (remaining < minStepMs) {
        return undefined;
      }
      return Math.min(capMs, remaining);
    },
  };
}
