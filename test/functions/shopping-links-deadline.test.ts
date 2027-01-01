import {
  SHOPPING_LINKS_DEADLINE_SAFETY_MS,
  SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS,
  SHOPPING_LINKS_MIN_STEP_MS,
  SHOPPING_LINKS_REQUEST_DEADLINE_MS,
  createShoppingLinksBudget,
} from '../../src/functions/shopping-links/deadline';
import { DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS } from '../../src/functions/shopping-links/lens';
import { DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS } from '../../src/functions/shopping-links/keywords';
import { DEFAULT_BRIGHT_DATA_TIMEOUT_MS } from '../../src/functions/shopping-links/serp';

describe('shopping-links request deadline', () => {
  it('caps each step at min(own cap, remaining minus safety)', () => {
    let now = 0;
    const budget = createShoppingLinksBudget({ nowMs: () => now });

    expect(budget.timeoutFor(DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS)).toBe(
      DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS,
    );

    now = DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS;
    const remaining = budget.remainingMs();
    expect(remaining).toBe(
      SHOPPING_LINKS_REQUEST_DEADLINE_MS - DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS,
    );
    expect(budget.timeoutFor(DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS)).toBe(
      remaining - SHOPPING_LINKS_DEADLINE_SAFETY_MS,
    );
    expect(budget.timeoutFor(DEFAULT_BRIGHT_DATA_TIMEOUT_MS)).toBe(
      DEFAULT_BRIGHT_DATA_TIMEOUT_MS,
    );
  });

  it('skips a step when remaining time is below the useful minimum', () => {
    const budget = createShoppingLinksBudget({
      nowMs: () => 0,
      remainingTimeInMillis: () =>
        SHOPPING_LINKS_DEADLINE_SAFETY_MS + SHOPPING_LINKS_MIN_STEP_MS - 1,
    });
    expect(budget.timeoutFor(DEFAULT_OPENAI_SHOPPING_TIMEOUT_MS)).toBeUndefined();
    expect(budget.timeoutFor(DEFAULT_BRIGHT_DATA_TIMEOUT_MS)).toBeUndefined();
  });

  it('derives the initial budget from Lambda remaining time when shorter', () => {
    const budget = createShoppingLinksBudget({
      nowMs: () => 1_000,
      remainingTimeInMillis: () => 10_000,
    });
    expect(budget.timeoutFor(DEFAULT_BRIGHT_DATA_LENS_TIMEOUT_MS)).toBe(
      10_000 - SHOPPING_LINKS_DEADLINE_SAFETY_MS,
    );
  });

  it('keeps the Lambda timeout above the request deadline', () => {
    expect(SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS * 1000).toBeGreaterThan(
      SHOPPING_LINKS_REQUEST_DEADLINE_MS,
    );
  });
});
