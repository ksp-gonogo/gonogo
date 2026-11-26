import { afterEach, beforeEach, vi } from "vitest";

/**
 * Makes every read of the performance clock a minute later than the one
 * before, so the least gap the orbit state table keeps between asks for new
 * curves has always passed and no retry timer is left to fire after a test
 * body returns.
 */
export function skipOrbitStatesGap(): void {
  let spy: ReturnType<typeof vi.spyOn> | undefined;
  let wallMs = 0;
  beforeEach(() => {
    spy = vi.spyOn(performance, "now").mockImplementation(() => {
      wallMs += 60_000;
      return wallMs;
    });
  });
  afterEach(() => {
    spy?.mockRestore();
    spy = undefined;
  });
}
