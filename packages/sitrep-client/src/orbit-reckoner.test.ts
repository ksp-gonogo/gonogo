import {
  type ConicBodiesInput,
  elementsFromState,
  Quality,
  solve,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { registerLegacyCoreReckoners } from "./legacy-reckoners";
import type { TopicReading } from "./reading";
import { clearReckoners } from "./reckoners";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/**
 * `vessel.orbit`'s own model, and the one thing it exists to say.
 *
 * The OnRails/Loaded split keys on `meta.quality`, which sits on the point. A
 * `Reading` carries no meta and no consumer in this tree reads one, so a widget
 * solving apsides from `vessel.orbit` has no other way of knowing the elements
 * are osculating: it would draw a number where the tree deliberately draws
 * nothing.
 *
 * A reckoner is handed points, so this is where that decision can live. What a
 * consumer then branches on is the reckoning, which it can already see.
 */

const PLANET_MU = 3.5316e12;
const SMA = 2_000_000;
const PERIOD = 2 * Math.PI * Math.sqrt(SMA ** 3 / PLANET_MU);

function orbitPayload(
  overrides: { ecc?: number; horizon?: Record<string, unknown> } = {},
) {
  return {
    referenceBodyIndex: 1,
    sma: value("m", SMA),
    ecc: value("1", overrides.ecc ?? 0),
    inc: value("°", 0),
    lan: value("°", 0),
    argPe: value("°", 0),
    meanAnomalyAtEpoch: value("rad", 0),
    epoch: value("ut", 0),
    mu: value("m³/s²", PLANET_MU),
    horizon: overrides.horizon ?? { kind: 1, trajectoryKind: 1 },
  };
}

/**
 * The horizon an integrating provider publishes: a reach to one period, and an
 * envelope of two knots that grows, each the largest drift up to its own
 * instant.
 */
function integratedHorizon(departure: unknown) {
  return {
    kind: 2,
    trajectoryKind: 2,
    untilUt: value("ut", PERIOD),
    departure,
  };
}

function knot(untilUt: number, metres: number, metresPerSecond: number) {
  return {
    untilUt: value("ut", untilUt),
    metres: value("m", metres),
    metresPerSecond: value("m/s", metresPerSecond),
  };
}

const ENVELOPE = [knot(PERIOD / 2, 10, 0.01), knot(PERIOD, 40, 0.04)];

function point<Payload>(validAt: number, payload: Payload, quality: Quality) {
  return {
    validAt,
    payload,
    meta: makeMeta({
      validAt,
      deliveredAt: validAt + LIGHT_TIME_SECONDS,
      source: "vessel:probe",
      quality,
    }),
    epoch: 0,
  } as TimelinePoint<Payload>;
}

/** The one-way light-time the orbit sample is delivered across. */
const LIGHT_TIME_SECONDS = 10;

/**
 * A store carrying one orbit sample at the given quality, read at the SCET
 * `at` is given. The wall clock stands for the craft's UT, so the sample lands
 * a light-time after it was stamped.
 * `roster` is the `trackingStation.bodies` payload, and `null` leaves the roster out.
 */
/** An airless body well inside the orbit, so a coast round it is in vacuum. */
const AIRLESS: ConicBodiesInput = {
  bodies: [{ index: 1, radius: value("m", 1_000_000) }],
};

function propulsion(thrustKn: number) {
  return {
    totalMass: value("t", 10),
    dryMass: value("t", 4),
    currentThrust: value("kN", thrustKn),
    availableThrust: value("kN", thrustKn),
    thrustStartedUt: thrustKn > 0 ? value("ut", 0) : null,
    lastThrustEndUt: null,
  };
}

/** One command dispatched at `dispatchedAt` that reaches the craft a light-time later. */
function inFlight(dispatchedAt: number) {
  return {
    pending: [
      {
        id: "1",
        clientRequestId: "",
        command: "vessel.control.throttle",
        label: "",
        topic: "",
        vantage: "",
        dispatchedAt: value("ut", dispatchedAt),
        oneWaySeconds: value("s", LIGHT_TIME_SECONDS),
      },
    ],
  };
}

function scene(
  quality: Quality,
  roster: ConicBodiesInput | null = { bodies: [] },
  loaded: {
    thrustKn?: number;
    pending?: ReturnType<typeof inFlight>;
    orbit?: ReturnType<typeof orbitPayload>;
  } = {},
) {
  let wall = LIGHT_TIME_SECONDS;
  const clock = new ViewClock({
    nowWall: () => wall,
    warpRate: () => 1,
    delaySeconds: () => LIGHT_TIME_SECONDS,
  });
  const store = new TimelineStore(clock);
  store.setTransportConnected(false);
  if (roster !== null) {
    store.ingest("trackingStation.bodies", point(0, roster, Quality.OnRails));
  }
  store.ingest(
    "vessel.orbit",
    point(0, loaded.orbit ?? orbitPayload(), quality),
  );
  store.ingest(
    "vessel.flight",
    point(
      0,
      {
        altitudeAsl: value("m", SMA - 1_000_000),
        orbitalSpeed: value("m/s", 1),
      },
      quality,
    ),
  );
  if (loaded.thrustKn !== undefined) {
    store.ingest(
      "vessel.propulsion",
      point(0, propulsion(loaded.thrustKn), quality),
    );
  }
  if (loaded.pending !== undefined) {
    store.ingest("system.uplink.pending", point(0, loaded.pending, quality));
  }
  return {
    at(scetUt: number): TopicReading<ReturnType<typeof orbitPayload>> {
      wall = scetUt;
      store.beginFrame();
      return store.sampleReading("vessel.orbit");
    },
    flightAt(scetUt: number) {
      wall = scetUt;
      store.beginFrame();
      return store.sampleReading<{
        altitudeAsl: ReturnType<typeof value>;
        orbitalSpeed: ReturnType<typeof value>;
      }>("vessel.flight");
    },
  };
}

beforeEach(() => {
  clearReckoners();
  registerLegacyCoreReckoners();
});

describe("the vessel.orbit reckoner", () => {
  it("advances the phase along the conic while the craft is on rails", () => {
    const reading = scene(Quality.OnRails).at(PERIOD / 4);

    expect(reading.reckoning.status).toBe("available");
    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    // A quarter period on a circular orbit is a quarter turn: the mean anomaly the model reports is π/2, and its epoch is the instant asked about.
    expect(reading.reckoning.value.meanAnomalyAtEpoch?.magnitude).toBeCloseTo(
      Math.PI / 2,
      6,
    );
    expect(reading.reckoning.value.epoch?.magnitude).toBeCloseTo(PERIOD / 4, 6);
  });

  /**
   * The safety rule, and the reason this reckoner exists at all. Under thrust
   * the elements are osculating, so the conic declines and a consumer has
   * something to branch on. Without it the same consumer sees a perfectly
   * ordinary orbit payload and no signal that deriving from it is wrong.
   */
  it("WITHDRAWS while the craft is loaded and under thrust, so a consumer can refuse to derive", () => {
    const reading = scene(Quality.Loaded, AIRLESS, { thrustKn: 60 }).at(
      PERIOD / 4,
    );

    expect(reading.reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "under-physics", input: "@vessel.propulsion" },
    });
  });

  it("withdraws a loaded craft whose engines nothing has reported", () => {
    const reading = scene(Quality.Loaded, AIRLESS).at(PERIOD / 4);

    expect(reading.reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "under-physics", input: "@vessel.propulsion" },
    });
  });

  it("carries a loaded craft coasting in vacuum along its orbit, as it does one on rails", () => {
    const reading = scene(Quality.Loaded, AIRLESS, { thrustKn: 0 }).at(
      PERIOD / 4,
    );

    expect(reading.reckoning.status).toBe("available");
    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.basis).toBe("kepler-propagation");
    expect(reading.reckoning.value.meanAnomalyAtEpoch?.magnitude).toBeCloseTo(
      Math.PI / 2,
      6,
    );
  });

  it("withdraws a loaded coast across a command that reaches the craft in the gap", () => {
    const sent = 5;
    const coast = scene(Quality.Loaded, AIRLESS, {
      thrustKn: 0,
      pending: inFlight(sent),
    });

    expect(coast.at(sent + LIGHT_TIME_SECONDS - 1).reckoning.status).toBe(
      "available",
    );
    expect(coast.at(PERIOD / 4).reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "under-physics", input: "@system.uplink.pending" },
    });
  });

  /**
   * The roster only places the atmosphere floor, so with none there is no floor
   * to have crossed, and every orbit read in the frames before the body channel
   * lands must still be carried.
   */
  it("declines a parabolic orbit, which has no anomaly to advance", () => {
    const reading = scene(Quality.OnRails, undefined, {
      orbit: orbitPayload({ ecc: 1 }),
    }).at(PERIOD / 4);

    expect(reading.reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "model-inapplicable", input: "@vessel.orbit#ecc" },
    });
  });

  it("still advances the conic while the body roster has not arrived", () => {
    const reading = scene(Quality.OnRails, null).at(PERIOD / 4);

    expect(reading.reckoning.status).toBe("available");
    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.value.meanAnomalyAtEpoch?.magnitude).toBeCloseTo(
      Math.PI / 2,
      6,
    );
  });

  /** The roster still bounds the conic once it is there, even held stale. */
  it("withdraws below the atmosphere interface the roster places", () => {
    const reading = scene(Quality.OnRails, {
      bodies: [{ index: 1, radius: 1_900_000, atmosphere: { depth: 200_000 } }],
    }).at(PERIOD / 4);

    expect(reading.reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "beyond-horizon", input: "@trackingStation.bodies" },
    });
  });

  /** The observation itself is untouched either way: only the model withdraws. */
  it("still hands back the observed elements when it withdraws", () => {
    const reading = scene(Quality.Loaded).at(PERIOD / 4);

    /*
     * Stale rather than observed because the scene's transport is down and the
     * read is a quarter period after the sample; what matters here is that the
     * elements are still there to read.
     */
    expect(reading.state).toBe("held");
    /*
     * Narrowed rather than optional-chained: now that `vessel.orbit` carries a
     * mark, `value` is only on the value-bearing arms, which is the whole point
     * of the union and is exactly the branch a consumer has to write.
     */
    if (reading.state !== "held") throw new Error("unreachable");
    expect(reading.value.ecc?.magnitude).toBe(0);
  });

  /**
   * A burn, end to end through the store: three element sets taken under
   * thrust, the propellant the firing stage has left, and the model elected
   * because the conic refused a craft under thrust.
   */
  it("carries a craft under thrust with the powered model, every element moved", () => {
    let wall = LIGHT_TIME_SECONDS;
    const clock = new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME_SECONDS,
    });
    const store = new TimelineStore(clock);
    store.setTransportConnected(false);
    store.ingest(
      "trackingStation.bodies",
      point(0, AIRLESS, Quality.OnRails) as TimelinePoint<ConicBodiesInput>,
    );
    const burn = (t: number) => {
      // Constant prograde push from a circular orbit, coarse but enough to move the elements measurably.
      const n = Math.sqrt(PLANET_MU / SMA ** 3);
      const speed = Math.sqrt(PLANET_MU / SMA) + 6 * t;
      return elementsFromState(
        {
          position: [SMA * Math.cos(n * t), SMA * Math.sin(n * t), 0],
          velocity: [-speed * Math.sin(n * t), speed * Math.cos(n * t), 0],
        },
        PLANET_MU,
        t,
      );
    };
    for (const t of [1, 2, 3]) {
      const e = burn(t);
      store.ingest(
        "vessel.orbit",
        point(
          t,
          {
            ...orbitPayload(),
            sma: value("m", e.sma),
            ecc: value("1", e.ecc),
            inc: value("°", 0),
            lan: value("°", (e.lan * 180) / Math.PI),
            argPe: value("°", (e.argPe * 180) / Math.PI),
            meanAnomalyAtEpoch: value("rad", e.meanAnomalyAtEpoch),
            epoch: value("ut", t),
          },
          Quality.Loaded,
        ),
      );
    }
    store.ingest(
      "vessel.propulsion",
      point(
        3,
        {
          ...propulsion(60),
          massFlow: value("kg/s", 20),
          thrustStartedUt: value("ut", 0),
        },
        Quality.Loaded,
      ),
    );
    store.ingest(
      "vessel.structure",
      point(3, { currentStage: 2 }, Quality.Loaded),
    );
    store.ingest(
      "dv.stages",
      point(3, [{ stage: 2, fuelMass: value("t", 4) }], Quality.Loaded),
    );

    wall = 3 + LIGHT_TIME_SECONDS + 20;
    store.beginFrame();
    const reading =
      store.sampleReading<ReturnType<typeof orbitPayload>>("vessel.orbit");

    expect(reading.reckoning.status).toBe("available");
    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.basis).toBe("powered-integration");
    expect(reading.reckoning.modelled.map((m) => m.path)).toContain("sma");
    expect(reading.reckoning.value.sma?.magnitude).toBeGreaterThan(burn(3).sma);
    expect(reading.reckoning.bands?.sma?.kind).toBe("sigma1");
  });
  /**
   * `vessel.flight` under the same burn: altitude and orbital speed come off
   * the integrated state rather than being held, each with a band.
   */
  it("carries vessel.flight under thrust with the powered model", () => {
    let wall = LIGHT_TIME_SECONDS;
    const clock = new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME_SECONDS,
    });
    const store = new TimelineStore(clock);
    store.setTransportConnected(false);
    store.ingest(
      "trackingStation.bodies",
      point(0, AIRLESS, Quality.OnRails) as TimelinePoint<ConicBodiesInput>,
    );
    const n = Math.sqrt(PLANET_MU / SMA ** 3);
    const burn = (t: number) => {
      const speed = Math.sqrt(PLANET_MU / SMA) + 6 * t;
      return {
        position: [SMA * Math.cos(n * t), SMA * Math.sin(n * t), 0] as const,
        velocity: [
          -speed * Math.sin(n * t),
          speed * Math.cos(n * t),
          0,
        ] as const,
        speed,
      };
    };
    for (const t of [1, 2, 3]) {
      const s = burn(t);
      const e = elementsFromState(
        { position: [...s.position], velocity: [...s.velocity] },
        PLANET_MU,
        t,
      );
      store.ingest(
        "vessel.orbit",
        point(
          t,
          {
            ...orbitPayload(),
            sma: value("m", e.sma),
            ecc: value("1", e.ecc),
            inc: value("°", 0),
            lan: value("°", (e.lan * 180) / Math.PI),
            argPe: value("°", (e.argPe * 180) / Math.PI),
            meanAnomalyAtEpoch: value("rad", e.meanAnomalyAtEpoch),
            epoch: value("ut", t),
          },
          Quality.Loaded,
        ),
      );
    }
    const flightPayload = (altitude: number, speed: number) => ({
      altitudeAsl: value("m", altitude),
      orbitalSpeed: value("m/s", speed),
    });
    store.ingest(
      "vessel.flight",
      point(3, flightPayload(SMA - 1_000_000, burn(3).speed), Quality.Loaded),
    );
    store.ingest(
      "vessel.propulsion",
      point(
        3,
        {
          ...propulsion(60),
          massFlow: value("kg/s", 20),
          thrustStartedUt: value("ut", 0),
        },
        Quality.Loaded,
      ),
    );
    store.ingest(
      "vessel.structure",
      point(3, { currentStage: 2 }, Quality.Loaded),
    );
    store.ingest(
      "dv.stages",
      point(3, [{ stage: 2, fuelMass: value("t", 4) }], Quality.Loaded),
    );

    wall = 3 + LIGHT_TIME_SECONDS + 20;
    store.beginFrame();
    const reading =
      store.sampleReading<ReturnType<typeof flightPayload>>("vessel.flight");

    expect(reading.reckoning.status).toBe("available");
    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.basis).toBe("powered-integration");
    expect(reading.reckoning.modelled.map((m) => m.path)).toEqual(
      expect.arrayContaining(["altitudeAsl", "orbitalSpeed"]),
    );
    expect(reading.reckoning.value.orbitalSpeed?.magnitude).toBeGreaterThan(
      burn(3).speed,
    );
    expect(reading.reckoning.bands?.orbitalSpeed?.kind).toBe("sigma1");
    expect(reading.reckoning.bands?.altitudeAsl?.kind).toBe("sigma1");
  });
});

describe("the conic's bands, from the departure the provider states", () => {
  const withEnvelope = (departure: unknown, ecc = 0) =>
    scene(Quality.OnRails, AIRLESS, {
      orbit: orbitPayload({ ecc, horizon: integratedHorizon(departure) }),
    });

  it("bands the mean anomaly by the stated drift, as a bound centred on the reckoned phase", () => {
    const reading = withEnvelope(ENVELOPE).at(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    const band = reading.reckoning.bands?.meanAnomalyAtEpoch;
    expect(band?.kind).toBe("bound");
    expect(band?.value.magnitude).toBeCloseTo(Math.PI / 2, 6);
    // Circular: r is a, so ten metres along the track is 10 / a radians of phase.
    expect(band?.hi.magnitude).toBeCloseTo(Math.PI / 2 + 10 / SMA, 9);
    expect(band?.lo.magnitude).toBeCloseTo(Math.PI / 2 - 10 / SMA, 9);
  });

  it("reads the envelope as a step: just past a knot the next knot's figure applies, never an interpolation down", () => {
    const reading = withEnvelope(ENVELOPE).at(PERIOD / 2 + 1);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    const band = reading.reckoning.bands?.meanAnomalyAtEpoch;
    expect(
      (band?.hi.magnitude ?? 0) - (band?.value.magnitude ?? 0),
    ).toBeCloseTo(40 / SMA, 9);
  });

  it("widens by the eccentric form of the conversion, dM = d r / (a^2 sqrt(1 - e^2))", () => {
    const ecc = 0.9;
    const reading = withEnvelope(ENVELOPE, ecc).at(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    const band = reading.reckoning.bands?.meanAnomalyAtEpoch;
    const state = solve(
      {
        sma: SMA,
        ecc,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
        mu: PLANET_MU,
      },
      PERIOD / 4,
    );
    const r = Math.hypot(...state.position);
    const half = (10 * r) / (SMA ** 2 * Math.sqrt(1 - ecc ** 2));
    expect(
      (band?.hi.magnitude ?? 0) - (band?.value.magnitude ?? 0),
    ).toBeCloseTo(half, 12);
    expect(half).toBeGreaterThan(10 / SMA);
  });

  it("offers no bands at all when the provider stated no departure", () => {
    const reading = withEnvelope(null).at(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.bands).toBeUndefined();
  });

  it("offers no bands under the stock horizon", () => {
    const reading = scene(Quality.OnRails).at(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.bands).toBeUndefined();
  });

  it("bands vessel.flight's altitude and speed by the stated drift", () => {
    const reading = withEnvelope(ENVELOPE).flightAt(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.basis).toBe("kepler-propagation");
    const altitude = reading.reckoning.bands?.altitudeAsl;
    const speed = reading.reckoning.bands?.orbitalSpeed;
    expect(altitude?.kind).toBe("bound");
    expect(altitude?.hi.minus(altitude.value).magnitude).toBeCloseTo(10, 6);
    expect(altitude?.value.minus(altitude.lo).magnitude).toBeCloseTo(10, 6);
    expect(speed?.hi.minus(speed.value).magnitude).toBeCloseTo(0.01, 9);
  });

  it("offers vessel.flight no bands when the provider stated no departure", () => {
    const reading = withEnvelope(null).flightAt(PERIOD / 4);

    if (reading.reckoning.status !== "available")
      throw new Error("unreachable");
    expect(reading.reckoning.bands).toBeUndefined();
  });
});
