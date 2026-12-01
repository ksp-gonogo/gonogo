import { readFileSync } from "node:fs";
import { type PredictionModel, value } from "@ksp-gonogo/sitrep-sdk";
import type { PlanStep, PredictionInput } from "../types";
import { recordedCraft } from "./fixtures";
import { stockSystem } from "./system";

const POD = "2258325593";
const model: PredictionModel = JSON.parse(
  readFileSync(
    new URL("../__fixtures__/crewed-supplies.model.json", import.meta.url),
    "utf8",
  ),
);
const HELD: Record<string, [amount: number, capacity: number]> = {
  ElectricCharge: [50, 50],
  Food: [1.5, 1.5],
  Water: [0.7, 0.7],
  Oxygen: [150, 150],
  Atmosphere: [1300, 1300],
  WasteAtmosphere: [0, 20],
  Nitrogen: [20, 20],
};
const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 20_000) },
  },
  { id: "wait", kind: "wait", inputs: { duration: value("s", 600) } },
  { id: "drop", kind: "stage", inputs: {} },
];

/** The crewed rocket the planning speed bench flies, with its supplies model, through Launch, Wait and Stage. */
export function crewedRocketInput(): PredictionInput {
  const craft = recordedCraft();
  return {
    ...craft,
    craft: {
      ...craft.craft,
      parts: craft.craft.parts.map((p) =>
        p.id !== POD
          ? p
          : {
              ...p,
              resources: Object.entries(HELD).map(
                ([name, [amount, maxAmount]]) => ({
                  name,
                  amount,
                  maxAmount,
                  density: 0,
                }),
              ),
            },
      ),
    },
    system: stockSystem(77_560),
    plan: { steps },
    models: [model],
    /* One biome everywhere, so the experiments know which store they record into. */
    biomeMaps: {
      Kerbin: {
        width: 2,
        height: 2,
        bytesPerPixel: 3,
        exactSearch: false,
        nonExactThreshold: -1,
        neighborColorThresh: 0,
        attributes: [{ name: "Shores", color: [1, 1, 1, 1] }],
        palette: new Uint8Array([255, 255, 255, 255]),
        pixels: new Uint8Array([0, 0, 0, 0]),
      },
    },
  };
}

/** {@link crewedRocketInput} as JSON, each byte array written as `{ u8: <base64> }`, for a script that hands it to a page. */
export function crewedRocketJson(): string {
  return JSON.stringify(crewedRocketInput(), (_k, v) =>
    v instanceof Uint8Array ? { u8: Buffer.from(v).toString("base64") } : v,
  );
}
