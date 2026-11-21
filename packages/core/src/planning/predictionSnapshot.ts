/** One point of a predicted run's path, `t` seconds after the prediction's start. */
export interface PredictedPoint {
  t: number;
  latitude: number;
  longitude: number;
  altitude: number;
}

/** One predicted run as it is kept: its share of the likelihood and its path over the body it starts about. */
export interface PredictedRunSnapshot {
  weight: number;
  /** True when the run ends with the craft down on the body it started about. */
  landed: boolean;
  track: readonly PredictedPoint[];
}

/**
 * The prediction planning mode last had ready for a craft in the vehicle
 * editor, as the operator saw it: the drawn runs, with times counted from
 * lift-off so a flight that launches later can be set beside it. Kept for the
 * recorder, which stores it with the flight the craft then launches.
 */
export interface PredictionSnapshot {
  /** The craft's name in the editor. */
  craftName: string;
  /** The wall-clock moment, in ms, the prediction was last updated. */
  takenAt: number;
  /** The runs, each point's `t` counted from lift-off. */
  runs: readonly PredictedRunSnapshot[];
  /** The predicted moments, `t` counted from lift-off. */
  marks: readonly { t: number; label: string }[];
}

/** The most points kept for one run, so a hundred runs stay well under a megabyte. */
const MAX_POINTS = 240;

/** `track` thinned to at most `MAX_POINTS`, keeping its first and last points. */
export function thin<Point>(track: readonly Point[]): Point[] {
  if (track.length <= MAX_POINTS) return [...track];
  const step = (track.length - 1) / (MAX_POINTS - 1);
  return Array.from(
    { length: MAX_POINTS },
    (_, i) => track[Math.round(i * step)],
  );
}

let last: PredictionSnapshot | undefined;
/* The wall-clock moment the editor's planning source stopped, which is when the editor was left. */
let closedAt: number | undefined;

/** Keeps `snapshot` as the prediction a launch from the editor is compared with. */
export function rememberPrediction(snapshot: PredictionSnapshot): void {
  last = snapshot;
  closedAt = undefined;
}

/** Notes that the editor has been left, so the kept prediction is the last the craft had there. */
export function closePrediction(at: number = Date.now()): void {
  if (last) closedAt = at;
}

/**
 * The kept prediction, handed over once, when it is for a craft named
 * `craftName` and the editor was left no more than `withinMs` before `now`.
 * Useful for the recorder to tell a launch straight from the editor from one
 * that comes later, such as a build finishing.
 */
export function takePrediction(
  craftName: string,
  now: number,
  withinMs: number,
): PredictionSnapshot | undefined {
  if (!last || closedAt === undefined) return undefined;
  if (last.craftName !== craftName || now - closedAt > withinMs)
    return undefined;
  const taken = last;
  last = undefined;
  closedAt = undefined;
  return taken;
}

/** The prediction last kept, or `undefined` when none has been. */
export function lastPrediction(): PredictionSnapshot | undefined {
  return last;
}

/** Forgets the kept prediction, for a test. */
export function forgetPrediction(): void {
  last = undefined;
  closedAt = undefined;
}
