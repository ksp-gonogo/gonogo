/**
 * The page side of `planning-memory`: flies predictions through a real pool of
 * the app's built prediction workers, for the driver to read the renderer's
 * memory while they fly.
 */
import {
  createPredictionPool,
  type PredictionInput,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";

/* Byte arrays cross from the driver as base64, since JSON has no form for them. */
const revive = (_key: string, v: unknown) =>
  v && typeof v === "object" && typeof (v as { u8?: unknown }).u8 === "string"
    ? Uint8Array.from(atob((v as { u8: string }).u8), (c) => c.charCodeAt(0))
    : v;

async function fly(
  workers: number,
  batches: number,
  times: number,
  biomeMap: boolean,
) {
  const input: PredictionInput = JSON.parse(
    await (await fetch("/input.json")).text(),
    revive,
  );
  /* A map the size of the one a stock save's Kerbin carries: 2048 by 2048, two bytes a pixel. */
  const kerbin = input.biomeMaps?.Kerbin;
  if (biomeMap && kerbin)
    input.biomeMaps = {
      Kerbin: {
        ...kerbin,
        width: 2048,
        height: 2048,
        bytesPerPixel: 2,
        pixels: new Uint8Array(2048 * 2048 * 2),
      },
    };
  const pool = createPredictionPool(
    Array.from({ length: workers }, () => new Worker("/worker.js")),
  );
  const flown: { ms: number; runs: number | undefined }[] = [];
  for (let k = 0; k < times; k += 1) {
    const started = performance.now();
    /* Each prediction is of a plan edited from the last, as an operator's would be. */
    const steps = input.plan.steps.map((s) =>
      s.kind === "launch"
        ? {
            ...s,
            inputs: { ...s.inputs, heading: value("°", 90 + k) },
          }
        : s,
    );
    const prediction = await pool.predict({
      input: { ...input, plan: { steps } },
      paths: keplerSource,
      batches,
    });
    flown.push({
      ms: Math.round(performance.now() - started),
      runs: prediction?.runs.length,
    });
  }
  pool.dispose();
  return flown;
}

(window as unknown as { __fly: typeof fly }).__fly = fly;
