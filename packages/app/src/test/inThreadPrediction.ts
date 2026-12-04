import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import {
  type FramedRequest,
  flyRun,
  type PredictionClient,
  type PredictionInput,
  type PredictionRequest,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";

/** A prediction client that flies in this thread, one batch of drawn runs after the main run. */
export function inThread(
  batches = 1,
): PredictionClient & { idle: () => Promise<unknown> } {
  let wanted = 0;
  let newest: PredictionInput | undefined;
  let handOn = asTheWorkerHandsOn({});
  let flying: Promise<unknown> = Promise.resolve();
  return {
    predict: ((request: PredictionRequest | FramedRequest) => {
      const { input, onPartial, paths } = request;
      const mine = ++wanted;
      newest = input;
      const hand = asTheWorkerHandsOn(request);
      handOn = hand;
      const flown = predict(input, {
        paths,
        batches,
        onPartial: onPartial && ((p) => onPartial(hand.each(p) as never)),
        cancelled: () => mine !== wanted,
      }).then(hand.each);
      flying = flown;
      return flown;
    }) as PredictionClient["predict"],
    balance: () => Promise.resolve(undefined),
    full: (run) =>
      newest
        ? flyRun(newest, run, { batches, paths: keplerSource }).then(handOn.run)
        : Promise.resolve(undefined),
    cancel() {
      wanted += 1;
    },
    dispose() {},
    /* The bodies are placed before a flight starts, so a turn of the event loop lets the flight begin. */
    idle: async () => {
      await new Promise((tick) => setTimeout(tick, 0));
      await flying;
    },
  };
}
