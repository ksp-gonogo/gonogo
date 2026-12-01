import type { FramedRun, FrameSummary, PredictionRun } from "./types";

/**
 * `run` as a page that holds frames in place of samples is handed it: each
 * sample cut to a `MomentSample`, and a run flown with full samples given the
 * frames `build` makes of it whole, with what they hold.
 */
export function framedRun(
  run: PredictionRun,
  build: (run: PredictionRun) => {
    frames: readonly string[];
    summary?: FrameSummary;
  },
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
  if (run.samples.length === 0) return { ...run, samples };
  const { frames, summary } = build(run);
  return {
    ...run,
    samples,
    frames,
    ...(summary ? { frameSummary: summary } : {}),
  };
}
