/**
 * A crewed craft whose scanner is left on dies in its plan, and lives through
 * the same plan with one Action group step that turns the scanner off. With no
 * step that starts the scanner, the scan is given up and the run ends. Flown by
 * the app's prediction with the Kerbalism, SCANsat and RealAntennas Uplinks'
 * own models, and held against what the game did on the same craft and plans.
 *
 *     pnpm build
 *     GONOGO_UPLINKS=<gonogo-uplinks checkout, installed> \
 *       pnpm exec vitest run -c scripts/scanner-drain/vitest.config.ts
 *
 * `craft.json` is the craft as the editor sends it: a Mk1 Lander Can with one
 * kerbal, sixteen Z-1k batteries, the SCANsat radar and two stages that reach
 * a 100 km orbit, with the Kerbalism profile and editor plan that go with it.
 * The can holds its air, so the kerbal is lost to carbon dioxide once the
 * scrubber has no power.
 */
import { readFileSync } from "node:fs";
import {
  loadEphemeris,
  loadOrientations,
  predict,
  SolarSystem,
} from "@ksp-gonogo/prediction";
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
import {
  contactInstants,
  contactWorld,
  type PlanningContacts,
  sweepContacts,
} from "../../packages/core/src/planning/commsContacts";
import { predictionInput } from "../../packages/core/src/planning/editorAdapter";
import { stockPowerModel } from "../../packages/core/src/planning/stockPower";
import { stockSystem } from "../../packages/prediction/src/test/system";

/* An Action group step fires when the step before it is reached, so each is timed by a Wait for step ahead of it. */
const WAIT_ON = 440;
const WAIT_OFF = 660;
/* The plan's length in the game, from lift-off, and the wait that ends it once the scan step is met, about 840 s in. */
const PLAN = 46_800;
const WAIT_END = 45_960;

/* The megabytes a second the craft's antenna carries to a station, 15,750 bits a second. */
const LINK = 15_750 / 8_000_000;

/* What the game did on this craft with the scanner left on, in seconds after lift-off: the charge ran out and the kerbal died of carbon dioxide. Its link was up for all but 97 s of the time to power out. */
const GAME_POWER_OUT = 5_759;
const GAME_CREW_LOST = 40_995;

/* The game time the flights start at. */
const BASE_UT = 37;
/* The save's other craft, which passed the signal on in the game: a probe on a circular orbit 260 km from the Mun's centre, with an antenna like the can's own. */
const RELAY = "vessel:6667a929-ca1a-7df0-b765-cdab33ebf5bf";
const RELAY_ORBIT = {
  sma: 260_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 37.42,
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
  /** Seconds the plan waits after the scan step before the step that stops the radar, where it is not the plan's own. */
  stopAfter?: number,
) => Promise<Prediction["runs"][number]>;
/** Flies the plan once to find its track, sweeps the track for contact with the stations and through the save's other craft, and flies it again at the rate the route home carries. */
let flyRouted: (radar: Radar) => Promise<{
  run: Prediction["runs"][number];
  contacts: PlanningContacts;
}>;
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
  const { raCommsModel } = await uplink(
    "realantennas/client/src/raCommsModel.ts",
  );
  const { raCommsInputFrom } = await uplink(
    "realantennas/client/src/commsModel/input.ts",
  );

  const topics = {
    "spaceCenter.scene": { scene: "Editor" },
    "system.uplinks": { uplinks: [{ id: "kerbalism", available: true }] },
    "editor.parts": fixture.parts,
    "editor.physics": fixture.physics,
    "kerbalism.profile": fixture.kerbalism.profile,
    "kerbalism.editorPlan": fixture.kerbalism.editorPlan,
    "scansat.editor.scanners": fixture.scanners,
    "scansat.available": true,
    "trackingStation.bodies": {
      bodies: [
        {
          name: "Kerbin",
          radius: fixture.body.radius,
          sphereOfInfluence: fixture.body.sphereOfInfluence,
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

  const stepsOf = (radar: Radar, stopAfter: number) => [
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
            id: "to-start",
            kind: "wait-time",
            inputs: { duration: value("s", WAIT_ON) },
          },
          {
            id: "start",
            kind: "action-group",
            inputs: { group: 1, label: "Radar on" },
          },
        ]),
    {
      id: "scan",
      kind: "scansat.scan.altimetry-low",
      inputs: { body: "Kerbin", coverage: value("%", 0) },
    },
    ...(radar === "off"
      ? [
          {
            id: "to-stop",
            kind: "wait-time",
            inputs: { duration: value("s", stopAfter) },
          },
          {
            id: "stop",
            kind: "action-group",
            inputs: { group: 2, label: "Radar off" },
          },
        ]
      : []),
    {
      id: "wait",
      kind: "wait-time",
      inputs: {
        duration: value("s", radar === "off" ? WAIT_END - stopAfter : WAIT_END),
      },
    },
  ];

  fly = async (radar, flight = "drawn", linkRate, stopAfter = WAIT_OFF) => {
    requests = 0;
    asks = 0;
    looks = [];
    const steps = stepsOf(radar, stopAfter);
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
        system: stockSystem(BASE_UT),
        models: modelsOf(flight) as never,
        ...(linkRate === undefined
          ? {}
          : {
              linkRate:
                typeof linkRate === "number"
                  ? [
                      { t: 0, megabytesPerSecond: linkRate },
                      { t: 200_000, megabytesPerSecond: linkRate },
                    ]
                  : linkRate,
            }),
      },
      { paths: counted, waitEnds, flightSources, batches: 0 },
    );
    if (!prediction) throw new Error("no prediction");
    return prediction.runs[prediction.centre];
  };

  flyRouted = async (radar) => {
    const made = predictionInput(
      craft,
      parts,
      physics,
      launch,
      fixture.body,
      stepsOf(radar, WAIT_OFF),
    );
    if (typeof made === "string") throw new Error(made);
    const base = stockSystem(BASE_UT);
    const input = {
      ...made,
      system: base,
      models: modelsOf("drawn") as never,
      vessels: [{ name: RELAY, about: "Mun", orbit: RELAY_ORBIT }],
    };
    const ephemeris = await loadEphemeris(input, keplerSource);
    const placed = { ...input, system: { ...base, ephemeris } };
    const options = {
      paths: keplerSource,
      waitEnds,
      flightSources,
      batches: 0,
    };
    const first = await predict(placed, options);
    if (!first) throw new Error("no prediction");
    const track = first.runs[first.centre].track;
    const turned = await loadOrientations(
      placed.system,
      keplerSource,
      contactInstants("Kerbin", [track], BASE_UT, 60),
    );
    const system = SolarSystem.of(placed)?.withOrientations(turned);
    if (!system) throw new Error("no system");
    /* The probe's system holds fewer bodies than the game's, and a body it does not hold has no place, so the comms Topics are cut to the bodies it has. */
    const held = new Set(base.bodies.map((b) => b.name));
    const bodies = fixture.comms.occlusion.bodies.filter(
      (b: { name: string }) => held.has(b.name),
    );
    const indices = new Set(bodies.map((b: { index: number }) => b.index));
    /* The capture was taken before the plugin read the save's craft in the editor, so the Mun Probe's node is written from the save by hand. */
    const data = raCommsInputFrom(
      {
        ...fixture.comms.model,
        nodes: [...fixture.comms.model.nodes, fixture.comms.relayNode],
        occluders: fixture.comms.model.occluders.filter(
          (o: { bodyIndex: number }) => indices.has(o.bodyIndex),
        ),
      },
      fixture.comms.antennaFigures,
    );
    const world = contactWorld({
      bodyName: "Kerbin",
      occlusion: wrapTopicPayload("comms.occlusion", {
        ...fixture.comms.occlusion,
        bodies,
      }),
      stations: wrapTopicPayload(
        "comms.groundStations",
        fixture.comms.groundStations,
      ),
      antenna: true,
      link: raCommsModel.configure(data?.value),
      relays: [{ id: RELAY, name: "Mun Probe", about: "Mun" }],
    });
    if (typeof world === "string") throw new Error(world);
    const contacts = sweepContacts({ ...world, system }, track, BASE_UT);
    const second = await predict(
      { ...placed, linkRate: contacts.linkRate },
      options,
    );
    if (!second) throw new Error("no prediction");
    return { run: second.runs[second.centre], contacts };
  };
});

/** Seconds between two run times a sweep finds the craft in contact, and seconds of that through the first of the other craft. */
const routed = (contacts: PlanningContacts, from: number, to: number) => {
  const within = (spans: PlanningContacts["spans"]) =>
    spans
      .filter((x) => x.inContact)
      .reduce(
        (sum, x) =>
          sum +
          Math.max(
            0,
            Math.min(x.endUt, BASE_UT + to) -
              Math.max(x.startUt, BASE_UT + from),
          ),
        0,
      );
  return {
    contact: within(contacts.spans),
    relay: within(contacts.relays[0]?.spans ?? []),
  };
};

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
  it("drains the craft, and its crew can be lost before the plan ends at either end of what sending costs", async () => {
    await marks("A", "on");
    const run = await fly("on");
    const end = reached(run, "wait") as number;
    const lost = mark(run, "Crew lost");
    expect(reached(run, "start")).toBeLessThan(reached(run, "scan") as number);
    expect(Math.abs(end - PLAN)).toBeLessThan(60);
    expect(at(run, "Out of power")).toBeLessThan(lost?.t as number);
    expect(lost?.possible).toBeUndefined();
    expect(lost?.t).toBeLessThan(end);
  });

  it("turned off by an action group, leaves the crew alive to the end of the plan in the main run, and any loss at the most end is marked possible", async () => {
    await marks("B", "off");
    const main = await fly("off", "main");
    const end = reached(main, "wait") as number;
    const stop = reached(main, "stop") as number;
    expect(stop - (reached(main, "scan") as number)).toBeCloseTo(WAIT_OFF, 0);
    expect(Math.abs(end - PLAN)).toBeLessThan(60);
    expect(at(main, "Out of power") ?? Infinity).toBeGreaterThan(end);
    expect(at(main, "Crew lost") ?? Infinity).toBeGreaterThan(end);
    /* No scanner is on before the first Action group, so no sending is paid for until then at either end. */
    const most = await fly("off", "most");
    expect(at(most, "Out of power") ?? Infinity).toBeGreaterThan(stop);
    const drawn = await fly("off");
    for (const e of drawn.events)
      if (e.text.startsWith("Crew lost") && e.t < end)
        expect(e.possible).toBe(true);
  });
});

describe("with the craft's own link up for the whole flight, as it was in the game", () => {
  const RADAR = "device:2000100:SCANsat:0";

  it("a scanner left on runs the charge out and loses the crew to carbon dioxide inside the plan, each at one time near the game's", async () => {
    const run = await fly("on", "drawn", LINK);
    const end = reached(run, "wait") as number;
    const lost = mark(run, "Crew lost");
    const flat = mark(run, "Out of power");
    console.info(
      `A with the link up: out of power ${flat?.t} to ${flat?.latestT} s (game ${GAME_POWER_OUT}), ${lost?.text} ${lost?.t} to ${lost?.latestT} s (game ${GAME_CREW_LOST}), plan ends ${end} s, not known ${JSON.stringify(run.unknown ?? [])}`,
    );
    expect(lost?.text).toContain("WasteAtmosphere");
    expect(lost?.possible).toBeUndefined();
    expect(lost?.t).toBeLessThan(end);
    expect((lost?.latestT ?? lost?.t ?? 0) - (lost?.t ?? 0)).toBeLessThan(60);
    expect(Math.abs((flat?.t ?? 0) - GAME_POWER_OUT)).toBeLessThan(600);
    expect(Math.abs((lost?.t ?? 0) - GAME_CREW_LOST)).toBeLessThan(1_200);
    expect((run.unknown ?? []).every((u) => u.from > end)).toBe(true);
  });

  it("a scanner turned off stays off, empties the drives, and keeps the crew alive and the power on to the end of the plan", async () => {
    const run = await fly("off", "drawn", LINK);
    const end = reached(run, "wait") as number;
    const stop = reached(run, "stop") as number;
    const flat = mark(run, "Out of power");
    const on = run.devices?.find((d) => d.id === RADAR)?.on ?? [];
    const charge = run.resources?.find((r) => r.t >= PLAN)?.amounts
      .ElectricCharge;
    console.info(
      `B with the link up: radar on ${JSON.stringify(on)}, stop at ${stop} s, out of power ${flat?.t} s (possible ${flat?.possible}), charge at ${PLAN} s ${charge?.current} EC (game 6561), plan ends ${end} s, not known ${JSON.stringify(run.unknown ?? [])}`,
    );
    expect(on).toHaveLength(1);
    expect(on[0].to).toBeCloseTo(stop, 0);
    expect(
      run.resources?.find((r) => r.t >= stop + 3_600)?.amounts["data.toSend"]
        ?.current,
    ).toBeCloseTo(0, 6);
    expect(
      run.events.filter((e) => e.text.startsWith("Crew lost") && e.t < end),
    ).toEqual([]);
    expect(flat?.t ?? Infinity).toBeGreaterThan(end);
    expect((run.unknown ?? []).every((u) => u.from > end)).toBe(true);
  });

  it("costs a scanner left on more than a link that carries all it makes at once", async () => {
    const fast = await fly("on", "drawn", 1);
    const own = await fly("on", "drawn", LINK);
    expect(at(own, "Out of power")).toBeLessThan(
      at(fast, "Out of power") as number,
    );
  });
});

describe("with the route home swept along the flight, through the save's other craft", () => {
  it("a scanner left on is in contact as the game was, part of it through the Mun Probe, and runs the charge out and loses the crew near the game's times", async () => {
    const { run, contacts } = await flyRouted("on");
    const end = reached(run, "wait") as number;
    const lost = mark(run, "Crew lost");
    const flat = mark(run, "Out of power");
    const to = routed(contacts, 840, GAME_POWER_OUT);
    console.info(
      `A routed: in contact ${to.contact} s of ${GAME_POWER_OUT - 840} s to the game's power out, ${to.relay} s of it through the Mun Probe (game 4822 s and 1091 s), out of power ${flat?.t} to ${flat?.latestT} s (game ${GAME_POWER_OUT}), ${lost?.text} ${lost?.t} s (game ${GAME_CREW_LOST}), plan ends ${end} s, not known ${JSON.stringify(contacts.notKnown ?? [])}`,
    );
    expect(to.relay).toBeGreaterThan(600);
    expect(GAME_POWER_OUT - 840 - to.contact).toBeLessThan(300);
    expect(Math.abs((flat?.t ?? 0) - GAME_POWER_OUT)).toBeLessThan(600);
    expect(Math.abs((lost?.t ?? 0) - GAME_CREW_LOST)).toBeLessThan(1_200);
    expect(lost?.t).toBeLessThan(end);
  });
});

describe("with the route home out of contact for a while", () => {
  const RADAR = "device:2000100:SCANsat:0";
  /** The craft's own link, but for nothing between two run seconds. */
  const gap = (from: number, to: number) => [
    { t: 0, megabytesPerSecond: LINK },
    { t: from, megabytesPerSecond: 0 },
    { t: to, megabytesPerSecond: LINK },
    { t: 200_000, megabytesPerSecond: LINK },
  ];
  const radarOn = (run: Prediction["runs"][number]) =>
    run.devices?.find((d) => d.id === RADAR)?.on ?? [];

  it("the radar fills the drives, halts, and scans again when contact returns", async () => {
    const run = await fly("on", "drawn", gap(900, 5_000));
    const spans = radarOn(run);
    console.info(
      `radar on, plan A with no contact 900 to 5000 s: ${JSON.stringify(spans.slice(0, 6))}`,
    );
    /* On when its Action group fires, halted inside the gap once the drives are full, and on again after it. */
    expect(spans[0].from).toBeCloseTo(reached(run, "start") as number, 0);
    expect(spans[0].to).toBeGreaterThan(900);
    expect(spans[0].to).toBeLessThan(5_000);
    expect(spans[1].from).toBeGreaterThanOrEqual(5_000);
    expect(spans[1].from).toBeLessThan(5_060);
    const held = run.resources?.find((r) => r.t >= 4_800)?.amounts[
      "data.toSend"
    ];
    expect(held?.current).toBeCloseTo(held?.max ?? Number.NaN, 6);
  });

  it("a stop that lands while the radar is halted is not heard, so it scans on once there is room and the crew is lost in the plan", async () => {
    const run = await fly("off", "drawn", gap(900, 4_600), 3_400);
    const end = reached(run, "wait") as number;
    const stop = reached(run, "stop") as number;
    const spans = radarOn(run);
    console.info(
      `radar on, plan B with no contact 900 to 4600 s and the stop at ${stop} s: ${JSON.stringify(spans.slice(0, 6))}, out of power ${at(run, "Out of power")} s, crew lost ${at(run, "Crew lost")} s, plan ends ${end} s`,
    );
    expect(spans[0].to).toBeLessThan(stop);
    expect(spans.some((s) => s.from >= 4_600 && s.to > 6_000)).toBe(true);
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
