import { logger } from "@ksp-gonogo/logger";
import type { Layout } from "react-grid-layout";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLIP_LIMIT,
  FLIP_QUIET_MS,
  FLIP_WINDOW_MS,
  LayoutFlipGuard,
} from "./gridReports";

const at = (x: number): Layout => [{ i: "a", x, y: 0, w: 4, h: 4 }];
const LEFT = at(0);
const RIGHT = at(8);

describe("LayoutFlipGuard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    logger.setEnabled(false);
  });

  it("passes a run of different layouts, however quick", () => {
    const guard = new LayoutFlipGuard();
    for (let x = 0; x < 20; x++) expect(guard.accept(at(x), x)).toBe(true);
  });

  it("holds a layout that flips between two more than the limit inside the window, and warns once", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // The logger is off under test, and an entry is only buffered while it is on.
    logger.setEnabled(true);
    const flipWarnings = () =>
      logger
        .getBuffer()
        .filter(
          (e) => e.level === "warn" && e.message.includes("kept flipping"),
        ).length;
    const before = flipWarnings();
    const guard = new LayoutFlipGuard();
    const step = Math.floor(FLIP_WINDOW_MS / (FLIP_LIMIT + 4));
    const taken: boolean[] = [];
    for (let n = 0; n < FLIP_LIMIT + 6; n++) {
      taken.push(guard.accept(n % 2 === 0 ? LEFT : RIGHT, n * step));
    }
    // The first two reports are new layouts; each one after them is a flip.
    expect(taken.slice(0, FLIP_LIMIT + 2)).toEqual(
      new Array(FLIP_LIMIT + 2).fill(true),
    );
    expect(taken.slice(FLIP_LIMIT + 2)).toEqual([false, false, false, false]);
    expect(flipWarnings() - before).toBe(1);
  });

  it("passes flips slower than the window", () => {
    const guard = new LayoutFlipGuard();
    for (let n = 0; n < 12; n++) {
      expect(guard.accept(n % 2 === 0 ? LEFT : RIGHT, n * FLIP_WINDOW_MS)).toBe(
        true,
      );
    }
  });

  it("takes reports again once the flipping has stopped for the quiet time", () => {
    const guard = new LayoutFlipGuard();
    let now = 0;
    for (let n = 0; n < FLIP_LIMIT + 3; n++) {
      guard.accept(n % 2 === 0 ? LEFT : RIGHT, now);
      now += 10;
    }
    expect(guard.accept(LEFT, now)).toBe(false);
    expect(guard.accept(RIGHT, now + FLIP_QUIET_MS)).toBe(true);
  });
});
