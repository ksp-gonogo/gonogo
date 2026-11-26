/**
 * A crewed craft whose scanner is left on dies in its plan, and lives through
 * the same plan with one Action group step that turns the scanner off. Flown by
 * the app's prediction with the Kerbalism, SCANsat and RealAntennas Uplinks'
 * own models.
 *
 *     pnpm build
 *     GONOGO_UPLINKS=<gonogo-uplinks checkout, installed> \
 *       pnpm exec vitest run -c scripts/scanner-drain/vitest.config.ts
 *
 * `craft.json` is the craft as the editor sends it: a Mk1 pod with one kerbal,
 * eight Z-400 batteries, the two SCANsat scanners and two stages that reach a
 * 100 km orbit, with the Kerbalism profile and editor plan that go with it.
 */
import { readFileSync } from "node:fs";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value, wrapTopicPayload } from "@ksp-gonogo/sitrep-sdk";
import { getWaitEnds } from "@ksp-gonogo/sitrep-sdk/registry";
import { installRealTestHost } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  AugmentSlot,
  clearAugments,
  getAugmentsForSlot,
  registerAugment,
} from "@ksp-gonogo/ui-kit";
import { beforeAll, describe, expect, it } from "vitest";
import { predictionInput } from "../../packages/core/src/planning/editorAdapter";
import { stockPowerModel } from "../../packages/core/src/planning/stockPower";
import { stockSystem } from "../../packages/prediction/src/test/system";

const T_OFF = 1_500;
const WAIT = 18_900;

const checkout = process.env.GONOGO_UPLINKS;
const fixture = JSON.parse(
  readFileSync(new URL("./craft.json", import.meta.url), "utf8"),
);

type Prediction = NonNullable<Awaited<ReturnType<typeof predict>>>;

let fly: (turnsOff: boolean) => Promise<Prediction["runs"][number]>;

beforeAll(async () => {
  if (!checkout)
    throw new Error("GONOGO_UPLINKS must name a gonogo-uplinks checkout");
  const uplink = (path: string) =>
    import(/* @vite-ignore */ `${checkout}/uplinks/${path}`);
  installRealTestHost({
    AugmentSlot,
    clearAugments,
    getAugmentsForSlot,
    registerAugment,
  });
  const { buildSuppliesModel } = await uplink(
    "kerbalism/client/src/Planning/model.ts",
  );
  const { scannerPower } = await uplink(
    "scansat/client/src/Planning/register.ts",
  );
  const { scanWaitEnd } = await uplink(
    "scansat/client/src/Planning/scanEnd.ts",
  );
  const { realAntennasIdlePower } = await uplink(
    "realantennas/client/src/predictionPower.ts",
  );

  const topics = {
    "spaceCenter.scene": { scene: "Editor" },
    "system.uplinks": { uplinks: [{ id: "kerbalism", available: true }] },
    "editor.parts": fixture.parts,
    "editor.physics": fixture.physics,
    "kerbalism.profile": fixture.kerbalism.profile,
    "kerbalism.editorPlan": fixture.kerbalism.editorPlan,
    "scansat.editor.scanners": fixture.scanners,
    "realantennas.editor.power": fixture.realantennas,
  };
  const rule = getWaitEnds().find((r) => r.id === "scansat.scan");
  if (!rule) throw new Error("SCANsat registered no scan rule");
  /* A save that has scanned nothing, over level ground. */
  const coverage = { bits: Buffer.alloc(8_100).toString("base64") };
  const terrain = {
    width: 720,
    height: 360,
    heights: Buffer.alloc(720 * 360 * 2).toString("base64"),
  };
  const waitEnds = [
    {
      steps: new Set(["scansat.scan.altimetry-low"]),
      provider: scanWaitEnd,
      link: {
        send: async (m: { height?: unknown }) =>
          m.height ? terrain : coverage,
      },
      settings: rule.settings(topics as never),
    },
  ];

  const craft = wrapTopicPayload("editor.craft", fixture.craft);
  const parts = wrapTopicPayload("editor.parts", fixture.parts);
  const physics = wrapTopicPayload("editor.physics", fixture.physics);
  const launch = wrapTopicPayload("editor.launch", fixture.launch);
  const models = [
    stockPowerModel(parts, physics, true),
    buildSuppliesModel(topics),
    scannerPower.build(topics as never),
    realAntennasIdlePower.build(topics as never),
  ];

  fly = async (turnsOff) => {
    const steps = [
      { id: "up", kind: "launch", inputs: { heading: value("°", 0) } },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 100) },
      },
      {
        id: "start",
        kind: "action-group",
        inputs: { group: 1, when: "none" },
      },
      ...(turnsOff
        ? [
            {
              id: "stop",
              kind: "action-group",
              inputs: { group: 2, when: "time", after: value("s", T_OFF) },
            },
          ]
        : []),
      {
        id: "scan",
        kind: "scansat.scan.altimetry-low",
        inputs: { body: "Kerbin", coverage: value("%", 0) },
      },
      {
        id: "wait",
        kind: "wait-time",
        inputs: { duration: value("s", WAIT) },
      },
    ];
    const made = predictionInput(
      craft,
      parts,
      physics,
      launch,
      fixture.body,
      steps,
    );
    if (typeof made === "string") throw new Error(made);
    const prediction = await predict(
      { ...made, system: stockSystem(21_000), models: models as never },
      { paths: keplerSource, waitEnds, batches: 0 },
    );
    if (!prediction) throw new Error("no prediction");
    return prediction.runs[prediction.centre];
  };
});

const reached = (run: Prediction["runs"][number], step: string) =>
  run.steps.find((s) => s.stepId === step)?.reachedAt;
const at = (run: Prediction["runs"][number], text: string) =>
  run.events.find((e) => e.text.startsWith(text))?.t;

describe("a scanner left on", () => {
  it("drains the craft, and its crew die before the plan ends", async () => {
    const run = await fly(false);
    const end = reached(run, "wait") as number;
    console.info(
      `A: out of power ${at(run, "Out of power")}, crew lost ${at(run, "Crew lost")}, plan ends ${end}`,
    );
    expect(reached(run, "scan")).toBeLessThan(T_OFF);
    expect(end).toBeGreaterThan(WAIT);
    expect(at(run, "Out of power")).toBeLessThan(
      at(run, "Crew lost") as number,
    );
    expect(at(run, "Crew lost")).toBeLessThan(end);
  });

  it("turned off by an action group, leaves the crew alive and the power on to the end of the plan", async () => {
    const run = await fly(true);
    const end = reached(run, "wait") as number;
    console.info(
      `B: out of power ${at(run, "Out of power")}, crew lost ${at(run, "Crew lost")}, plan ends ${end}`,
    );
    expect(reached(run, "scan")).toBeLessThan(T_OFF);
    expect(reached(run, "stop")).toBeCloseTo(T_OFF, 0);
    expect(end).toBeGreaterThan(WAIT);
    expect(at(run, "Out of power") ?? Infinity).toBeGreaterThan(end);
    expect(at(run, "Crew lost") ?? Infinity).toBeGreaterThan(end);
  });
});
