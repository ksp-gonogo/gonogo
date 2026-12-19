import { DEFAULT_LOG_BUDGET, type LogBudgetLimits } from "@ksp-gonogo/logger";

/**
 * What the relay's Axiom transport lets through. The per-minute window is the
 * browser default, which bounds the relay to 130 lines a minute (about 124 MB
 * a day). There is no lifetime ceiling: a relay runs for weeks, and a ceiling
 * sized for one page load would silence it for the rest of its life.
 */
export const RELAY_LOG_BUDGET: LogBudgetLimits = {
  ...DEFAULT_LOG_BUDGET,
  ceiling: Number.POSITIVE_INFINITY,
};
