import { DEFAULT_LOG_BUDGET, LogBudget } from "@ksp-gonogo/logger";
import { describe, expect, it } from "vitest";
import { RELAY_LOG_BUDGET } from "../axiomBudget.js";

const line = (message: string) => ({
  level: "info" as const,
  message,
  timestamp: "2026-01-01T00:00:00.000Z",
});

describe("RELAY_LOG_BUDGET", () => {
  it("keeps the browser per-minute window", () => {
    expect({ ...RELAY_LOG_BUDGET, ceiling: 0 }).toEqual({
      ...DEFAULT_LOG_BUDGET,
      ceiling: 0,
    });
  });

  it("keeps logging past the browser lifetime ceiling, one window at a time", () => {
    const budget = new LogBudget(RELAY_LOG_BUDGET);
    let passed = 0;
    for (let w = 0; w < 100; w++) {
      for (let i = 0; i < 100; i++) {
        passed += budget.admit(line(`w${w} l${i}`), w * 60_000).length;
      }
    }
    expect(passed).toBeGreaterThan(DEFAULT_LOG_BUDGET.ceiling);
  });

  it("still sheds a burst inside one window", () => {
    const budget = new LogBudget(RELAY_LOG_BUDGET);
    let passed = 0;
    for (let i = 0; i < 10_000; i++) {
      passed += budget.admit(line(`burst ${i}`), 0).length;
    }
    expect(passed).toBe(DEFAULT_LOG_BUDGET.linesPerWindow);
    const summary = budget.close(60_000);
    expect(summary[0].message).toMatch(/^dropped 9900 lines/);
  });

  it("the browser default still stops at its ceiling", () => {
    const budget = new LogBudget(DEFAULT_LOG_BUDGET);
    let passed = 0;
    for (let w = 0; w < 100; w++) {
      for (let i = 0; i < 100; i++) {
        passed += budget.admit(line(`w${w} l${i}`), w * 60_000).length;
      }
    }
    expect(passed).toBeLessThan(DEFAULT_LOG_BUDGET.ceiling + 100);
  });
});
