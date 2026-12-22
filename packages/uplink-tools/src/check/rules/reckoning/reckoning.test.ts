// @vitest-environment node
import { join } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { createMemoryProgram } from "../../program";
import type { ClientScan } from "../../types";
import { uplinkOn } from "../fixture";
import { moduleIdOf } from "./detectors";
import {
  judgeAgainstLedger,
  type ReckoningLedgerEntry,
  readReckoningLedger,
  reckoningFindings,
  reckoningRule,
} from "./index";

/*
 * A client that is never written to disk: it sits inside this package so its
 * imports of the sdk resolve to the real one, the way an Uplink's do.
 */
const CLIENT = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "planted-client",
);

const PLANTED: Record<string, string> = {
  "src/drain.ts": `export function remaining(amount: number, drainRate: number, dt: number) { return amount - drainRate * dt; }`,
  "src/empty.ts": `export function timeLeft(amount: number, drainRate: number) { return amount / drainRate; }`,
  "src/reckoner.ts": `import { registerReckoner } from "@ksp-gonogo/sitrep-sdk/spine";
declare const model: any;
registerReckoner("vessel.resources", model);`,
  "src/orbit.ts": `import { useOrbitSolveAt } from "@ksp-gonogo/sitrep-sdk/spine";
export function useAhead() { return useOrbitSolveAt(null, undefined, null); }`,
  "src/tone.ts": `export function netTone(netRate: number): "caution" | "nominal" { return netRate < 0 ? "caution" : "nominal"; }`,
  "src/oxygen.ts": `export function oxygenTone(fraction: number): "caution" | "nominal" { return fraction < 0.15 ? "caution" : "nominal"; }`,
  "src/countdown.ts": `export function countdown(eventUt: number, nowUt: number) { return eventUt - nowUt; }`,
  "src/phase.ts": `export function phaseAt(orbit: { meanAnomalyAtEpoch: number; epoch: number }, n: number, ut: number) { return orbit.meanAnomalyAtEpoch + n * (ut - orbit.epoch); }`,
  "src/anomaly.ts": `export function untilAnomaly(target: number, meanAnomaly: number, n: number) { return (target - meanAnomaly) / n; }`,
  "src/model/register.ts": `import { registerPredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { step } from "./maths";
import { Gauge } from "./Gauge";
import { panel } from "./panel";
declare const definition: any;
registerPredictionModel({ ...definition, step, Gauge, panel });`,
  "src/model/maths.ts": `export function step(amount: number, drainRate: number, dt: number) { return amount - drainRate * dt; }`,
  "src/model/Gauge.tsx": `export function Gauge(props: { amount: number; drainRate: number; dt: number }) { return <span>{props.amount - props.drainRate * props.dt}</span>; }`,
  "src/model/panel.ts": `import { registerComponent } from "@ksp-gonogo/sitrep-sdk";
declare const definition: any;
export function panel(amount: number, drainRate: number, dt: number) { return amount - drainRate * dt; }
registerComponent(definition);`,
};

const absolute = (files: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(files).map(([name, text]) => [join(CLIENT, name), text]),
  );

function scanOf(program: ts.Program): ClientScan {
  return {
    widgets: [],
    registeredPrefixes: [],
    indexMissing: [],
    directives: [],
    augments: [],
    slotUses: [],
    knownSlots: [],
    typeErrors: 0,
    sourceFiles: 1,
    program,
  };
}

let program: ts.Program;

beforeAll(() => {
  program = createMemoryProgram(ts, absolute(PLANTED));
}, 120_000);

describe("reckoning/prediction-only", () => {
  it("reports every planted construct outside the engine, and nothing for the controls", () => {
    const { findings, read, engine } = reckoningFindings(ts, program, CLIENT);
    expect(read).toBe(Object.keys(PLANTED).length);
    expect(engine).toBe(2);
    const got = findings.map((f) => `${f.detector} ${f.file} ${f.symbol}`);
    expect(new Set(got)).toEqual(
      new Set([
        "R4 src/drain.ts remaining",
        "R4 src/empty.ts timeLeft",
        "R1 src/reckoner.ts <module>",
        "R3 src/orbit.ts useAhead",
        "R3 src/phase.ts phaseAt",
        "R5 src/tone.ts netTone",
        "R4 src/model/Gauge.tsx Gauge",
        "R4 src/model/panel.ts panel",
      ]),
    );
  });

  it("takes a model's own maths in as engine code, but never a widget it imports", () => {
    const files = reckoningFindings(ts, program, CLIENT).findings.map(
      (f) => f.file,
    );
    expect(files).not.toContain("src/model/maths.ts");
    expect(files).toContain("src/model/Gauge.tsx");
    expect(files).toContain("src/model/panel.ts");
  });

  it("passes what the ledger lists, and refuses an entry nothing backs", () => {
    const { findings } = reckoningFindings(ts, program, CLIENT);
    const entry = (f: (typeof findings)[number]): ReckoningLedgerEntry => ({
      detector: f.detector,
      file: f.file,
      symbol: f.symbol,
      kind: "reckoning",
      note: "planted",
    });
    const gone: ReckoningLedgerEntry = {
      detector: "R4",
      file: "src/gone.ts",
      symbol: "gone",
      kind: "clock",
      note: "paid",
    };
    expect(judgeAgainstLedger(findings, findings.map(entry), CLIENT)).toEqual(
      [],
    );
    const judged = judgeAgainstLedger(
      findings,
      [...findings.slice(1).map(entry), gone],
      CLIENT,
    );
    expect(judged.map((f) => `${f.rule} ${f.fixable}`)).toEqual([
      "reckoning/prediction-only false",
      "reckoning/ledger true",
    ]);
    expect(judged[1].message).toContain("R4 src/gone.ts gone");
  });

  it("reads an absent ledger as empty, and says what is wrong with a broken one", () => {
    const { clientDir } = uplinkOn({
      "client/reckoning.ledger.json": JSON.stringify({
        entries: [
          {
            detector: "R4",
            file: "a.ts",
            symbol: "a",
            kind: "soon",
            note: "x",
          },
        ],
      }),
    });
    expect(readReckoningLedger(join(clientDir, "missing"))).toEqual({
      entries: [],
    });
    const broken = readReckoningLedger(clientDir);
    expect("problem" in broken && broken.problem).toContain("a kind");
  });

  it.each([
    "provider",
    "same-instant",
  ])("takes an entry of the allowed kind %s", (kind) => {
    const entry = {
      detector: "R3",
      file: "a.ts",
      symbol: "a",
      kind,
      note: "Draws the provider's answer",
    };
    const { clientDir } = uplinkOn({
      "client/reckoning.ledger.json": JSON.stringify({ entries: [entry] }),
    });
    expect(readReckoningLedger(clientDir)).toEqual({ entries: [entry] });
  });

  it("reads the sdk as one module wherever it is installed", () => {
    for (const path of [
      "/u/client/node_modules/@ksp-gonogo/sitrep-sdk/dist/spine/kepler.d.ts",
      "/u/node_modules/.pnpm/@ksp-gonogo+sitrep-sdk@1.1.0/node_modules/@ksp-gonogo/sitrep-sdk/dist/spine/kepler.js",
      "/home/x/gonogo/mod/sitrep-sdk/src/spine/kepler.ts",
      "mod/sitrep-sdk/src/spine/kepler.ts",
    ]) {
      expect(moduleIdOf(path, "/u/client"), path).toBe(
        "mod/sitrep-sdk/src/spine/kepler",
      );
    }
  });

  it("reads nothing without a program", () => {
    expect(
      reckoningRule.check({
        clientDir: CLIENT,
        scan: { ...scanOf(program), program: undefined },
        ts,
        dynamicPrefixes: [],
      }),
    ).toEqual([]);
  });
});
