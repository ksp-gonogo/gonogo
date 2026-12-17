import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { Pilot, PilotState } from "./providers";
import { simulate } from "./simulate";
import { recordedCraft } from "./test/fixtures";

/** A pilot that holds the craft with the engines cut and notes what it is told of it at every step. */
function watcher(
  seen: PilotState[],
  attitude?: { heading: number; pitch: number },
): Pilot {
  return {
    id: "test.watcher",
    begin: () => ({
      reached: new Map(),
      covers: new Set(["hold"]),
      events: [],
      finished: false,
      error: undefined,
      step(state) {
        seen.push(state);
        return {
          throttle: attitude ? 1 : 0,
          ...(attitude && seen.length === 1 ? { stage: 1 } : {}),
          ...(attitude ? { attitude: { kind: "heading", ...attitude } } : {}),
        };
      },
    }),
  };
}

const fly = (pilot: Pilot, maxTime: number) =>
  simulate(
    {
      ...recordedCraft(),
      plan: {
        steps: [
          { id: "hold", kind: "wait", inputs: { duration: value("s", 1e6) } },
        ],
      },
    },
    { aero: stockAero, pilot, maxTime },
  );

describe("what a pilot is told of a craft held on the pad with its nose straight up", () => {
  it("has the same heading at every step, not the rounding left along the horizon", async () => {
    const seen: PilotState[] = [];
    await fly(watcher(seen), 60);
    expect(seen.length).toBeGreaterThan(2_000);
    expect(seen.every((s) => s.pitch > 89.9999)).toBe(true);
    const headings = seen.map((s) => s.heading);
    expect(Math.max(...headings) - Math.min(...headings)).toBeLessThan(1e-6);
  });

  it("comes with no time to the apoapsis the held craft stands at, at every step", async () => {
    const seen: PilotState[] = [];
    await fly(watcher(seen), 60);
    expect(seen.length).toBeGreaterThan(2_000);
    expect(seen.every((s) => s.timeToApoapsis === 0)).toBe(true);
  });

  it("has the heading the nose points along once the craft is tipped off the vertical", async () => {
    const seen: PilotState[] = [];
    /* The air turns the craft over from 22 s. */
    await fly(watcher(seen, { heading: 90, pitch: 60 }), 20);
    const tipped = seen.filter((s) => s.pitch < 80 && s.pitch > 50);
    expect(tipped.length).toBeGreaterThan(10);
    for (const s of tipped) expect(Math.abs(s.heading - 90)).toBeLessThan(10);
  });
});
