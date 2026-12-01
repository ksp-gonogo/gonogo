// `memoryStorage` moved to `@ksp-gonogo/sitrep-sdk/testing`: it imports nothing,
// so nothing kept it in an unpublished package, and an Uplink's own tests were
// reaching through `@ksp-gonogo/core/test` to get it.
//
// Re-exported so this subpath's importers keep their import site.
import {
  type FramedRun,
  framedRun,
  type Prediction,
  type PredictionRun,
} from "@ksp-gonogo/prediction";
import { planningFrameAsk, runFrames } from "../planning/predictedFrames";

export { memoryStorage } from "@ksp-gonogo/sitrep-sdk/testing";

/**
 * Hands an in-thread prediction on as the worker does for a request that asks
 * for frames: each run framed once by Planning's frame builder from the
 * request's ask, and handed on whole for a request that does not ask.
 */
export function asTheWorkerHandsOn(request: object): {
  each: <P extends Prediction | undefined>(
    prediction: P,
  ) => P extends Prediction ? Prediction<FramedRun> : undefined;
  run: (run: PredictionRun | undefined) => FramedRun | undefined;
} {
  const ask =
    "frames" in request && request.frames !== undefined
      ? planningFrameAsk(request.frames)
      : undefined;
  const framed = new WeakMap<PredictionRun, FramedRun>();
  const run = (whole: PredictionRun | undefined) => {
    if (!whole || !ask) return whole;
    const had = framed.get(whole);
    if (had) return had;
    const made = framedRun(whole, (r) => runFrames(ask, r));
    framed.set(whole, made);
    return made;
  };
  /* The same prediction is handed on as the same object, as the worker's client answers with the last one it handed on. */
  const handed = new WeakMap<Prediction, Prediction<FramedRun>>();
  const each = (prediction: Prediction | undefined) => {
    if (!prediction || !ask) return prediction;
    const had = handed.get(prediction);
    if (had) return had;
    const made = {
      ...prediction,
      runs: prediction.runs.map((r) => run(r) as FramedRun),
    };
    handed.set(prediction, made);
    return made;
  };
  return { each: each as never, run };
}
