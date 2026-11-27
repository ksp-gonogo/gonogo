import type { FramedRun, PredictionRun } from "./types";

/**
 * `run` as a page that holds frames in place of samples is handed it: each
 * sample cut to a `MomentSample`, and a run flown with full samples given the
 * frames `build` makes of it whole.
 */
export function framedRun(
  run: PredictionRun,
  build: (run: PredictionRun) => readonly string[],
): FramedRun {
  const samples = run.samples.map((s) => ({
    t: s.t,
    body: s.body,
    flight: {
      altitudeAsl: s.flight.altitudeAsl,
      surfaceSpeed: s.flight.surfaceSpeed,
      orbitalSpeed: s.flight.orbitalSpeed,
    },
    orbit: { apoapsis: s.orbit.apoapsis, periapsis: s.orbit.periapsis },
  }));
  return {
    ...run,
    samples,
    ...(run.samples.length > 0 ? { frames: build(run) } : {}),
  };
}
