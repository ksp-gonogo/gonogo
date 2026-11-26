/**
 * A crewed craft whose scanner is left on dies in its plan, and lives through
 * the same plan with one Action group step that turns the scanner off. With no
 * step that starts the scanner, the scan is given up and the run ends. Flown by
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
import { getFlightSources, getWaitEnds } from "@ksp-gonogo/sitrep-sdk/registry";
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

const T_ON = 810;
const T_OFF = 1_500;
const WAIT = 18_900;

/* A body of air with no ground, as the mod sends a gas giant or a star. */
const GAS = {
  albedo: 0.3,
  atmosphereDepth: 200_000,
  ocean: false,
  flyingAltitudeThreshold: 120_000,
  spaceAltitudeThreshold: 200_000_000,
};

const checkout = process.env.GONOGO_UPLINKS;
const fixture = JSON.parse(
  readFileSync(new URL("./craft.json", import.meta.url), "utf8"),
);

type Prediction = NonNullable<Awaited<ReturnType<typeof predict>>>;

/** How the plan treats the radar: left on, turned off by a second Action group step, or never started. */
type Radar = "on" | "off" | "never";

/** Which flight of the plan: the one drawn, whose marks span the two ends of what is not known, or the main run or one end alone. */
type Flight = "drawn" | "main" | "least" | "most";

let fly: (
  radar: Radar,
  flight?: Flight,
  /** The megabytes a second the route home carries, for a flight that is given the link's rate: one figure for the whole flight, or the rate from each run second on. */
  linkRate?: number | readonly { t: number; megabytesPerSecond: number }[],
) => Promise<Prediction["runs"][number]>;
/* Path requests the last flight made, and the asks they carried. */
let requests = 0;
let asks = 0;
/* Times the scan rule was asked in the last flight, and the run seconds of the first and last. */
let looks: number[] = [];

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
  const { scanCoverageSource } = await uplink(
    "scansat/client/src/Planning/coverageSource.ts",
  );
  const { realAntennasIdlePower } = await uplink(
    "realantennas/client/src/predictionPower.ts",
  );

  const topics = {
    "spaceCenter.scene": { scene: "Editor" },
    "system.uplinks": { uplinks: [{ id: "kerbalism", available: true }] },
    "editor.parts": fixture.parts,
    "editor.physics": fixture.physics,
    /* The capture was taken before the mod sent whether the save sends files by itself, which a new save does. */
    "kerbalism.profile": {
      ...fixture.kerbalism.profile,
      environment: {
        ...fixture.kerbalism.profile.environment,
        transmitScience: true,
        /* The pod's Crew Report records over every body, so the bodies it names have their figures as the mod sends them: a star's body flux is not read. */
        bodies: {
          ...fixture.kerbalism.profile.environment.bodies,
          Jool: { ...GAS, bodyFlux: 3 },
          Sun: { ...GAS, bodyFlux: null },
        },
      },
    },
    "kerbalism.editorPlan": fixture.kerbalism.editorPlan,
    "scansat.editor.scanners": fixture.scanners,
    "scansat.available": true,
    "trackingStation.bodies": {
      bodies: [
        {
          name: "Kerbin",
          radius: fixture.body.radius,
          sphereOfInfluence: 84_159_286,
        },
      ],
    },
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
      provider: {
        begin: (...given: Parameters<typeof scanWaitEnd.begin>) => {
          const run = scanWaitEnd.begin(...given);
          return {
            step: (state: { t: number }) => {
              looks.push(state.t);
              return run.step(state);
            },
          };
        },
      },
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

  const counted = {
    paths: (wanted: Parameters<typeof keplerSource.paths>[0]) => {
      requests += 1;
      asks += wanted.length;
      return keplerSource.paths(wanted);
    },
  };

  const modelsOf = (flight: Flight) =>
    flight === "drawn"
      ? models
      : models.map((m) => {
          const { bounds, ...own } = m ?? {};
          return flight === "main" || !bounds ? own : bounds[flight];
        });

  const coverageSource = getFlightSources().find(
    (f) => f.id === "scansat.coverage",
  );
  if (!coverageSource) throw new Error("SCANsat registered no coverage source");
  const flightSources = [
    {
      provider: scanCoverageSource,
      settings: coverageSource.settings(topics as never),
      link: waitEnds[0].link,
    },
  ];

  fly = async (radar, flight = "drawn", linkRate) => {
    requests = 0;
    asks = 0;
    looks = [];
    const steps = [
      { id: "up", kind: "launch", inputs: { heading: value("°", 0) } },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 100) },
      },
      ...(radar === "never"
        ? []
        : [
            {
              id: "start",
              kind: "action-group",
              inputs: { group: 1, when: "time", after: value("s", T_ON) },
            },
          ]),
      ...(radar === "off"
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
      {
        ...made,
        system: stockSystem(21_000),
        models: modelsOf(flight) as never,
        ...(linkRate === undefined
          ? {}
          : {
              linkRate:
                typeof linkRate === "number"
                  ? [
                      { t: 0, megabytesPerSecond: linkRate },
                      { t: 30_000, megabytesPerSecond: linkRate },
                    ]
                  : linkRate,
            }),
      },
      { paths: counted, waitEnds, flightSources, batches: 0 },
    );
    if (!prediction) throw new Error("no prediction");
    return prediction.runs[prediction.centre];
  };
});

const reached = (run: Prediction["runs"][number], step: string) =>
  run.steps.find((s) => s.stepId === step)?.reachedAt;
const mark = (run: Prediction["runs"][number], text: string) =>
  run.events.find((e) => e.text.startsWith(text));
const at = (run: Prediction["runs"][number], text: string) =>
  mark(run, text)?.t;

/** The two marks of a plan in the main run and at each end, for the log. */
async function marks(name: string, radar: Radar): Promise<void> {
  for (const flight of ["main", "least", "most"] as const) {
    const run = await fly(radar, flight);
    console.info(
      `${name} ${flight}: out of power ${at(run, "Out of power")} s, crew lost ${at(run, "Crew lost")} s, plan ends ${reached(run, "wait")} s`,
    );
  }
}

describe("a scanner left on", () => {
  it("drains the craft, and its crew die before the plan ends at both ends of what sending costs", async () => {
    await marks("A", "on");
    const run = await fly("on");
    const end = reached(run, "wait") as number;
    const lost = mark(run, "Crew lost");
    expect(reached(run, "scan")).toBeLessThan(T_OFF);
    expect(end).toBeGreaterThan(WAIT);
    expect(at(run, "Out of power")).toBeLessThan(lost?.t as number);
    expect(lost?.possible).toBeUndefined();
    expect(lost?.latestT ?? lost?.t).toBeLessThan(end);
  });

  it("turned off by an action group, leaves the crew alive to the end of the plan in the main run, and any loss at the most end is marked possible", async () => {
    await marks("B", "off");
    const main = await fly("off", "main");
    const end = reached(main, "wait") as number;
    expect(reached(main, "scan")).toBeLessThan(T_OFF);
    expect(reached(main, "stop")).toBeCloseTo(T_OFF, 0);
    expect(end).toBeGreaterThan(WAIT);
    expect(at(main, "Out of power") ?? Infinity).toBeGreaterThan(end);
    expect(at(main, "Crew lost") ?? Infinity).toBeGreaterThan(end);
    /* No scanner is on before the first Action group, so no sending is paid for until then at either end. */
    const most = await fly("off", "most");
    expect(at(most, "Out of power")).toBeGreaterThan(T_OFF);
    const drawn = await fly("off");
    for (const e of drawn.events)
      if (e.text.startsWith("Crew lost") && e.t < end)
        expect(e.possible).toBe(true);
  });
});

describe("with the link's rate given along the flight", () => {
  /* A link that carries a megabyte a second, far more than a radar pass makes. */
  const RATE = 1;

  it("a scanner left on loses the crew inside the plan, at one time and not as a range", async () => {
    const run = await fly("on", "drawn", RATE);
    const end = reached(run, "wait") as number;
    const lost = mark(run, "Crew lost");
    const flat = mark(run, "Out of power");
    console.info(
      `A with rate: out of power ${flat?.t} to ${flat?.latestT} s, crew lost ${lost?.t} to ${lost?.latestT} s, plan ends ${end} s, not known ${JSON.stringify(run.unknown ?? [])}`,
    );
    expect(lost?.possible).toBeUndefined();
    expect(lost?.t).toBeLessThan(end);
    expect((lost?.latestT ?? lost?.t ?? 0) - (lost?.t ?? 0)).toBeLessThan(60);
    expect((run.unknown ?? []).every((u) => u.from > end)).toBe(true);
  });

  it("a scanner turned off keeps the crew alive and the power on to the end of the plan, with no loss marked even as possible", async () => {
    const run = await fly("off", "drawn", RATE);
    const end = reached(run, "wait") as number;
    const flat = mark(run, "Out of power");
    console.info(
      `B with rate: out of power ${flat?.t} to ${flat?.latestT} s (possible ${flat?.possible}), plan ends ${end} s, not known ${JSON.stringify(run.unknown ?? [])}`,
    );
    expect(reached(run, "stop")).toBeCloseTo(T_OFF, 0);
    expect(
      run.events.filter((e) => e.text.startsWith("Crew lost") && e.t < end),
    ).toEqual([]);
    expect(flat?.t ?? Infinity).toBeGreaterThan(end);
    expect((run.unknown ?? []).every((u) => u.from > end)).toBe(true);
  });

  it("a slow link costs a scanner left on more than a fast one", async () => {
    const fast = await fly("on", "drawn", RATE);
    const slow = await fly("on", "drawn", 0.005);
    expect(at(slow, "Out of power")).toBeLessThan(
      at(fast, "Out of power") as number,
    );
  });
});

describe("with the route home out of contact for a while", () => {
  const RADAR = "device:1000007:SCANsat:0";
  /** A megabyte a second, but for nothing between two run seconds. */
  const gap = (from: number, to: number) => [
    { t: 0, megabytesPerSecond: 1 },
    { t: from, megabytesPerSecond: 0 },
    { t: to, megabytesPerSecond: 1 },
    { t: 30_000, megabytesPerSecond: 1 },
  ];
  const radarOn = (run: Prediction["runs"][number]) =>
    run.devices?.find((d) => d.id === RADAR)?.on ?? [];

  it("the radar fills the drives, halts, and scans again when contact returns", async () => {
    const run = await fly("on", "drawn", gap(900, 1_400));
    const spans = radarOn(run);
    console.info(
      `radar on, plan A with no contact 900 to 1400 s: ${JSON.stringify(spans.slice(0, 4))}`,
    );
    /* On at 810 s, halted inside the gap once 0.5 MB waits, and on again after it. */
    expect(spans[0].from).toBeCloseTo(T_ON, 0);
    expect(spans[0].to).toBeGreaterThan(900);
    expect(spans[0].to).toBeLessThan(1_400);
    expect(spans[1].from).toBeGreaterThanOrEqual(1_400);
    expect(spans[1].from).toBeLessThan(1_420);
    const held = run.resources?.find((r) => r.t >= 1_300)?.amounts[
      "data.toSend"
    ];
    expect(held?.current).toBeCloseTo(held?.max ?? Number.NaN, 6);
  });

  it("a stop that lands while the radar is halted is not heard, so it scans on once there is room and the crew is lost in the plan", async () => {
    const run = await fly("off", "drawn", gap(1_400, 1_700));
    const end = reached(run, "wait") as number;
    const spans = radarOn(run);
    console.info(
      `radar on, plan B with no contact 1400 to 1700 s: ${JSON.stringify(spans.slice(0, 4))}, crew lost ${at(run, "Crew lost")} s, plan ends ${end} s`,
    );
    expect(spans.some((s) => s.from >= 1_700 && s.to > 2_000)).toBe(true);
    expect(at(run, "Crew lost")).toBeLessThan(end);
  });
});

describe("a scanner never started", () => {
  it("ends the run with the scan and the wait after it not reached, on a few hundred path requests", async () => {
    const began = Date.now();
    const run = await fly("never");
    console.info(
      `Never: ${Date.now() - began} ms, ${requests} path requests carrying ${asks} asks, scan rule asked ${looks.length} times from ${looks[0]} to ${looks.at(-1)}`,
    );
    expect(reached(run, "orbit")).toBeGreaterThan(0);
    expect(reached(run, "scan")).toBeUndefined();
    expect(reached(run, "wait")).toBeUndefined();
    expect(run.events.at(-1)).toMatchObject({
      text: "The wait does not end",
      step: "scan",
    });
    expect(requests).toBeLessThan(500);
  });
});
