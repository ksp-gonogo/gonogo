import {
  type PredictionInput,
  SolarSystem,
  type TrackPoint,
} from "@ksp-gonogo/prediction";
import {
  type CommsModel,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  type DelaySample,
  type DelayWorldHeard,
  delayColumnsOf,
  delayTimes,
  delayWorldWith,
} from "../liveRun/delay";
import {
  contactFrame,
  contactsFor,
  contactWorld,
  runDelay,
  runSpans,
} from "./commsContacts";
import {
  type ContactSweepRequest,
  type ContactSweepResponse,
  type ContactWorldInputs,
  createContactSweeper,
  createContactSweepHandler,
} from "./contactSweeps";

const KERBIN = 600_000;
const PERIOD = 21_549.425;
const MU = 3.5316e12;
const RELAY = "vessel:relay";

/*
 * A comms model whose link between the craft and a station carries within
 * 900 km and any other link within 5,200 km, so a flight in low orbit comes
 * into and out of the station's reach and the relay's. It counts the links it
 * is asked about.
 */
const MODEL = `data:text/javascript,${encodeURIComponent(
  "export const model={id:'test.reach',configure:(v)=>({relayIds:v.relayIds,linkAt:(a,b)=>{globalThis.contactSweepSolves=(globalThis.contactSweepSolves??0)+1;const d=Math.hypot(a.position[0]-b.position[0],a.position[1]-b.position[1],a.position[2]-b.position[2]);const direct=(a.id==='craft'||b.id==='craft')&&(a.isGroundStation||b.isGroundStation);const open=d<(direct?v.direct:v.relayed);return{known:true,connected:open,rateBitsPerSecond:open?8e6:null}}})};",
)}`;
const VALUE = { direct: 9e5, relayed: 5.2e6, relayIds: [RELAY] };
const counter = globalThis as { contactSweepSolves?: number };

const turn = (ut: number) => {
  const half = (Math.PI * ut) / PERIOD;
  return [0, 0, Math.sin(half), Math.cos(half)] as const;
};
const R = 5e6;
const speed = Math.sqrt(MU / R);
const relayTable = Array.from({ length: 121 }, (_, i) => {
  const angle = (speed / R) * i * 60;
  return {
    ut: i * 60,
    pos: [R * Math.cos(angle), R * Math.sin(angle), 0] as const,
    vel: [-speed * Math.sin(angle), speed * Math.cos(angle), 0] as const,
  };
});
const orientations = (from: number, to: number) => ({
  Kerbin: Array.from({ length: to - from }, (_, i) => ({
    ut: (from + i) * 60,
    q: turn((from + i) * 60),
  })),
});
const placed: Pick<PredictionInput, "body" | "system"> = {
  body: { name: "Kerbin", radius: KERBIN, mu: MU, rotationPeriod: PERIOD },
  system: {
    ut: 0,
    bodies: [
      { name: "Sun", index: 0, radius: 2.616e8, mu: 1.17e18 },
      {
        name: "Kerbin",
        index: 1,
        parent: "Sun",
        radius: KERBIN,
        mu: MU,
        soi: 8.4e7,
        rotationPeriod: PERIOD,
        initialRotation: 0,
        orbit: {
          sma: 1.36e10,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
        },
      },
    ],
    ephemeris: {
      bodies: {},
      analyticBodies: {},
      vessels: { [RELAY]: relayTable },
      orientations: orientations(0, 61),
    },
  },
};
/* What the provider says after the flights are flown, for the second half of each. */
const added = orientations(61, 121);

/** A flight in a 100 km orbit, one sample a minute for two hours, `phase` degrees round from the station. */
const flight = (phase: number): TrackPoint[] =>
  Array.from({ length: 121 }, (_, i) => ({
    t: i * 60,
    latitude: 0,
    longitude: ((phase + i * 9 + 180) % 360) - 180,
    altitude: 100_000,
  }));

const inputs = (model: ContactWorldInputs["model"]): ContactWorldInputs => ({
  bodyName: "Kerbin",
  occlusion: wrapTopicPayload("comms.occlusion", {
    modelId: "test",
    modelName: "Test",
    bodies: [
      {
        index: 1,
        name: "Kerbin",
        radiusMeters: KERBIN,
        hasAtmosphere: true,
        occludingRadiusMeters: KERBIN * 0.75,
      },
    ],
  } as never),
  stations: wrapTopicPayload("comms.groundStations", {
    stations: [
      {
        id: "ksc",
        name: "KSC",
        bodyName: "Kerbin",
        latitude: 0,
        longitude: 0,
        altitude: 0,
      },
    ],
  } as never),
  links: wrapTopicPayload("comms.editorLinks", {
    signalSpeed: 299_792_458,
    nodes: [],
  } as never),
  relays: [{ id: RELAY, name: "Relay", about: "Kerbin" }],
  antenna: true,
  ...(model ? { model } : {}),
});

/** The world and system the page's own thread would sweep in, from the same inputs. */
const onThePage = async () => {
  const module: { model: CommsModel } = await import(/* @vite-ignore */ MODEL);
  const given = inputs(undefined);
  const world = contactWorld({
    bodyName: given.bodyName,
    occlusion: given.occlusion,
    stations: given.stations,
    links: given.links,
    link: module.model.configure(VALUE),
    relays: given.relays,
    antenna: true,
  });
  if (typeof world === "string") throw new Error(world);
  const system = SolarSystem.of(placed)?.withOrientations(added);
  if (!system) throw new Error("no system");
  return { ...world, system };
};

/** A handler with every message crossing a structured clone, and the answers it posted. */
const served = (builtins?: readonly CommsModel[]) => {
  const answers: ContactSweepResponse[] = [];
  const waiting: (() => void)[] = [];
  const handle = createContactSweepHandler((response) => {
    answers.push(structuredClone(response));
    for (const told of waiting.splice(0)) told();
  }, builtins);
  return {
    answers,
    send: (request: ContactSweepRequest) => handle(structuredClone(request)),
    /** Settles once `count` answers are in. */
    until: async (count: number) => {
      while (answers.length < count)
        await new Promise<void>((told) => waiting.push(told));
    },
  };
};

const sweepOf = (id: number, track: TrackPoint[], reading: boolean) =>
  ({
    type: "sweep",
    id,
    round: 1,
    world: 1,
    track,
    baseUt: 0,
    delayEvery: 120,
    reading,
  }) as const;

describe("the contact worker's sweeps", () => {
  it("answer what the page's own thread finds for the same inputs: the contacts of the run the tiles read, a drawn run's stretches, and each run's delay", async () => {
    const { answers, send, until } = served();
    send({ type: "placed", round: 1, placed });
    send({ type: "orientations", round: 1, added });
    send({
      type: "world",
      round: 1,
      world: 1,
      inputs: inputs({ module: { url: MODEL, export: "model" }, value: VALUE }),
    });
    send(sweepOf(7, flight(0), true));
    send(sweepOf(8, flight(40), false));
    await until(2);

    const world = await onThePage();
    const page = (track: TrackPoint[]) => {
      const frame = contactFrame(world, 0);
      return { frame, track };
    };
    const read = page(flight(0));
    const contacts = contactsFor(world, "Kerbin", read.track, 0, read.frame);
    const drawn = page(flight(40));
    const spans = runSpans(world, drawn.track, 0, drawn.frame);

    expect(contacts.spans.length).toBeGreaterThan(2);
    expect(contacts.relays[0].spans.some((s) => s.inContact)).toBe(true);
    expect(spans.length).toBeGreaterThan(2);
    expect(
      runDelay(world, read.track, 0, 120, read.frame).some(
        (d) => d.seconds !== null,
      ),
    ).toBe(true);
    expect(answers).toEqual([
      {
        type: "swept",
        id: 7,
        contacts: structuredClone(contacts),
        delay: runDelay(world, read.track, 0, 120, read.frame),
      },
      {
        type: "swept",
        id: 8,
        spans,
        delay: runDelay(world, drawn.track, 0, 120, drawn.frame),
      },
    ]);
  });

  it("sweep the run the tiles read before the drawn runs that wait, and answer nothing for a round that ended", async () => {
    const { answers, send, until } = served();
    send({ type: "placed", round: 1, placed });
    send({
      type: "world",
      round: 1,
      world: 1,
      inputs: inputs({ module: { url: MODEL, export: "model" }, value: VALUE }),
    });
    send(sweepOf(1, flight(0), false));
    send(sweepOf(2, flight(10), false));
    send(sweepOf(3, flight(20), true));
    await until(1);
    send({ type: "end", round: 1 });
    await until(3);
    const solved = counter.contactSweepSolves;
    await new Promise((r) => setTimeout(r, 20));

    /* The first drawn run was being swept when the others arrived; the read run went ahead of the drawn run still waiting. */
    expect(answers.map((a) => [a.type, a.id])).toEqual([
      ["swept", 1],
      ["dropped", 2],
      ["dropped", 3],
    ]);
    expect(counter.contactSweepSolves).toBe(solved);

    const later = served();
    later.send({ type: "placed", round: 1, placed });
    later.send({
      type: "world",
      round: 1,
      world: 1,
      inputs: inputs({ module: { url: MODEL, export: "model" }, value: VALUE }),
    });
    later.send(sweepOf(1, flight(0), false));
    later.send(sweepOf(2, flight(10), false));
    later.send(sweepOf(3, flight(20), true));
    later.send(sweepOf(4, flight(30), false));
    later.send({ type: "drop", ids: [2, 9] });
    await later.until(4);
    /* The drawn run dropped while it waited is answered at once and never swept. */
    expect(later.answers.map((a) => [a.type, a.id])).toEqual([
      ["dropped", 2],
      ["swept", 1],
      ["swept", 3],
      ["swept", 4],
    ]);
  });

  it("set up a comms model the app carries by its id, and say why a sweep could not be made", async () => {
    const carried: CommsModel = {
      id: "test.carried",
      configure: () => ({
        linkAt: () => ({
          known: true,
          connected: true,
          rateBitsPerSecond: null,
        }),
      }),
    };
    const { answers, send, until } = served([carried]);
    send({ type: "placed", round: 1, placed });
    send({ type: "orientations", round: 1, added });
    send({
      type: "world",
      round: 1,
      world: 1,
      inputs: inputs({ builtin: "test.carried", value: {} }),
    });
    send({
      type: "world",
      round: 1,
      world: 2,
      inputs: inputs({ builtin: "test.missing", value: {} }),
    });
    send(sweepOf(1, flight(0), false));
    send({ ...sweepOf(2, flight(0), false), world: 2 });
    send({ ...sweepOf(3, flight(0), false), world: 9 });
    await until(3);
    expect(answers[0]).toMatchObject({
      type: "swept",
      id: 1,
      spans: [{ startUt: 0, endUt: 7200, inContact: true }],
    });
    expect(answers[1]).toEqual({
      type: "error",
      id: 2,
      message: "no comms model test.missing is carried",
    });
    expect(answers[2]).toEqual({ type: "dropped", id: 3 });
  });
});

describe("a contact sweeper over a worker", () => {
  it("answers each sweep with what the worker found, nothing for one that could not be made, and nothing once its round has ended", async () => {
    const said: string[] = [];
    const listeners: ((event: { data: ContactSweepResponse }) => void)[] = [];
    const handle = createContactSweepHandler((response) => {
      const data = structuredClone(response);
      for (const listener of listeners) listener({ data });
    });
    const posted: ContactSweepRequest["type"][] = [];
    const sweeper = createContactSweeper(
      {
        postMessage: (message) => {
          posted.push(message.type);
          handle(structuredClone(message));
        },
        addEventListener: (_type, listener) => {
          listeners.push(listener);
        },
        terminate: () => {},
      },
      (message) => said.push(message),
    );
    const round = sweeper.round();
    round.placed(placed);
    round.orientations(added);
    const good = round.world(
      inputs({ module: { url: MODEL, export: "model" }, value: VALUE }),
    );
    const bad = round.world(
      inputs({ module: { url: MODEL, export: "absent" }, value: VALUE }),
    );
    const ask = { track: flight(0), baseUt: 0, delayEvery: 120 };
    const [read, failed] = await Promise.all([
      round.sweep(good, { ...ask, reading: true }).answer,
      round.sweep(bad, { ...ask, reading: false }).answer,
    ]);
    expect(read?.contacts?.state).toBe("ready");
    expect(read?.spans).toBeUndefined();
    expect(failed).toBeUndefined();
    expect(said).toEqual([`${MODEL} has no comms model absent`]);

    round.end();
    round.end();
    expect(
      await round.sweep(good, { ...ask, reading: true }).answer,
    ).toBeUndefined();
    round.orientations(added);
    expect(posted).toEqual([
      "places",
      "placed",
      "orientations",
      "world",
      "world",
      "sweep",
      "sweep",
      "end",
    ]);
  });
});

describe("the live run's delay pass in the contact worker", () => {
  const OWN = "vessel:own";
  const KSC = "ground:ksc";
  const open = (a: string, b: string) => ({
    a,
    b,
    horizonUt: value("ut", 7200),
    windows: [{ openUt: null, closeUt: null }],
    retargetWindows: [],
    lowConfidence: false,
  });
  const heard: DelayWorldHeard = {
    ownId: OWN,
    contacts: {
      horizonUt: value("ut", 7200),
      /* The plan holds no link straight to the station, so the route home is through the relay. */
      pairs: [open(OWN, RELAY), open(RELAY, KSC)],
    },
    stations: {
      stations: [
        {
          id: "ksc",
          name: "KSC",
          bodyName: "Kerbin",
          latitude: 0,
          longitude: 0,
          altitude: 0,
        },
      ],
    },
    catalog: { entries: [] },
    bodies: {
      bodies: [{ index: 1, name: "Kerbin", radius: value("m", KERBIN) }],
    },
    signalSpeed: 299_792_458,
  };
  const r = KERBIN + 100_000;
  const rate = Math.sqrt(MU / r) / r;
  const samples: DelaySample[] = Array.from({ length: 121 }, (_, i) => ({
    t: i * 60,
    body: "Kerbin",
    state: {
      position: [r * Math.cos(rate * i * 60), r * Math.sin(rate * i * 60), 0],
      velocity: [0, 0, 0],
    },
    propulsion: { currentThrust: 0 },
  }));
  const relays = {
    vessels: [
      {
        name: RELAY,
        about: "Kerbin",
        orbit: {
          sma: R,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
        },
      },
    ],
  };

  /*
   * The Mun as the provider places it, a quarter of a turn on from where its
   * own orbit puts it, so a pass made without the provider's places answers
   * other delays. The relay is about the Mun.
   */
  const MUN_SMA = 1.2e7;
  const munTable = (turned: number) =>
    Array.from({ length: 121 }, (_, i) => {
      const angle = turned + (Math.sqrt(MU / MUN_SMA) / MUN_SMA) * i * 60;
      return {
        ut: i * 60,
        pos: [MUN_SMA * Math.cos(angle), MUN_SMA * Math.sin(angle), 0] as const,
        vel: [0, 0, 0] as const,
      };
    });
  const withMun = (
    tables?: Record<string, ReturnType<typeof munTable>>,
  ): Pick<PredictionInput, "body" | "system"> => {
    if (!placed.system?.ephemeris) throw new Error("no places");
    return {
      body: placed.body,
      system: {
        ...placed.system,
        bodies: [
          ...placed.system.bodies,
          {
            name: "Mun",
            index: 2,
            parent: "Kerbin",
            radius: 2e5,
            mu: 6.5e10,
            soi: 2.4e6,
            orbit: {
              sma: MUN_SMA,
              ecc: 0,
              inc: 0,
              lan: 0,
              argPe: 0,
              meanAnomalyAtEpoch: 0,
              epoch: 0,
            },
          },
        ],
        ephemeris: {
          ...placed.system.ephemeris,
          bodies: tables ?? {},
          analyticBodies: tables ?? {},
        },
      },
    };
  };
  const aboutMun = {
    vessels: [{ ...relays.vessels[0], about: "Mun" }],
  };

  it("is sent the provider's places once for as many rounds and passes as are among them, and answers as a worker sent them every time", async () => {
    const times = delayTimes(samples, 7200);
    const askAmong = (among: Pick<PredictionInput, "body" | "system">) => ({
      world: heard,
      samples,
      times,
      placed: among,
      turns: added,
      baseUt: 0,
      relays: aboutMun,
    });

    /* A worker sent every `placed` whole, as one that holds no places is. */
    const whole = served();
    const tables = { Mun: munTable(Math.PI / 2) };
    const later = { Mun: munTable(Math.PI) };
    whole.send({ type: "delay", id: 1, ...askAmong(withMun(tables)) });
    whole.send({ type: "delay", id: 2, ...askAmong(withMun(later)) });
    whole.send({ type: "delay", id: 3, ...askAmong(withMun()) });
    await whole.until(3);
    const [first, second, none] = whole.answers.map((a) =>
      a.type === "delayed" ? a.delay : undefined,
    );
    expect(first && "t" in first && first.seconds.some((s) => s > 0)).toBe(
      true,
    );
    expect(second).not.toEqual(first);
    expect(none).not.toEqual(first);

    const listeners: ((event: { data: ContactSweepResponse }) => void)[] = [];
    const handle = createContactSweepHandler((response) => {
      const data = structuredClone(response);
      for (const listener of listeners) listener({ data });
    });
    const posted: ContactSweepRequest[] = [];
    const sweeper = createContactSweeper({
      postMessage: (message) => {
        const copy = structuredClone(message);
        posted.push(copy);
        handle(copy);
      },
      addEventListener: (_type, listener) => {
        listeners.push(listener);
      },
      terminate: () => {},
    });
    const among = withMun(tables);
    sweeper.round().placed(among);
    sweeper.round().placed({ ...among });
    /* The second pass is asked for, among newer places, while the first still waits its turn. */
    const answers = await Promise.all([
      sweeper.delay(askAmong(among)),
      sweeper.delay(askAmong(withMun(later))),
      sweeper.delay(askAmong(among)),
    ]);
    expect(answers.map((a) => a.delay)).toEqual([first, second, first]);

    expect(posted.map((m) => m.type)).toEqual([
      "places",
      "placed",
      "placed",
      "delay",
      "places",
      "delay",
      "places",
      "delay",
    ]);
    for (const message of posted) {
      if (message.type !== "placed" && message.type !== "delay") continue;
      expect(message.placed.system?.ephemeris?.bodies).toEqual({});
      expect(message.placed.system?.ephemeris?.analyticBodies).toEqual({});
    }
  });

  it("answers what the page's own thread works out for the same inputs, and nothing where the bodies are not placed", async () => {
    const { answers, send, until } = served();
    const times = delayTimes(samples, 7200);
    const ask = {
      type: "delay",
      world: heard,
      model: { module: { url: MODEL, export: "model" }, value: VALUE },
      samples,
      times,
      placed,
      turns: added,
      baseUt: 0,
      relays,
    } as const;
    send({ ...ask, id: 5 });
    send({
      ...ask,
      id: 6,
      placed: { body: placed.body },
    });
    await until(2);

    const module: { model: CommsModel } = await import(
      /* @vite-ignore */ MODEL
    );
    const system = SolarSystem.of(placed)?.withOrientations(added);
    if (!system) throw new Error("no system");
    const unworded = new Set<string>();
    const page = delayColumnsOf(
      delayWorldWith(heard, module.model.configure(VALUE)),
      samples,
      times,
      system,
      0,
      relays,
      (reason) => unworded.add(reason),
    );
    if (!("t" in page)) throw new Error(page.notKnown);
    expect(page.t).toHaveLength(121);
    expect(page.seconds.some((seconds) => seconds > 0)).toBe(true);
    expect(page.route.some((route) => route.includes(RELAY))).toBe(true);
    expect(answers).toEqual([
      { type: "delayed", id: 5, delay: page, unworded: [...unworded] },
      { type: "delayed", id: 6, delay: undefined, unworded: [] },
    ]);
  });
});
