import { SolarSystem, type TrackPoint } from "@ksp-gonogo/prediction";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  type ContactRelay,
  type ContactWorld,
  contactBands,
  contactFrame,
  contactInstants,
  contactSeries,
  contactsFor,
  contactWorld,
  hasAntenna,
  orientationGridSeconds,
  runDelay,
  runSpans,
  sweepContacts,
  uncertainSpans,
} from "./commsContacts";

const KERBIN = 600_000;

const world = (over: Partial<ContactWorld> = {}): ContactWorld => ({
  body: "Kerbin",
  radius: KERBIN,
  occludingRadius: KERBIN * 0.75,
  stations: [{ name: "KSC", latitude: 0, longitude: 0, altitude: 0 }],
  occluders: [],
  hasAntenna: true,
  ...over,
});

/** A circular equatorial orbit at 100 km, in the body-fixed frame, one sample every ten seconds, advancing 1 degree of longitude a sample. */
const orbit = (samples: number): TrackPoint[] =>
  Array.from({ length: samples }, (_, i) => ({
    t: i * 10,
    latitude: 0,
    longitude: ((i + 180) % 360) - 180,
    altitude: 100_000,
  }));

describe("sweepContacts", () => {
  it("loses contact when the craft passes behind the body and regains it", () => {
    const contacts = sweepContacts(world(), orbit(361), 1000);
    expect(contacts.state).toBe("ready");
    expect(contacts.spans.map((s) => s.inContact)).toEqual([true, false, true]);
    const [, gap] = contacts.spans;
    // Line of sight from a station on the equator at longitude 0 to a craft at 100 km, over a body occluding 0.75 radii, closes well before the far side.
    expect(gap.endUt - gap.startUt).toBeGreaterThan(1000);
    expect(contacts.longestGapSeconds).toBe(gap.endUt - gap.startUt);
    expect(contacts.contactSeconds + contacts.longestGapSeconds).toBeCloseTo(
      3600,
      6,
    );
  });

  it("counts a stretch between two samples further apart than the sweep's spacing as not known, never in contact", () => {
    const day = 86_400;
    const track: TrackPoint[] = [
      ...orbit(361),
      { t: 3600 + 9 * day, latitude: 0, longitude: 0, altitude: 100_000 },
    ];
    const contacts = sweepContacts(world(), track, 0);
    expect(contacts.notKnown).toEqual([{ from: 3600, to: 3600 + 9 * day }]);
    expect(contacts.contactSeconds).toBeLessThan(3600);
    expect(contacts.coveredSeconds).toBeCloseTo(3600, 6);
  });

  it("places an edge between samples, not on one", () => {
    const [first] = sweepContacts(world(), orbit(361), 0).spans;
    expect(first.endUt % 10).not.toBe(0);
  });

  it("holds contact for a craft that stays over the station", () => {
    const track = Array.from({ length: 5 }, (_, i) => ({
      t: i * 10,
      latitude: 0,
      longitude: 0,
      altitude: 70_000 + i * 1000,
    }));
    const contacts = sweepContacts(world(), track, 0);
    expect(contacts.spans).toHaveLength(1);
    expect(contacts.spans[0].inContact).toBe(true);
    expect(contacts.longestGapSeconds).toBe(0);
  });

  it("stops at the last sample about the launch body when there is no solar system, and says the flight goes on", () => {
    const track: TrackPoint[] = [
      ...orbit(3),
      { t: 30, latitude: 0, longitude: 0, altitude: 1, body: "Mun" },
    ];
    const contacts = sweepContacts(world(), track, 0);
    expect(contacts.flightEnds).toBe(true);
    expect(contacts.spans.at(-1)?.endUt).toBe(20);
  });

  it("predicts nothing for a craft with no antenna", () => {
    const contacts = sweepContacts(world({ hasAntenna: false }), orbit(10), 0);
    expect(contacts.state).toBe("no-antenna");
    expect(contacts.spans).toEqual([]);
  });

  it("loses contact beyond a station's stated reach, and applies none when it states none", () => {
    const track = Array.from({ length: 5 }, (_, i) => ({
      t: i * 10,
      latitude: 0,
      longitude: 0,
      altitude: 50_000 + i * 100_000,
    }));
    /* The craft climbs straight up from the station: it is 50 km away, then 450 km. */
    const limited = sweepContacts(
      world({
        stations: [
          {
            name: "KSC",
            latitude: 0,
            longitude: 0,
            altitude: 0,
            reach: 200_000,
          },
        ],
      }),
      track,
      0,
    );
    expect(limited.spans.map((s) => s.inContact)).toEqual([true, false]);
    expect(limited.spans[1].startUt).toBeGreaterThan(10);
    expect(limited.spans[1].startUt).toBeLessThan(20);
    const none = sweepContacts(world(), track, 0);
    expect(none.spans.map((s) => s.inContact)).toEqual([true]);
    const zero = sweepContacts(
      world({
        stations: [
          { name: "KSC", latitude: 0, longitude: 0, altitude: 0, reach: 0 },
        ],
      }),
      track,
      0,
    );
    expect(zero.spans.map((s) => s.inContact)).toEqual([false]);
  });

  it("takes the short way across the antimeridian", () => {
    const track: TrackPoint[] = [
      { t: 0, latitude: 0, longitude: 179, altitude: 100_000 },
      { t: 10, latitude: 0, longitude: -179, altitude: 100_000 },
    ];
    const contacts = sweepContacts(
      world({
        stations: [{ name: "Far", latitude: 0, longitude: 180, altitude: 0 }],
      }),
      track,
      0,
    );
    expect(contacts.spans.map((s) => s.inContact)).toEqual([true]);
  });
});

describe("the bands of a sweep", () => {
  const contacts = sweepContacts(world(), orbit(361), 500);
  it("shades each stretch out of contact, with how it begins and ends", () => {
    const bands = contactBands(contacts);
    expect(bands).toEqual([
      {
        startUt: contacts.spans[1].startUt,
        endUt: contacts.spans[1].endUt,
        label: "Loss of signal: behind Kerbin",
        endLabel: "Acquisition of signal",
        tone: "no-go",
        routine: true,
      },
    ]);
  });

  const base = {
    ...contacts,
    spans: [
      { startUt: 0, endUt: 100, inContact: false },
      { startUt: 100, endUt: 200, inContact: true },
      { startUt: 200, endUt: 300, inContact: false },
    ],
  };

  it("claims no loss at the start and no acquisition for a stretch still open at the end", () => {
    expect(contactBands(base)).toEqual([
      {
        startUt: 0,
        endUt: 100,
        label: "No contact",
        endLabel: "Acquisition of signal",
        tone: "no-go",
        routine: true,
      },
      {
        startUt: 200,
        endUt: 300,
        label: "Loss of signal: behind Kerbin",
        endLabel: "No acquisition in the plan",
        open: true,
        tone: "no-go",
        routine: true,
      },
    ]);
  });

  it("ends a stretch where the prediction does, and leaves it closed, when the flight goes on", () => {
    const last = contactBands({ ...base, flightEnds: true }).at(-1);
    expect(last).toMatchObject({ endLabel: "Contact prediction ends" });
    expect(last?.open).toBeUndefined();
  });
});

describe("contactWorld", () => {
  const occlusion = {
    modelId: "commnet",
    modelName: "CommNet",
    bodies: [
      {
        index: 1,
        name: "Kerbin",
        radiusMeters: value("m", KERBIN),
        hasAtmosphere: true,
        occludingRadiusMeters: value("m", KERBIN * 0.75),
      },
    ],
  };
  const stations = {
    stations: [
      {
        id: "ksc",
        name: "KSC",
        bodyName: "Kerbin",
        latitude: value("°", -0.1),
        longitude: value("°", -74.5),
        altitude: value("m", 0),
      },
      {
        id: "mun",
        name: "Mun",
        bodyName: "Mun",
        latitude: value("°", 0),
        longitude: value("°", 0),
        altitude: value("m", 0),
      },
    ],
  };
  it("keeps the stations on the launch body", () => {
    const w = contactWorld({
      bodyName: "Kerbin",
      occlusion,
      stations,
      antenna: true,
    });
    expect(typeof w).toBe("object");
    expect((w as ContactWorld).stations.map((s) => s.name)).toEqual(["KSC"]);
    expect((w as ContactWorld).occludingRadius).toBe(KERBIN * 0.75);
  });
  it("takes a station's height as the game gives it, and none where the game gave none", () => {
    const heightOf = (altitude: unknown) =>
      (
        contactWorld({
          bodyName: "Kerbin",
          occlusion,
          stations: {
            stations: [{ ...stations.stations[0], altitude }],
          } as typeof stations,
          antenna: true,
        }) as ContactWorld
      ).stations[0].altitude;
    expect(heightOf(value("m", 75.5))).toBe(75.5);
    expect(heightOf(value("m", 0))).toBe(0);
    expect(heightOf(null)).toBeUndefined();
    expect(heightOf(undefined)).toBeUndefined();
  });
  it("takes a station's reach from the editor links by its id", () => {
    const w = contactWorld({
      bodyName: "Kerbin",
      occlusion,
      stations,
      links: {
        nodes: [{ id: "ksc", name: "KSC", reachMeters: value("m", 2.5e6) }],
        craft: [],
      },
      antenna: true,
    }) as ContactWorld;
    expect(w.stations[0].reach).toBe(2.5e6);
  });
  it("names what is missing", () => {
    expect(
      contactWorld({
        bodyName: "Kerbin",
        occlusion: undefined,
        stations,
        antenna: true,
      }),
    ).toBe("no-model");
    expect(
      contactWorld({
        bodyName: "Kerbin",
        occlusion,
        stations: { stations: [] },
        antenna: true,
      }),
    ).toBe("no-stations");
    expect(contactsFor("no-model", "Kerbin", [], 0).state).toBe("no-model");
  });
});

describe("hasAntenna", () => {
  it("finds a transmitter or an antenna module, and not a deployable one alone", () => {
    expect(hasAntenna([{ modules: ["ModuleCommand"] }] as never)).toBe(false);
    expect(
      hasAntenna([{ modules: ["ModuleDeployableAntenna"] }] as never),
    ).toBe(false);
    expect(hasAntenna([{ modules: ["ModuleDataTransmitter"] }] as never)).toBe(
      true,
    );
    expect(hasAntenna([{ modules: ["ModuleCustomAntenna"] }] as never)).toBe(
      true,
    );
  });
});

describe("delay and the contact chart", () => {
  it("states the longest one-way delay to the nearest station that reaches the craft", () => {
    const track = [0, 10, 20].map((t, i) => ({
      t,
      latitude: 0,
      longitude: 0,
      altitude: 50_000 * (i + 1),
    }));
    const contacts = sweepContacts(world({ signalSpeed: 100_000 }), track, 0);
    expect(contacts.maxDelaySeconds).toBeCloseTo(1.5, 9);
    expect(sweepContacts(world(), track, 0).maxDelaySeconds).toBeUndefined();
  });

  it("names the nearest station that reaches the craft as the one whose link carries it", () => {
    const two = world({
      stations: [
        { name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
        { name: "Far side", latitude: 0, longitude: 180, altitude: 0 },
      ],
    });
    const contacts = sweepContacts(two, orbit(361), 0);
    const carriers = new Set(contacts.trace.map((p) => p.carrier));
    expect(carriers.has(0)).toBe(true);
    expect(carriers.has(1)).toBe(true);
    /* The craft over the near station is carried by it, and the far one's link carries it half a lap on. */
    expect(contacts.trace[0].carrier).toBe(0);
    expect(contacts.trace[180].carrier).toBe(1);
  });

  it("cuts the distance line into the links that carry it and the stretches out of contact", () => {
    const contacts = sweepContacts(world(), orbit(361), 0);
    const series = contactSeries(contacts, 0);
    expect(series?.rows.map((r) => r.label)).toEqual(["KSC"]);
    const kinds = series?.line.map((l) => l.carrier);
    expect(kinds).toContain(0);
    expect(kinds).toContain(undefined);
    expect(series?.noContact.x.length).toBeGreaterThan(0);
    expect(series?.top).toBeGreaterThan(0);
    /* The pieces meet: each starts from the sample before it. */
    const out = series?.line.find((l) => l.carrier === undefined);
    expect(out?.points.x.length).toBeGreaterThan(1);
  });
});

describe("the spread of the drawn runs", () => {
  const span = (a: number, b: number, inContact: boolean) => ({
    startUt: a,
    endUt: b,
    inContact,
  });
  it("marks the stretches the runs disagree on, and nothing where they agree", () => {
    const uncertain = uncertainSpans([
      [span(0, 50, true), span(50, 100, false)],
      [span(0, 60, true), span(60, 100, false)],
      [span(0, 40, true), span(40, 100, false)],
    ]);
    expect(uncertain).toEqual([{ from: 40, to: 60 }]);
    expect(
      uncertainSpans([[span(0, 100, true)], [span(0, 100, true)]]),
    ).toEqual([]);
    expect(uncertainSpans([[span(0, 100, true)]])).toEqual([]);
  });

  it("sweeps a drawn run for contact alone", () => {
    const spans = runSpans(world(), orbit(361), 0);
    expect(spans.map((s) => s.inContact)).toEqual([true, false, true]);
    expect(runSpans(world({ hasAntenna: false }), orbit(361), 0)).toEqual([]);
  });
});

describe("delay samples", () => {
  it("lists the one-way delay along the flight, null where no station reaches the craft", () => {
    const w = world({ signalSpeed: 1_000_000 });
    const contacts = sweepContacts(w, orbit(361), 0);
    expect(contacts.delay.length).toBeGreaterThan(10);
    expect(contacts.delay.some((d) => d.seconds === null)).toBe(true);
    expect(
      contacts.delay.every((d) => d.seconds === null || d.seconds > 0),
    ).toBe(true);
    expect(sweepContacts(world(), orbit(361), 0).delay).toEqual([]);
  });

  it("samples a drawn run at the pace asked for", () => {
    const w = world({ signalSpeed: 1_000_000 });
    const every = runDelay(w, orbit(361), 100, 60);
    expect(every.length).toBeGreaterThan(55);
    expect(every.length).toBeLessThan(65);
    expect(every[0].ut).toBe(100);
    expect(runDelay(world(), orbit(361), 0, 60)).toEqual([]);
  });
});

describe("sweepContacts with the provider's orientation", () => {
  const PERIOD = 21_549.425;
  const bodies = [
    { name: "Sun", index: 0, radius: 2.616e8, mu: 1.17e18 },
    {
      name: "Kerbin",
      index: 1,
      parent: "Sun",
      radius: KERBIN,
      mu: 3.5316e12,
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
  ];
  const turnAt = (ut: number, period: number) => {
    const half = (Math.PI * ut) / period;
    return [0, 0, Math.sin(half), Math.cos(half)] as const;
  };
  const sampled = (period: number) => ({
    Kerbin: Array.from({ length: 121 }, (_, i) => ({
      ut: i * 60,
      q: turnAt(i * 60, period),
    })),
  });
  const systemWith = (orientations?: ReturnType<typeof sampled>) =>
    new SolarSystem("Kerbin", bodies, 0, {
      bodies: {},
      analyticBodies: {},
      vessels: {},
      ...(orientations ? { orientations } : {}),
    });
  const withSystem = (system: SolarSystem) =>
    world({
      system,
      occluders: [
        { name: "Kerbin", radius: KERBIN, occludingRadius: KERBIN * 0.75 },
      ],
    });
  const overStation: TrackPoint[] = Array.from({ length: 61 }, (_, i) => ({
    t: i * 60,
    latitude: 0,
    longitude: 0,
    altitude: 100_000,
  }));

  it("keeps a craft over its station when the provider turns the body as the craft turns", () => {
    const contacts = sweepContacts(
      withSystem(systemWith(sampled(PERIOD))),
      overStation,
      0,
    );
    expect(contacts.spans.map((s) => s.inContact)).toEqual([true]);
    expect(contacts.notKnown).toBeUndefined();
  });

  it("turns the craft's ground track and the stations together, whatever way the provider turns the body", () => {
    const track: TrackPoint[] = Array.from({ length: 61 }, (_, i) => ({
      t: i * 60,
      latitude: 0,
      longitude: 120 - i * 3,
      altitude: 100_000,
    }));
    const spans = (period: number) =>
      sweepContacts(
        withSystem(systemWith(sampled(period))),
        track,
        0,
      ).spans.map((s) => [s.inContact, s.startUt, s.endUt]);
    const turnedBack = spans(-PERIOD);
    const turnedOn = spans(PERIOD);
    expect(turnedBack.length).toBe(turnedOn.length);
    turnedBack.forEach((span, i) => {
      expect(span[0]).toBe(turnedOn[i][0]);
      expect(span[1]).toBeCloseTo(turnedOn[i][1] as number, 0);
      expect(span[2]).toBeCloseTo(turnedOn[i][2] as number, 0);
    });
  });

  it("does not know the stations where the provider gives no orientation", () => {
    const contacts = sweepContacts(withSystem(systemWith()), overStation, 0);
    expect(contacts.spans.map((s) => s.inContact)).toEqual([false]);
    expect(contacts.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(contacts.coveredSeconds).toBe(0);
    expect(contacts.lossCount).toBe(0);
    expect(contacts.longestGapSeconds).toBe(0);
  });
});

describe("a station's height with no comms model", () => {
  it("does not know contact with a station the game gave no height for, by line of sight alone", () => {
    const c = sweepContacts(
      world({ stations: [{ name: "KSC", latitude: 0, longitude: 0 }] }),
      orbit(361),
      0,
    );
    expect(c.spans.map((s) => s.inContact)).toEqual([false]);
    expect(c.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(c.coveredSeconds).toBe(0);
  });

  it("stands a station at its height above the body's radius", () => {
    /* A craft level with the top of a station 150 km high is in its sight a quarter of the way round, where one on the sphere has lost it. */
    const quarter: TrackPoint[] = [
      { t: 0, latitude: 0, longitude: 0, altitude: 150_000 },
      { t: 10, latitude: 0, longitude: 70, altitude: 150_000 },
    ];
    const seenFrom = (altitude: number) =>
      sweepContacts(
        world({
          occludingRadius: KERBIN,
          stations: [{ name: "KSC", latitude: 0, longitude: 0, altitude }],
        }),
        quarter,
        0,
      ).spans.map((s) => s.inContact);
    expect(seenFrom(0)).toEqual([true, false]);
    expect(seenFrom(150_000)).toEqual([true]);
  });
});

describe("contactInstants", () => {
  const every10 = () => 10;

  it("names the launch body about every sample and a moon about the samples about it, on each body's grid", () => {
    const track: TrackPoint[] = [
      { t: 0, latitude: 0, longitude: 0, altitude: 0 },
      { t: 2, latitude: 0, longitude: 0, altitude: 0 },
      { t: 6, latitude: 0, longitude: 0, altitude: 0, body: "Mun" },
      { t: 8, latitude: 0, longitude: 0, altitude: 0, body: "Mun" },
      { t: 12, latitude: 0, longitude: 0, altitude: 0, body: "Mun" },
    ];
    expect(contactInstants("Kerbin", [track], 1000, 30, every10)).toEqual({
      Kerbin: [1000, 1010, 1020],
      Mun: [1000, 1010, 1020],
    });
  });

  it("grows with the span the runs cover, not with how many samples they hold", () => {
    /* Forty drawn runs, each sampled every 5 s and each offset from the next, over the eleven and a half hours of a flight to the Mun. */
    const span = 41_754;
    const tracks = Array.from({ length: 40 }, (_, run) =>
      Array.from(
        { length: Math.floor(span / 5) },
        (_, i): TrackPoint => ({
          t: i * 5 + run * 0.1237,
          latitude: 0,
          longitude: 0,
          altitude: 0,
          ...(i * 5 > span / 2 ? { body: "Mun" } : {}),
        }),
      ),
    );
    const kerbinGrid = orientationGridSeconds(21_549.425);
    const munGrid = orientationGridSeconds(138_984.38);
    const wanted = contactInstants("Kerbin", tracks, 375, 30, (body) =>
      body === "Kerbin" ? kerbinGrid : munGrid,
    );
    expect(wanted.Kerbin.length).toBeLessThanOrEqual(span / kerbinGrid + 3);
    expect(wanted.Mun.length).toBeLessThanOrEqual(span / 2 / munGrid + 3);
    expect(wanted.Kerbin[0]).toBeLessThanOrEqual(375);
    expect(wanted.Kerbin.at(-1)).toBeGreaterThanOrEqual(375 + span);
  });
});

describe("orientationGridSeconds", () => {
  it("is a 64th of the body's turn, and a minute for a body whose turn is not listed", () => {
    expect(orientationGridSeconds(6_400)).toBe(100);
    expect(orientationGridSeconds(undefined)).toBe(60);
    expect(orientationGridSeconds(0)).toBe(60);
  });
});

describe("contactBands with stretches not known", () => {
  const base = {
    state: "ready" as const,
    body: "Kerbin",
    stations: [],
    relays: [],
    trace: [],
    uncertain: [],
    delay: [],
    linkRate: [],
    coveredSeconds: 0,
    contactSeconds: 0,
    lossCount: 0,
    longestGapSeconds: 0,
    flightEnds: false,
  };

  it("shows a stretch not known as its own band and takes it out of no contact", () => {
    const bands = contactBands({
      ...base,
      spans: [
        { startUt: 0, endUt: 100, inContact: true },
        { startUt: 100, endUt: 400, inContact: false },
      ],
      notKnown: [{ from: 200, to: 300 }],
    });
    expect(bands).toEqual([
      {
        startUt: 100,
        endUt: 200,
        label: "Loss of signal: behind Kerbin",
        endLabel: "Contact not known",
        tone: "no-go",
        routine: true,
      },
      {
        startUt: 300,
        endUt: 400,
        label: "No contact",
        endLabel: "No acquisition in the plan",
        open: true,
        tone: "no-go",
        routine: true,
      },
      {
        startUt: 200,
        endUt: 300,
        label: "Contact not known",
        tone: "caution",
        notKnown: true,
      },
    ]);
  });
});

describe("sweepContacts decided by a comms model", () => {
  const PERIOD = 21_549.425;
  const bodies = [
    { name: "Sun", index: 0, radius: 2.616e8, mu: 1.17e18 },
    {
      name: "Kerbin",
      index: 1,
      parent: "Sun",
      radius: KERBIN,
      mu: 3.5316e12,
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
  ];
  const turn = (ut: number) => {
    const half = (Math.PI * ut) / PERIOD;
    return [0, 0, Math.sin(half), Math.cos(half)] as const;
  };
  const system = new SolarSystem("Kerbin", bodies, 0, {
    bodies: {},
    analyticBodies: {},
    vessels: {},
    orientations: {
      Kerbin: Array.from({ length: 121 }, (_, i) => ({
        ut: i * 60,
        q: turn(i * 60),
      })),
    },
  });
  const overStation: TrackPoint[] = Array.from({ length: 61 }, (_, i) => ({
    t: i * 60,
    latitude: 0,
    longitude: 0,
    altitude: 100_000,
  }));
  const model = (
    answer: (
      to: string,
      ut: number,
    ) => "known" | "out" | "range" | "blocked" | "unknown",
  ) => ({
    linkAt: (_from: unknown, to: { id: string }, ut: number) => {
      const a = answer(to.id, ut);
      return {
        known: a !== "unknown",
        connected: a === "known",
        ...(a === "range" || a === "blocked" ? { reason: a } : {}),
        rateBitsPerSecond: null,
        strength: a === "known" ? 1 : null,
      };
    },
  });
  const worldWith = (link: ReturnType<typeof model> | undefined, ids = true) =>
    world({
      system,
      occluders: [
        {
          name: "Kerbin",
          index: 1,
          radius: KERBIN,
          occludingRadius: KERBIN * 0.75,
        },
      ],
      stations: [
        {
          ...(ids ? { id: "KSC" } : {}),
          name: "KSC",
          latitude: 0,
          longitude: 0,
          altitude: 0,
        },
      ],
      ...(link ? { link } : {}),
    });

  it("asks the comms model of each station once a sample, every figure of the sample read from that answer", () => {
    let asked = 0;
    const counted = model(() => {
      asked += 1;
      return "known";
    });
    const contacts = sweepContacts(worldWith(counted), overStation, 0);
    expect(contacts.spans).toHaveLength(1);
    expect(contacts.trace).toHaveLength(overStation.length);
    expect(contacts.linkRate).toHaveLength(overStation.length);
    /* One station, in contact throughout, so no edge is sought between samples. */
    expect(asked).toBe(overStation.length);
  });

  it("names the station whose link the model states the greatest strength for as the carrier, though another is nearer", () => {
    const strengths = (nearer: number, farther: number) => ({
      linkAt: (_from: unknown, to: { id: string }) => ({
        known: true,
        connected: true,
        rateBitsPerSecond: null,
        strength: to.id === "ground:KSC" ? nearer : farther,
      }),
    });
    const carrierWith = (link: ReturnType<typeof strengths>) =>
      sweepContacts(
        {
          ...worldWith(undefined),
          link,
          stations: [
            { id: "KSC", name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
            {
              id: "East",
              name: "East",
              latitude: 0,
              longitude: 20,
              altitude: 0,
            },
          ],
        },
        overStation,
        0,
      ).trace[0].carrier;
    expect(carrierWith(strengths(0.5, 0.9))).toBe(1);
    expect(carrierWith(strengths(0.9, 0.5))).toBe(0);
    /* Equal strengths go to the station listed first, as the game keeps the first it finds. */
    expect(carrierWith(strengths(0.7, 0.7))).toBe(0);
  });

  describe("the data rate of the route home along the flight", () => {
    const rated = (
      rate: (to: string, ut: number) => number | null | "out" | "unknown",
    ) => ({
      linkAt: (_from: unknown, to: { id: string }, ut: number) => {
        const r = rate(to.id, ut);
        return {
          known: r !== "unknown",
          connected: r !== "out" && r !== "unknown",
          rateBitsPerSecond: typeof r === "number" ? r : null,
          strength: null,
        };
      },
    });
    const twoStations = (link: ReturnType<typeof rated>) => ({
      ...worldWith(undefined),
      link,
      stations: [
        { id: "KSC", name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
        { id: "East", name: "East", latitude: 0, longitude: 20, altitude: 0 },
      ],
    });
    const ratesOf = (link: ReturnType<typeof rated>) =>
      sweepContacts(twoStations(link), overStation, 0).linkRate;

    it("is the greatest rate any station's link carries, in megabytes a second, from the flight's start to its end", () => {
      const rates = ratesOf(
        rated((to) => (to === "ground:KSC" ? 8_000_000 : 16_000_000)),
      );
      expect(rates[0]).toEqual({ t: 0, megabytesPerSecond: 2 });
      expect(rates.at(-1)).toEqual({ t: 3600, megabytesPerSecond: 2 });
      expect(rates.every((r) => r.megabytesPerSecond === 2)).toBe(true);
    });

    it("is 0 where no station's link carries", () => {
      const rates = ratesOf(rated((_, ut) => (ut < 1800 ? 8_000_000 : "out")));
      expect(rates.find((r) => r.t === 600)?.megabytesPerSecond).toBe(1);
      expect(rates.find((r) => r.t === 2400)?.megabytesPerSecond).toBe(0);
    });

    it("is not known where a link that carries has no rate, as stock CommNet has none", () => {
      const rates = ratesOf(rated(() => null));
      expect(rates.every((r) => r.megabytesPerSecond === null)).toBe(true);
    });

    it("is not known where the model cannot say of a station and no other carries", () => {
      const rates = ratesOf(
        rated((to) => (to === "ground:KSC" ? "unknown" : "out")),
      );
      expect(rates.every((r) => r.megabytesPerSecond === null)).toBe(true);
    });

    it("is not known where no comms model decides", () => {
      const rates = sweepContacts(
        worldWith(undefined),
        overStation,
        0,
      ).linkRate;
      expect(rates.length).toBeGreaterThan(0);
      expect(rates.every((r) => r.megabytesPerSecond === null)).toBe(true);
    });
  });

  it("is in contact where the model says the link carries, whatever the station's stated reach", () => {
    const c = sweepContacts(
      {
        ...worldWith(model(() => "known")),
        stations: [
          {
            id: "KSC",
            name: "KSC",
            latitude: 0,
            longitude: 0,
            altitude: 0,
            reach: 1,
          },
        ],
      },
      overStation,
      0,
    );
    expect(c.spans.map((s) => s.inContact)).toEqual([true]);
    expect(c.notKnown).toBeUndefined();
  });

  /* A line-of-sight test as a comms mod makes it: blocked where the straight path comes within the body's radius of its centre, the centre being the origin of the run's axes. */
  const sightLine = () => {
    const heights: number[] = [];
    const sub3 = (a: readonly number[], b: readonly number[]) =>
      [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as const;
    const dot3 = (a: readonly number[], b: readonly number[]) =>
      a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const blocked = (a: readonly number[], b: readonly number[]) => {
      const ab = sub3(b, a);
      const pa = sub3([0, 0, 0], a);
      const pb = sub3([0, 0, 0], b);
      if (dot3(pa, ab) < 0) return Math.hypot(...pa) <= KERBIN;
      if (dot3(pb, ab) > 0) return Math.hypot(...pb) <= KERBIN;
      const cross = [
        ab[1] * pa[2] - ab[2] * pa[1],
        ab[2] * pa[0] - ab[0] * pa[2],
        ab[0] * pa[1] - ab[1] * pa[0],
      ];
      return Math.hypot(...cross) / Math.hypot(...ab) <= KERBIN;
    };
    return {
      heights,
      linkAt: (
        from: { position: readonly number[] },
        to: { position: readonly number[] },
      ) => {
        heights.push(Math.hypot(...to.position) - KERBIN);
        const hidden = blocked(from.position, to.position);
        return {
          known: true,
          connected: !hidden,
          ...(hidden ? { reason: "blocked" as const } : {}),
          rateBitsPerSecond: null,
          strength: hidden ? null : 1,
        };
      },
    };
  };
  /* A craft on the launch pad, six kilometres from the space centre's station, through two hours of the body turning. */
  const onThePad: TrackPoint[] = Array.from({ length: 121 }, (_, i) => ({
    t: i * 60,
    latitude: -0.0972,
    longitude: -74.5577,
    altitude: 72.6,
  }));
  const spaceCentre = {
    id: "KSC",
    name: "KSC",
    latitude: 0.0969,
    longitude: -74,
  };

  it("lets the model place the craft and each station through the frames, and no other craft", () => {
    const seen: {
      craft: readonly number[] | undefined;
      station: readonly number[] | undefined;
      stranger: readonly number[] | undefined;
      later: readonly number[] | undefined;
      from: readonly number[];
      to: readonly number[];
    }[] = [];
    const link = {
      linkAt: (
        from: { position: readonly number[] },
        to: { position: readonly number[] },
        ut: number,
        frames: {
          nodePosition?: (
            id: string,
            ut: number,
          ) => readonly number[] | undefined;
        },
      ) => {
        seen.push({
          craft: frames.nodePosition?.("craft", ut),
          station: frames.nodePosition?.("ground:KSC", ut),
          stranger: frames.nodePosition?.("vessel:other", ut),
          later: frames.nodePosition?.("craft", ut + 30),
          from: from.position,
          to: to.position,
        });
        return {
          known: true,
          connected: true,
          rateBitsPerSecond: null,
          strength: 1,
        };
      },
    };
    sweepContacts(
      {
        ...worldWith(undefined),
        link,
        stations: [{ ...spaceCentre, altitude: 75 }],
      },
      onThePad,
      0,
    );
    expect(seen.length).toBeGreaterThan(0);
    for (const a of seen) {
      expect(a.craft).toEqual(a.from);
      expect(a.station).toEqual(a.to);
      expect(a.stranger).toBeUndefined();
      expect(a.later).toBeUndefined();
    }
  });

  it("hands the model each station at the height the game gives it, so a craft on the pad beside one is in sight of it throughout", () => {
    const link = sightLine();
    const c = sweepContacts(
      {
        ...worldWith(undefined),
        link,
        stations: [{ ...spaceCentre, altitude: 75 }],
      },
      onThePad,
      0,
    );
    expect(c.spans.map((s) => s.inContact)).toEqual([true]);
    expect(c.lossCount).toBe(0);
    /* Asked at every sample of the flight. */
    expect(link.heights.length).toBeGreaterThanOrEqual(onThePad.length);
    for (const height of link.heights) expect(height).toBeCloseTo(75, 3);
  });

  it("does not know contact with a station the game gave no height for, and does not ask the model about it", () => {
    const link = sightLine();
    const c = sweepContacts(
      { ...worldWith(undefined), link, stations: [spaceCentre] },
      onThePad,
      0,
    );
    expect(link.heights).toEqual([]);
    expect(c.spans.map((s) => s.inContact)).toEqual([false]);
    expect(c.notKnown).toEqual([{ from: 0, to: 7200 }]);
    expect(c.lossCount).toBe(0);
    expect(c.trace).toEqual([]);
  });

  it("goes by the stations that have a height where one beside them has none, and is not known only where none of those reaches", () => {
    const stations = [
      spaceCentre,
      { id: "Far", name: "Far", latitude: 0, longitude: 100, altitude: 75 },
    ];
    const far = sweepContacts(
      { ...worldWith(undefined), link: sightLine(), stations },
      onThePad,
      0,
    );
    expect(far.spans.map((s) => s.inContact)).toEqual([false]);
    expect(far.notKnown).toEqual([{ from: 0, to: 7200 }]);
    const near = sweepContacts(
      {
        ...worldWith(undefined),
        link: sightLine(),
        stations: [
          spaceCentre,
          {
            id: "Near",
            name: "Near",
            latitude: 0,
            longitude: -74.5,
            altitude: 75,
          },
        ],
      },
      onThePad,
      0,
    );
    expect(near.spans.map((s) => s.inContact)).toEqual([true]);
    expect(near.notKnown).toBeUndefined();
  });

  it("is out of contact where the model says the link does not carry", () => {
    const c = sweepContacts(worldWith(model(() => "out")), overStation, 0);
    expect(c.spans.map((s) => s.inContact)).toEqual([false]);
    expect(c.notKnown).toBeUndefined();
    expect(c.longestGapSeconds).toBe(3600);
  });

  it("is not known where the model cannot say, never in reach", () => {
    const c = sweepContacts(worldWith(model(() => "unknown")), overStation, 0);
    expect(c.spans.map((s) => s.inContact)).toEqual([false]);
    expect(c.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(c.coveredSeconds).toBe(0);
    expect(c.contactSeconds).toBe(0);
  });

  it("is not known for a station the world gives no id, which the model cannot be asked about", () => {
    const c = sweepContacts(
      worldWith(
        model(() => "known"),
        false,
      ),
      overStation,
      0,
    );
    expect(c.notKnown).toEqual([{ from: 0, to: 3600 }]);
  });

  it("shows only the stretch the model cannot say as not known, and asks it at the run's own time", () => {
    const asked: number[] = [];
    const c = sweepContacts(
      worldWith(
        model((_to, ut) => {
          asked.push(ut);
          return ut < 1800 ? "known" : "unknown";
        }),
      ),
      overStation,
      1000,
    );
    expect(asked.every((u) => u >= 1000 && u <= 4600)).toBe(true);
    const [gap] = c.notKnown ?? [];
    expect(gap.from).toBeGreaterThan(1700);
    expect(gap.from).toBeLessThan(1900);
    expect(gap.to).toBe(1000 + 3600);
  });

  it("is what it was with no model", () => {
    const withModel = sweepContacts(worldWith(undefined), overStation, 0);
    expect(withModel.spans.map((s) => s.inContact)).toEqual([true]);
  });

  it("names each loss by the cause the model gave, out of range against behind the body", () => {
    const loss = (answer: "out" | "range" | "blocked") =>
      contactBands(
        sweepContacts(
          worldWith(model((_to, ut) => (ut < 1800 ? "known" : answer))),
          overStation,
          0,
        ),
      ).map((b) => b.label);
    expect(loss("range")).toEqual(["Loss of signal: out of range"]);
    expect(loss("blocked")).toEqual(["Loss of signal: behind Kerbin"]);
    expect(loss("out")).toEqual([
      "Loss of signal: not in contact with any station",
    ]);
  });

  it("says both where some stations are out of range and the rest blocked", () => {
    const w = world({
      system,
      occluders: [
        {
          name: "Kerbin",
          index: 1,
          radius: KERBIN,
          occludingRadius: KERBIN * 0.75,
        },
      ],
      stations: [
        { id: "A", name: "A", latitude: 0, longitude: 0, altitude: 0 },
        { id: "B", name: "B", latitude: 0, longitude: 10, altitude: 0 },
      ],
      link: model((to, ut) =>
        ut < 1800 ? "known" : to === "ground:A" ? "range" : "blocked",
      ),
    });
    expect(
      contactBands(sweepContacts(w, overStation, 0)).map((b) => b.label),
    ).toEqual(["Loss of signal: out of range or behind Kerbin"]);
  });

  it("keeps behind the body for the sweep's own line of sight", () => {
    const labels = contactBands(sweepContacts(world(), orbit(361), 1000)).map(
      (b) => b.label,
    );
    expect(labels).toContain("Loss of signal: behind Kerbin");
  });
});

describe("sweepContacts through another craft that passes the signal on", () => {
  const PERIOD = 21_549.425;
  const MU = 3.5316e12;
  const RELAY = "vessel:relay";
  const bodies = [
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
  ];
  const turn = (ut: number) => {
    const half = (Math.PI * ut) / PERIOD;
    return [0, 0, Math.sin(half), Math.cos(half)] as const;
  };
  /* A circular equatorial orbit 5,000 km from Kerbin's centre, as the provider's table holds it. */
  const R = 5e6;
  const speed = Math.sqrt(MU / R);
  const table = Array.from({ length: 121 }, (_, i) => {
    const angle = (speed / R) * i * 60;
    return {
      ut: i * 60,
      pos: [R * Math.cos(angle), R * Math.sin(angle), 0] as const,
      vel: [-speed * Math.sin(angle), speed * Math.cos(angle), 0] as const,
    };
  });
  const systemWith = (placed: boolean) =>
    new SolarSystem("Kerbin", bodies, 0, {
      bodies: {},
      analyticBodies: {},
      vessels: placed ? { [RELAY]: table } : {},
      orientations: {
        Kerbin: Array.from({ length: 121 }, (_, i) => ({
          ut: i * 60,
          q: turn(i * 60),
        })),
      },
    });
  const flight: TrackPoint[] = Array.from({ length: 61 }, (_, i) => ({
    t: i * 60,
    latitude: 0,
    longitude: 0,
    altitude: 100_000,
  }));
  type Answer = {
    rate?: number;
    cost?: number;
    level?: number;
    state?: "out" | "blocked" | "unknown";
  };
  /** A comms model that answers each pair of ends from `links`, by `from>to` with either end first, and says a pair it does not list does not carry. */
  const model = (
    links: Record<string, Answer>,
    minRelayTechLevel?: number | null,
  ) => ({
    ...(minRelayTechLevel === undefined ? {} : { minRelayTechLevel }),
    linkAt: (from: { id: string }, to: { id: string }) => {
      const a = links[`${from.id}>${to.id}`] ??
        links[`${to.id}>${from.id}`] ?? { state: "out" as const };
      return {
        known: a.state !== "unknown",
        connected: a.state === undefined,
        ...(a.state === "blocked" ? { reason: "blocked" as const } : {}),
        rateBitsPerSecond: a.state === undefined ? (a.rate ?? null) : null,
        ...(a.cost === undefined ? {} : { routeCost: a.cost }),
        ...(a.level === undefined ? {} : { receiverTechLevel: a.level }),
      };
    },
  });
  const sweep = (
    link: ReturnType<typeof model>,
    placed = true,
    relay = true,
    surface?: ContactRelay["surface"],
  ) =>
    sweepContacts(
      world({
        system: systemWith(placed),
        occluders: [
          {
            name: "Kerbin",
            index: 1,
            radius: KERBIN,
            occludingRadius: KERBIN * 0.75,
          },
        ],
        stations: [
          { id: "KSC", name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
        ],
        link,
        ...(relay
          ? {
              relays: [
                {
                  id: RELAY,
                  name: "Mun Probe",
                  about: "Kerbin",
                  ...(surface ? { surface } : {}),
                },
              ],
            }
          : {}),
      }),
      flight,
      0,
    );
  const whole = [{ startUt: 0, endUt: 3600, inContact: true }];

  it("places a craft resting on the launch body where it rests, and does not know a link through one with no height", () => {
    const links = model({
      [`craft>${RELAY}`]: { rate: 16_000_000 },
      [`${RELAY}>ground:KSC`]: { rate: 4_000_000 },
    });
    const splashed = sweep(links, false, true, {
      latitude: -0.2,
      longitude: -74,
      altitude: 0,
    });
    expect(splashed.spans).toEqual(whole);
    expect(splashed.notKnown).toBeUndefined();
    const landed = sweep(links, false, true, {
      latitude: -0.2,
      longitude: -74,
    });
    expect(landed.notKnown).toEqual([{ from: 0, to: 3600 }]);
  });

  it("is in contact through a craft that reaches both the craft and a station, at the least of the two links' rates, and names that craft as carrying it", () => {
    const got = sweep(
      model({
        [`craft>${RELAY}`]: { rate: 16_000_000 },
        [`${RELAY}>ground:KSC`]: { rate: 4_000_000 },
      }),
    );
    expect(got.spans).toEqual(whole);
    expect(got.relays).toEqual([{ name: "Mun Probe", spans: whole }]);
    expect(got.stations[0].spans.every((s) => !s.inContact)).toBe(true);
    expect(got.linkRate[0]).toEqual({ t: 0, megabytesPerSecond: 0.5 });
    expect(got.lossCount).toBe(0);
    expect(got.notKnown).toBeUndefined();
  });

  it("is out of contact where the other craft does not reach a station, and reads no craft the world does not list", () => {
    const blocked = sweep(
      model({
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { state: "blocked" },
      }),
    );
    expect(blocked.spans.every((s) => !s.inContact)).toBe(true);
    expect(blocked.relays[0].spans.every((s) => !s.inContact)).toBe(true);
    expect(blocked.notKnown).toBeUndefined();
    const unlisted = sweep(
      model({
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { rate: 1 },
      }),
      true,
      false,
    );
    expect(unlisted.spans.every((s) => !s.inContact)).toBe(true);
    expect(unlisted.relays).toEqual([]);
  });

  it("is not known where a link of the only route cannot be answered for, or the other craft has no place", () => {
    const unanswered = sweep(
      model({
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { state: "unknown" },
      }),
    );
    expect(unanswered.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(unanswered.linkRate[0].megabytesPerSecond).toBeNull();
    const unplaced = sweep(
      model({
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { rate: 1 },
      }),
      false,
    );
    expect(unplaced.notKnown).toEqual([{ from: 0, to: 3600 }]);
  });

  it("stays in contact, with the rate not known, where a station is reached directly and a link that cannot be answered for could better the route", () => {
    const got = sweep(
      model({
        "craft>ground:KSC": { rate: 8_000_000, cost: 10 },
        [`craft>${RELAY}`]: { state: "unknown" },
        [`${RELAY}>ground:KSC`]: { rate: 8_000_000, cost: 2 },
      }),
    );
    expect(got.spans).toEqual(whole);
    expect(got.notKnown).toBeUndefined();
    expect(got.linkRate[0].megabytesPerSecond).toBeNull();
  });

  it("is not known, for a game that searches in link order, where no station is reached and another craft could carry the signal", () => {
    const inOrder = (links: Record<string, Answer>) => ({
      ...model(links),
      routeSearch: "linkOrder" as const,
    });
    const through = sweep(
      inOrder({
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { rate: 1 },
      }),
    );
    expect(through.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(through.relays[0].spans.every((s) => !s.inContact)).toBe(true);
    expect(contactBands(through).map((b) => b.label)).toEqual([
      "Contact not known",
    ]);
    /* Where no other craft could carry it either, the loss is one the sweep stands behind. */
    const lost = sweep(inOrder({ [`craft>${RELAY}`]: { rate: 1 } }));
    expect(lost.notKnown).toBeUndefined();
    expect(lost.spans.every((s) => !s.inContact)).toBe(true);
    /* A station reached directly is contact, whatever the other craft do. */
    const direct = sweep(
      inOrder({
        "craft>ground:KSC": { rate: 1 },
        [`craft>${RELAY}`]: { rate: 1 },
        [`${RELAY}>ground:KSC`]: { rate: 1 },
      }),
    );
    expect(direct.spans).toEqual(whole);
    expect(direct.stations[0].spans).toEqual(whole);
  });

  it("is not known where the comms model lists a body the system does not hold, since the body has no place", () => {
    const got = sweepContacts(
      world({
        system: systemWith(true),
        occluders: [
          {
            name: "Kerbin",
            index: 1,
            radius: KERBIN,
            occludingRadius: KERBIN * 0.75,
          },
          { name: "Ghost", index: 9, radius: 1e6, occludingRadius: 1e6 },
        ],
        stations: [
          { id: "KSC", name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
        ],
        link: model({ "craft>ground:KSC": { rate: 1 } }),
      }),
      flight,
      0,
    );
    expect(got.notKnown).toEqual([{ from: 0, to: 3600 }]);
    expect(got.spans.every((s) => !s.inContact)).toBe(true);
  });

  it("takes the route of least cost where the links state one, through the other craft though a station is reached directly", () => {
    const links = {
      "craft>ground:KSC": { rate: 800_000, cost: 10 },
      [`craft>${RELAY}`]: { rate: 16_000_000, cost: 1, level: 5 },
      [`${RELAY}>ground:KSC`]: { rate: 8_000_000, cost: 2, level: 5 },
    };
    const through = sweep(model(links, 5));
    expect(through.relays[0].spans).toEqual(whole);
    expect(through.linkRate[0].megabytesPerSecond).toBe(1);
    /* An antenna below the least level a craft passes a signal on at is not crossed toward that craft. */
    const gated = sweep(model(links, 6));
    expect(gated.relays[0].spans.every((s) => !s.inContact)).toBe(true);
    expect(gated.stations[0].spans).toEqual(whole);
    expect(gated.linkRate[0].megabytesPerSecond).toBe(0.1);
    /* With levels stated and the least level not read, a route through the other craft cannot be checked. */
    expect(sweep(model(links)).linkRate[0].megabytesPerSecond).toBeNull();
  });

  /** A world with the relay, one station and a signal speed, decided by `link`. */
  const relayed = (
    link: ContactWorld["link"],
    system = systemWith(true),
    occluders: ContactWorld["occluders"] = [],
  ) =>
    world({
      system,
      occluders: [
        {
          name: "Kerbin",
          index: 1,
          radius: KERBIN,
          occludingRadius: KERBIN * 0.75,
        },
        ...occluders,
      ],
      stations: [
        { id: "KSC", name: "KSC", latitude: 0, longitude: 0, altitude: 0 },
      ],
      signalSpeed: 299_792_458,
      link,
      relays: [{ id: RELAY, name: "Mun Probe", about: "Kerbin" }],
    });

  it("asks the comms model of a moment once for the sweeps of one flight that share a frame, and answers as they do apart", () => {
    const base = model({
      [`craft>${RELAY}`]: { rate: 16_000_000 },
      [`${RELAY}>ground:KSC`]: { rate: 4_000_000 },
    });
    let asks = 0;
    const w = relayed({
      ...base,
      linkAt: (from, to) => {
        asks++;
        return base.linkAt(from, to);
      },
    });
    const contacts = sweepContacts(w, flight, 0);
    const forContacts = asks;
    asks = 0;
    const spans = runSpans(w, flight, 0);
    const forSpans = asks;
    asks = 0;
    const delay = runDelay(w, flight, 0, 120);
    expect(asks).toBeGreaterThan(0);

    asks = 0;
    const drawn = contactFrame(w, 0);
    expect(runSpans(w, flight, 0, drawn)).toEqual(spans);
    expect(runDelay(w, flight, 0, 120, drawn)).toEqual(delay);
    expect(asks).toBe(forSpans);

    asks = 0;
    const read = contactFrame(w, 0);
    expect(sweepContacts(w, flight, 0, read)).toEqual(contacts);
    expect(runDelay(w, flight, 0, 120, read)).toEqual(delay);
    expect(asks).toBeLessThanOrEqual(forContacts);
  });

  it("places a body once for a moment, however many links the comms model reads it for", () => {
    const sma = 1.36e10;
    const yearly = Math.sqrt(1.17e18 / sma);
    const system = new SolarSystem("Kerbin", bodies, 0, {
      bodies: {
        Kerbin: Array.from({ length: 121 }, (_, i) => {
          const angle = (yearly / sma) * i * 60;
          return {
            ut: i * 60,
            pos: [sma * Math.cos(angle), sma * Math.sin(angle), 0] as const,
            vel: [
              -yearly * Math.sin(angle),
              yearly * Math.cos(angle),
              0,
            ] as const,
          };
        }),
      },
      analyticBodies: {},
      vessels: { [RELAY]: table },
      orientations: {
        Kerbin: Array.from({ length: 121 }, (_, i) => ({
          ut: i * 60,
          q: turn(i * 60),
        })),
      },
    });
    const placed: string[] = [];
    const relativeToLaunch = system.relativeToLaunch.bind(system);
    system.relativeToLaunch = (name, t) => {
      if (name === "Sun") placed.push(`${t}`);
      return relativeToLaunch(name, t);
    };
    const base = model({
      [`craft>${RELAY}`]: { rate: 16_000_000 },
      [`${RELAY}>ground:KSC`]: { rate: 4_000_000 },
    });
    let asks = 0;
    const suns: unknown[] = [];
    const w = relayed(
      {
        ...base,
        linkAt: (from, to, ut, frames) => {
          asks++;
          suns.push(frames.bodyPosition(0, ut));
          return base.linkAt(from, to);
        },
      },
      system,
      /* The star blocks nothing here, so only the comms model reads its place. */
      [{ name: "Sun", index: 0, radius: 2.616e8, occludingRadius: 0 }],
    );
    const spans = runSpans(w, flight, 0);
    expect(spans).toEqual(whole);
    expect(asks).toBeGreaterThan(flight.length);
    expect(placed).toHaveLength(flight.length);
    expect(new Set(placed).size).toBe(flight.length);
    expect(suns.every((at) => Array.isArray(at) && at.length === 3)).toBe(true);
  });
});
