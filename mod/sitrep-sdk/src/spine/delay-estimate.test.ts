import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CommandCentreEntry,
  CommsHop,
  SystemBodies,
  TrackingStationCatalog,
} from "../__generated__/contract";
import {
  CommsDelaySource,
  CommsHopKind,
  PropagationHorizonKind,
  Situation,
  TrajectoryKind,
  VesselType,
} from "../__generated__/contract";
import { installBodyEphemerisStandIn } from "../testing/body-ephemeris-stand-in";
import { pathSourceStandIn } from "../testing/path-source-stand-in";
import { type Value, value } from "../unit-system/value";
import {
  estimateOneWayDelaySeconds,
  lightSecondsPerMetre,
} from "./delay-estimate";
import { setPathSource } from "./path-source";

let release: () => void;
const realNow = performance.now.bind(performance);
let skippedMs = 0;
beforeEach(() => {
  /* A new curve is asked for at most once a second, and one test's ask must not hold back the next one's. */
  skippedMs += 2_000;
  vi.spyOn(performance, "now").mockImplementation(() => realNow() + skippedMs);
  release = installBodyEphemerisStandIn();
  setPathSource(pathSourceStandIn);
});
afterEach(() => {
  release();
  setPathSource(undefined);
  vi.restoreAllMocks();
});

const hop = (metres: number | null): CommsHop => ({
  from: "mk1",
  to: "KSC",
  fromIsHome: false,
  toIsHome: true,
  kind: CommsHopKind.Home,
  distanceMeters: metres === null ? null : value("m", metres),
});

describe("lightSecondsPerMetre", () => {
  it("is the delay over the length of the whole route", () => {
    expect(
      lightSecondsPerMetre({
        hops: [hop(1_000), hop(3_000)],
        oneWaySeconds: 8,
        source: CommsDelaySource.SignalDelay,
      }),
    ).toBeCloseTo(0.002);
  });

  it("gives no rate for a configured zero, a hop with no length, or no route", () => {
    const base = { hops: [hop(1_000)], oneWaySeconds: 8 };
    expect(
      lightSecondsPerMetre({ ...base, source: CommsDelaySource.None }),
    ).toBeNull();
    expect(
      lightSecondsPerMetre({
        hops: [hop(null)],
        oneWaySeconds: 8,
        source: CommsDelaySource.SignalDelay,
      }),
    ).toBeNull();
    expect(
      lightSecondsPerMetre({
        hops: [],
        oneWaySeconds: 8,
        source: CommsDelaySource.SignalDelay,
      }),
    ).toBeNull();
  });
});

const BODIES: SystemBodies = {
  bodies: [
    {
      index: 1,
      name: "Kerbin",
      radius: value("m", 600_000),
      gravParameter: value("m³/s²", 3.5316e12),
      rotationPeriod: value("s", 21_549.425),
      initialRotation: value("°", 0),
      horizon: {
        kind: PropagationHorizonKind.Unbounded,
        trajectoryKind: TrajectoryKind.Analytic,
      },
    },
  ],
};

const ROSTER: CommandCentreEntry[] = [
  {
    id: "ground:KSC",
    displayName: "KSC",
    active: true,
    isHome: true,
    isHomeFallback: false,
    bodyIndex: 1,
    latitude: value("°", 0),
    longitude: value("°", 0),
  },
];

const catalogAt = (sma: Value<"m">): TrackingStationCatalog => ({
  entries: [
    {
      vesselId: "probe",
      name: "Probe",
      vesselType: VesselType.Probe,
      situation: Situation.Orbiting,
      bodyIndex: 1,
      orbit: {
        sma,
        ecc: value("1", 0),
        inc: value("°", 0),
        lan: value("°", 0),
        argPe: value("°", 0),
        meanAnomalyAtEpoch: value("rad", 0),
        epoch: value("ut", 0),
      },
    },
  ],
});

const CATALOG = catalogAt(value("m", 900_000));

describe("estimateOneWayDelaySeconds", () => {
  const input = {
    secondsPerMetre: 1e-3,
    roster: ROSTER,
    bodies: BODIES,
    catalog: CATALOG,
    vesselId: "probe",
    atUt: 100,
  };

  /* The first call for a craft asks the provider; the answer is there on a later one. */
  const answered = async (ask: typeof input) => {
    estimateOneWayDelaySeconds(ask);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return estimateOneWayDelaySeconds(ask);
  };

  it("measures to where the propagation provider puts the craft, once it has answered", async () => {
    const PLACED: [number, number, number] = [0, 0, 1_600_000];
    setPathSource({
      paths: (asks) =>
        Promise.resolve(
          asks.map((ask) => ({
            kind: "analytic" as const,
            centreBodyIndex: ask.bodyIndex,
            states: [ask.fromUt ?? ask.ut, ask.toUt].map((ut) => ({
              ut,
              pos: PLACED,
              vel: [0, 0, 0] as [number, number, number],
            })),
          })),
        ),
      bodies: pathSourceStandIn.bodies,
    });
    const elsewhere = {
      ...input,
      catalog: catalogAt(value("m", 950_000)),
    };
    expect(estimateOneWayDelaySeconds(elsewhere)).toBeNull();
    const seconds = await answered(elsewhere);
    // The station is on the equator of a 600 km body and the craft 1600 km up its pole.
    expect(seconds).toBeCloseTo(Math.hypot(600, 1_600), 3);
  });

  it("is the home centre's straight-line distance to the craft's catalog orbit at the measured scale", async () => {
    const seconds = await answered(input);
    // The craft is between 300 km and 1500 km from a point on the surface of a 600 km body, 1 ms to the kilometre.
    expect(seconds).not.toBeNull();
    expect(seconds as number).toBeGreaterThan(290);
    expect(seconds as number).toBeLessThan(1_510);
  });

  it("places a home centre shown under a name that is not its id", async () => {
    const localised = ROSTER.map((entry) => ({
      ...entry,
      displayName: "Kennedy Space Center",
    }));
    const named = await answered(input);
    expect(named).not.toBeNull();
    expect(estimateOneWayDelaySeconds({ ...input, roster: localised })).toBe(
      named,
    );
  });

  it("says nothing when the craft, the home centre or the scale is missing", () => {
    expect(
      estimateOneWayDelaySeconds({ ...input, vesselId: "stranger" }),
    ).toBeNull();
    expect(estimateOneWayDelaySeconds({ ...input, roster: [] })).toBeNull();
    expect(
      estimateOneWayDelaySeconds({ ...input, secondsPerMetre: 0 }),
    ).toBeNull();
  });
});
