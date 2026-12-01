import { bench, describe } from "vitest";
import { predict } from "./predict";
import { crewedRocketInput as input } from "./test/crewedRocket";
import { keplerSource } from "./testing/keplerPaths";

/*
 * Times a whole prediction of a small crewed rocket through a short plan, with
 * the supplies model a life-support mod hands the prediction for it: 18
 * processes, 12 gates and 74 stores, two experiments among them. The flight
 * lasts about 200 s in air, every step of which runs the models. Run from the
 * package with `pnpm exec vitest bench`. `BENCH_BATCHES` sets how many batches
 * of drawn runs follow the main run, 12 as the app flies them when absent.
 */

describe("a prediction of a crewed rocket with its supplies modelled", () => {
  const batches = Number(process.env.BENCH_BATCHES ?? 12);
  bench(
    `the main run and ${batches * 8} drawn runs`,
    async () => {
      const prediction = await predict(input(), {
        paths: keplerSource,
        batches,
      });
      if (prediction?.runs.length !== 1 + batches * 8)
        throw new Error("the prediction did not fly every run");
    },
    { time: 0, iterations: 1, warmupIterations: 0, warmupTime: 0 },
  );
});
