import type { PredictionClient } from "@ksp-gonogo/prediction";

type Predicting = Pick<PredictionClient, "predict">;

/**
 * A way to a prediction worker that sends it one prediction at a time: each
 * waits for the one before it to be answered. A worker answers the prediction
 * in flight with nothing when a newer one is sent, which is right for a
 * caller that only wants its newest and loses the others for one that wants
 * every answer.
 */
export function oneAtATime(client: Predicting): Predicting {
  let flying = false;
  const waiting: (() => void)[] = [];
  const next = () => {
    const go = waiting.shift();
    if (go) go();
    else flying = false;
  };
  return {
    predict: ((request: Parameters<Predicting["predict"]>[0]) =>
      new Promise((resolve, reject) => {
        const go = () => {
          client.predict(request).then(resolve, reject).finally(next);
        };
        if (flying) waiting.push(go);
        else {
          flying = true;
          go();
        }
      })) as Predicting["predict"],
  };
}
