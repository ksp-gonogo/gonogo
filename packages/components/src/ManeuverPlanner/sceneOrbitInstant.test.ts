import { describe, expect, it } from "vitest";

/**
 * With no live run to carry them, an orbit's apsis countdowns are known only
 * at the instant the sample was observed, and without them the planner cannot
 * plan and shows "Awaiting orbit telemetry". The render harness flies no live
 * run, so a scene that means to show a current orbit has its `vessel.orbit`
 * observed at the scene's own pinned instant. A scene staged as held
 * (`stopsArriving`) is the one meant to show the awaiting state.
 */

const FIXTURES = import.meta.glob<{ default: SceneShape }>(
  "./__fixtures__/*.json",
  { eager: true },
);

interface SceneShape {
  _stream?: {
    pinnedUt?: number;
    stopsArriving?: boolean;
    emits?: Array<{ channel?: string; meta?: { validAt?: number } }>;
  };
}

const scenes = Object.entries(FIXTURES).map(
  ([path, mod]) => [path, mod.default] as const,
);

describe("maneuver planner scenes observe their orbit at the scene's instant", () => {
  it("finds the scenes", () => {
    expect(scenes.length).toBeGreaterThan(10);
  });

  it.each(
    scenes.filter(([, scene]) => scene._stream?.stopsArriving !== true),
  )("%s", (_path, scene) => {
    const orbits = (scene._stream?.emits ?? []).filter(
      (e) => e.channel === "vessel.orbit",
    );
    expect(orbits.length).toBeGreaterThan(0);
    for (const orbit of orbits) {
      expect(orbit.meta?.validAt).toBe(scene._stream?.pinnedUt);
    }
  });

  it("keeps one held scene for the awaiting state", () => {
    expect(
      scenes.filter(([, scene]) => scene._stream?.stopsArriving === true),
    ).toHaveLength(1);
  });
});
