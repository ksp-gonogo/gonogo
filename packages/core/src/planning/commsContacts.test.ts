import { SolarSystem, type TrackPoint } from "@ksp-gonogo/prediction";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  type ContactWorld,
  contactBands,
  contactMarks,
  contactSeries,
  contactsFor,
  contactWorld,
  hasAntenna,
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
  stations: [{ name: "KSC", latitude: 0, longitude: 0 }],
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
        stations: [{ name: "KSC", latitude: 0, longitude: 0, reach: 200_000 }],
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
        stations: [{ name: "KSC", latitude: 0, longitude: 0, reach: 0 }],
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
      world({ stations: [{ name: "Far", latitude: 0, longitude: 180 }] }),
      track,
      0,
    );
    expect(contacts.spans.map((s) => s.inContact)).toEqual([true]);
  });
});

describe("bands and marks", () => {
  const contacts = sweepContacts(world(), orbit(361), 500);
  it("shades each stretch out of contact", () => {
    const bands = contactBands(contacts);
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatchObject({ label: "No contact", tone: "no-go" });
    expect(bands[0].startUt).toBe(contacts.spans[1].startUt);
  });
  it("marks each edge but not the start of the flight", () => {
    expect(contactMarks(contacts).map((m) => m.label)).toEqual([
      "Loss of signal: behind Kerbin",
      "Acquisition of signal",
    ]);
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
      },
      {
        id: "mun",
        name: "Mun",
        bodyName: "Mun",
        latitude: value("°", 0),
        longitude: value("°", 0),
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
  it("takes a station's reach from the editor links by its id", () => {
    const w = contactWorld({
      bodyName: "Kerbin",
      occlusion,
      stations,
      links: {
        nodes: [{ id: "ksc", name: "KSC", reachMeters: value("m", 2.5e6) }],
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
        { name: "KSC", latitude: 0, longitude: 0 },
        { name: "Far side", latitude: 0, longitude: 180 },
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
