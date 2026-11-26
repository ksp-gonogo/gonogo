import { SolarSystem } from "@ksp-gonogo/prediction";
import type { CommsContacts } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  type DelayBodies,
  type DelayCatalog,
  type DelaySample,
  type DelayStations,
  type DelayWorld,
  delayAtColumns,
  delayColumnsOf,
  delayTimes,
  minRelayTechLevelOf,
  relayAsks,
} from "./delay";
import { delayWords, reasons } from "./reasons";

const KERBIN = 600_000;
const SPEED = 299_792_458;

const bodies = [
  { name: "Sun", index: 0, radius: 2.616e8, mu: 1.17e18 },
  {
    name: "Kerbin",
    index: 1,
    parent: "Sun",
    radius: KERBIN,
    mu: 3.5316e12,
    soi: 8.4e7,
    rotationPeriod: 21_549.425,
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

/** A relay standing still about Kerbin at `position`, listed over the whole run. */
const holding = (position: readonly [number, number, number]) =>
  [0, 600, 1200, 1800].map((ut) => ({
    ut,
    pos: position,
    vel: [0, 0, 0] as const,
  }));

const system = (relays: Record<string, readonly [number, number, number]>) =>
  new SolarSystem("Kerbin", bodies, 0, {
    bodies: {},
    analyticBodies: {},
    vessels: Object.fromEntries(
      Object.entries(relays).map(([name, at]) => [name, holding(at)]),
    ),
    orientations: {
      Kerbin: [0, 600, 1200, 1800].map((ut) => ({
        ut,
        q: [0, 0, 0, 1] as const,
      })),
    },
  });

const sample = (
  t: number,
  position: readonly [number, number, number],
  thrust = 0,
): DelaySample => ({
  t,
  body: "Kerbin",
  state: { position, velocity: [0, 0, 0] },
  propulsion: { currentThrust: thrust },
});

const OWN = "vessel:own";
const KSC = "ground:KSC";

const pair = (
  a: string,
  b: string,
  windows: { openUt?: number; closeUt?: number }[],
  notKnown?: { fromUt?: number; toUt?: number }[],
): CommsContacts["pairs"][number] => ({
  a,
  b,
  horizonUt: value("ut", 1800),
  windows: windows.map((w) => ({
    openUt: w.openUt === undefined ? null : value("ut", w.openUt),
    closeUt: w.closeUt === undefined ? null : value("ut", w.closeUt),
  })),
  retargetWindows: [],
  lowConfidence: false,
  ...(notKnown
    ? {
        notKnown: notKnown.map((n) => ({
          fromUt: n.fromUt === undefined ? null : value("ut", n.fromUt),
          toUt: n.toUt === undefined ? null : value("ut", n.toUt),
        })),
      }
    : {}),
});

const contacts = (pairs: CommsContacts["pairs"]): CommsContacts => ({
  horizonUt: value("ut", 1800),
  pairs,
});

const stations: DelayStations = {
  stations: [
    {
      id: "KSC",
      name: "KSC",
      bodyName: "Kerbin",
      latitude: 0,
      longitude: 0,
      altitude: 0,
    },
  ],
};

const systemBodies: DelayBodies = {
  bodies: [{ index: 1, name: "Kerbin", radius: value("m", KERBIN) }],
};

const world = (over: Partial<DelayWorld> = {}): DelayWorld => ({
  ownId: OWN,
  contacts: contacts([pair(OWN, KSC, [{}])]),
  stations,
  catalog: { entries: [] },
  bodies: systemBodies,
  signalSpeed: SPEED,
  ...over,
});

const run = (
  w: DelayWorld,
  samples: readonly DelaySample[],
  s: SolarSystem,
  relays = relayAsks(w),
) =>
  delayColumnsOf(
    w,
    samples,
    delayTimes(samples, samples.at(-1)?.t ?? 0),
    s,
    0,
    relays,
  );

/** The station stands at (600 km, 0, 0) on the run's axes, so a craft straight above it is 600 km plus its height out on x. */
const above = (t: number, height: number) => sample(t, [KERBIN + height, 0, 0]);

describe("the delay along the route home", () => {
  it("is the straight link's length over the speed signals travel at", () => {
    const samples = [above(0, 100_000), above(60, 200_000)];
    const out = run(world(), samples, system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toMatchObject({
      oneWaySeconds: expect.closeTo(100_000 / SPEED, 12),
      route: [OWN, KSC],
      gaps: [reasons.delayRouteRule],
    });
    expect(delayAtColumns(out, 60)).toMatchObject({
      oneWaySeconds: expect.closeTo(200_000 / SPEED, 12),
    });
    /* Between two samples on the one route the figure goes straight from one to the other. */
    expect(delayAtColumns(out, 30)).toMatchObject({
      oneWaySeconds: expect.closeTo(150_000 / SPEED, 12),
    });
  });

  it("measures the link to where the station stands at its height, and is not known where the game gave it none", () => {
    const samples = [above(0, 100_000), above(60, 200_000)];
    const raised = {
      stations: stations.stations.map((s) => ({ ...s, altitude: 2_000 })),
    };
    const out = run(world({ stations: raised }), samples, system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toMatchObject({
      oneWaySeconds: expect.closeTo(98_000 / SPEED, 12),
    });
    const unplaced = {
      stations: stations.stations.map((s) => ({ ...s, altitude: null })),
    };
    const lost = run(world({ stations: unplaced }), samples, system({}));
    if (!("t" in lost)) throw new Error(lost.notKnown);
    /* Not known, which is neither a delay nor a finding that no route home is open. */
    expect(delayAtColumns(lost, 0)).toEqual({
      notKnown: delayWords(reasons.delayStationUnplaced(KSC)),
    });
  });

  it("is the sum of every hop of a route through a relay", () => {
    const relay = "vessel:relay";
    const at: [number, number, number] = [KERBIN + 300_000, 400_000, 0];
    const w = world({
      contacts: contacts([pair(OWN, relay, [{}]), pair(relay, KSC, [{}])]),
      catalog: catalogOf(relay),
    });
    const out = run(
      w,
      [above(0, 100_000), above(60, 100_000)],
      system({ [relay]: at }),
      {
        vessels: [relayVessel(relay)],
      },
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    const own = [KERBIN + 100_000, 0, 0];
    const hop = (a: readonly number[], b: readonly number[]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    expect(delayAtColumns(out, 0)).toMatchObject({
      oneWaySeconds: expect.closeTo(
        (hop(own, at) + hop(at, [KERBIN, 0, 0])) / SPEED,
        12,
      ),
      route: [OWN, relay, KSC],
    });
  });

  it("changes at the sample the run finds a new route when a relay hands over", () => {
    const relayA = "vessel:a";
    const relayB = "vessel:b";
    const w = world({
      contacts: contacts([
        pair(OWN, relayA, [{ closeUt: 600 }]),
        pair(relayA, KSC, [{}]),
        pair(OWN, relayB, [{ openUt: 600 }]),
        pair(relayB, KSC, [{}]),
      ]),
      catalog: catalogOf(relayA, relayB),
    });
    const samples = [0, 60, 600, 660].map((t) => above(t, 100_000));
    const out = run(
      w,
      samples,
      system({
        [relayA]: [KERBIN + 150_000, 50_000, 0],
        [relayB]: [KERBIN + 150_000, -90_000, 0],
      }),
      { vessels: [relayVessel(relayA), relayVessel(relayB)] },
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    const route = (t: number) => {
      const at = delayAtColumns(out, t);
      return at && "route" in at ? at.route : undefined;
    };
    expect(route(0)).toEqual([OWN, relayA, KSC]);
    expect(route(60)).toEqual([OWN, relayA, KSC]);
    expect(route(600)).toEqual([OWN, relayB, KSC]);
    const before = delayAtColumns(out, 60);
    const after = delayAtColumns(out, 600);
    if (
      !before ||
      !after ||
      !("oneWaySeconds" in before) ||
      !("oneWaySeconds" in after)
    )
      throw new Error("both are delays");
    expect(after.oneWaySeconds).not.toBeCloseTo(before.oneWaySeconds, 9);
  });

  it("takes the shortest of two open routes", () => {
    const relay = "vessel:relay";
    const w = world({
      contacts: contacts([
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{}]),
        pair(relay, KSC, [{}]),
      ]),
      catalog: catalogOf(relay),
    });
    const out = run(
      w,
      [above(0, 100_000), above(60, 100_000)],
      system({
        [relay]: [KERBIN + 500_000, 500_000, 0],
      }),
      { vessels: [relayVessel(relay)] },
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
  });

  describe("where the comms model states a strength for each link", () => {
    const relay = "vessel:relay";
    const relays = () => ({
      contacts: contacts([
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{}]),
        pair(relay, KSC, [{}]),
      ]),
      catalog: catalogOf(relay),
    });
    /** A stub comms model that states a strength for each link by the ends it joins. */
    const model =
      (
        strengthOf: (a: string, b: string) => number | null | undefined,
      ): DelayWorld["linkAt"] =>
      (from, to) => ({
        known: true,
        connected: true,
        rateBitsPerSecond: 1,
        strength: strengthOf(from.id, to.id),
      });
    const strong = model((a, b) => (a === OWN && b === KSC ? 0.2 : 0.9));
    const samples = [above(0, 100_000), above(60, 100_000)];
    const s = () => system({ [relay]: [KERBIN + 500_000, 500_000, 0] });

    it("picks the route with the greatest product of strengths, longer than the direct one", () => {
      const w = world({ ...relays(), linkAt: strong });
      const out = run(w, samples, s(), { vessels: [relayVessel(relay)] });
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 0)).toMatchObject({
        route: [OWN, relay, KSC],
      });
      expect(out.gaps).toEqual([]);
    });

    it("takes the relay when its hops multiply to 0.9996 against 0.9968 direct, though the direct link is far shorter, and states no route-rule gap", () => {
      const w = world({
        ...relays(),
        linkAt: model((a, b) =>
          a === OWN && b === KSC ? 0.9968 : a === OWN ? 0.9996 : 1,
        ),
      });
      const out = run(w, samples, s(), { vessels: [relayVessel(relay)] });
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 0)).toMatchObject({
        route: [OWN, relay, KSC],
        gaps: [],
      });
      expect(out.gaps).toEqual([]);
    });

    it("keeps the direct link where its strength is the greater product", () => {
      const w = world({
        ...relays(),
        linkAt: model((a, b) =>
          a === OWN && b === KSC ? 0.9999 : a === OWN ? 0.9996 : 1,
        ),
      });
      const out = run(w, samples, s(), { vessels: [relayVessel(relay)] });
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
    });

    it("asks the model with the ends placed in the run's axes, in metres, and the game time", () => {
      const asked: {
        from: readonly number[];
        to: readonly number[];
        ut: number;
      }[] = [];
      const w = world({
        ...relays(),
        linkAt: (from, to, ut) => {
          asked.push({ from: from.position, to: to.position, ut });
          return {
            known: true,
            connected: true,
            rateBitsPerSecond: 1,
            strength: 0.5,
          };
        },
      });
      run(w, samples, s(), { vessels: [relayVessel(relay)] });
      const direct = asked.find((a) => a.ut === 0 && a.to[0] === KERBIN);
      expect(direct?.from).toEqual([KERBIN + 100_000, 0, 0]);
    });

    it("lets the model place a third craft, and any node at a time the run is not at, through the frames", () => {
      const seen: {
        end: readonly number[];
        node: readonly number[] | undefined;
        other: readonly number[] | undefined;
        stranger: readonly number[] | undefined;
      }[] = [];
      const w = world({
        ...relays(),
        linkAt: (_from, to, ut, frames) => {
          if (to.id === relay)
            seen.push({
              end: to.position,
              node: frames.nodePosition?.(relay, ut),
              other: frames.nodePosition?.(relay, ut + 17),
              stranger: frames.nodePosition?.("vessel:nobody", ut),
            });
          return {
            known: true,
            connected: true,
            rateBitsPerSecond: 1,
            strength: 0.5,
          };
        },
      });
      run(w, samples, s(), { vessels: [relayVessel(relay)] });
      expect(seen.length).toBeGreaterThan(0);
      for (const a of seen) {
        expect(a.node).toEqual(a.end);
        expect(a.other).toBeUndefined();
        expect(a.stranger).toBeUndefined();
      }
    });

    it("treats a link of strength zero as one that does not carry", () => {
      const w = world({
        contacts: contacts([pair(OWN, KSC, [{}])]),
        linkAt: model(() => 0),
      });
      const out = run(w, samples, system({}));
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 0)).toEqual({ noRoute: true });
    });

    it("keeps the shortest route, and says so, where a link states no strength", () => {
      const w = world({
        ...relays(),
        linkAt: model((a, b) => (a === OWN && b === KSC ? undefined : 0.9)),
      });
      const out = run(w, samples, s(), { vessels: [relayVessel(relay)] });
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
      expect(out.gaps).toEqual([reasons.delayRouteRule]);
    });
  });

  describe("where the comms model states route costs", () => {
    const relay = "vessel:relay";
    const plan = () => ({
      contacts: contacts([
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{}]),
        pair(relay, KSC, [{}]),
      ]),
      catalog: catalogOf(relay),
    });
    type Answer = {
      routeCost?: number | null;
      receiverTechLevel?: number | null;
      strength?: number | null;
    };
    /** A stub model that routes by cost: an answer for each ordered pair of ends. */
    const model =
      (answer: (from: string, to: string) => Answer): DelayWorld["linkAt"] =>
      (from, to) => ({
        known: true,
        connected: true,
        rateBitsPerSecond: 1,
        ...answer(from.id, to.id),
      });
    const samples = [above(0, 100_000), above(60, 100_000)];
    const s = () => system({ [relay]: [KERBIN + 500_000, 500_000, 0] });
    const go = (w: DelayWorld) => {
      const out = run(w, samples, s(), { vessels: [relayVessel(relay)] });
      if (!("t" in out)) throw new Error(out.notKnown);
      return out;
    };
    const route = (out: ReturnType<typeof go>) => {
      const at = delayAtColumns(out, 0);
      return at && "route" in at ? at.route : at;
    };

    it("takes the route of least total cost, not the strongest and not the shortest, and states no gap", () => {
      const out = go(
        world({
          ...plan(),
          linkAt: model((a, b) => ({
            routeCost: a === OWN && b === KSC ? 10 : 3,
            strength: a === OWN && b === KSC ? 0.99 : 0.1,
          })),
        }),
      );
      expect(route(out)).toEqual([OWN, relay, KSC]);
      expect(out.gaps).toEqual([]);
    });

    it("pays the cost of crossing from the craft toward home, not the other way", () => {
      const out = go(
        world({
          ...plan(),
          linkAt: model((a, b) => ({
            routeCost:
              a === OWN && b === KSC ? 10 : a === KSC && b === OWN ? 1 : 3,
          })),
        }),
      );
      expect(route(out)).toEqual([OWN, relay, KSC]);
    });

    it("does not cross a hop toward a relay whose receiver is below the minimum tech level, and crosses it at or above", () => {
      const answer = (tech: number | null) =>
        model((a, b) => ({
          routeCost: a === OWN && b === KSC ? 10 : 3,
          receiverTechLevel: b === relay ? tech : 9,
        }));
      expect(
        route(
          go(world({ ...plan(), linkAt: answer(2), minRelayTechLevel: 3 })),
        ),
      ).toEqual([OWN, KSC]);
      expect(
        route(
          go(world({ ...plan(), linkAt: answer(3), minRelayTechLevel: 3 })),
        ),
      ).toEqual([OWN, relay, KSC]);
      expect(
        route(
          go(world({ ...plan(), linkAt: answer(null), minRelayTechLevel: 3 })),
        ),
      ).toEqual([OWN, KSC]);
    });

    it("lets the last hop into a ground station cross whatever its receiver level", () => {
      const out = go(
        world({
          contacts: contacts([pair(OWN, KSC, [{}])]),
          linkAt: model(() => ({ routeCost: 5, receiverTechLevel: 0 })),
          minRelayTechLevel: 9,
        }),
      );
      expect(route(out)).toEqual([OWN, KSC]);
    });

    it("does not cross a link whose cost it cannot work out, and never as a free one", () => {
      const out = go(
        world({
          contacts: contacts([pair(OWN, KSC, [{}]), pair(OWN, relay, [{}])]),
          catalog: catalogOf(relay),
          linkAt: model((a, b) => ({
            routeCost: a === OWN && b === KSC ? null : 1,
          })),
        }),
      );
      expect(route(out)).toEqual({ noRoute: true });
    });

    it("is not known, with the reason, where the cheapest route crosses a relay and the minimum level is not read", () => {
      const out = go(
        world({
          ...plan(),
          linkAt: model((a, b) => ({
            routeCost: a === OWN && b === KSC ? 10 : 3,
            receiverTechLevel: 5,
          })),
        }),
      );
      expect(route(out)).toEqual({
        notKnown: delayWords(reasons.delayMinRelayUnread),
      });
    });

    it("crosses the relay, with no unread-minimum finding, where the model states no minimum", () => {
      const out = go(
        world({
          ...plan(),
          linkAt: model((a, b) => ({
            routeCost: a === OWN && b === KSC ? 10 : 3,
            receiverTechLevel: 5,
          })),
          minRelayTechLevel: minRelayTechLevelOf({ minRelayTechLevel: null }),
        }),
      );
      expect(route(out)).toEqual([OWN, relay, KSC]);
    });
  });

  it("states no route where no link is open, which is a finding and not an unknown", () => {
    const w = world({
      contacts: contacts([pair(OWN, KSC, [{ openUt: 600 }])]),
    });
    const out = run(w, [above(0, 100_000), above(60, 100_000)], system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toEqual({ noRoute: true });
  });

  it("is zero seconds with no route needed when signals are not delayed", () => {
    const out = run(
      world({ signalSpeed: null }),
      [above(0, 100_000), above(60, 100_000)],
      system({}),
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 30)).toMatchObject({ oneWaySeconds: 0 });
  });

  it("is not known when the speed signals travel at is not read", () => {
    expect(
      run(world({ signalSpeed: undefined }), [above(0, 1)], system({})),
    ).toEqual({ notKnown: delayWords(reasons.delaySpeedUnread) });
  });

  it("is not known without a contact plan, without the stations, or for a craft the plan does not hold", () => {
    const s = system({});
    expect(run(world({ contacts: undefined }), [above(0, 1)], s)).toEqual({
      notKnown: delayWords(reasons.delayNoPlan),
    });
    expect(run(world({ stations: undefined }), [above(0, 1)], s)).toEqual({
      notKnown: delayWords(reasons.delayStationsUnread),
    });
    expect(
      run(
        world({ contacts: contacts([pair("vessel:other", KSC, [{}])]) }),
        [above(0, 1)],
        s,
      ),
    ).toEqual({ notKnown: delayWords(reasons.delayCraftNotInPlan) });
  });

  it("is not known from the first sample the craft burns, while the samples before it stay known", () => {
    const out = run(
      world(),
      [
        above(0, 100_000),
        above(60, 100_000),
        sample(120, [KERBIN + 1e5, 0, 0], 50),
      ],
      system({}),
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 60)).toMatchObject({ route: [OWN, KSC] });
    expect(delayAtColumns(out, 120)).toEqual({
      notKnown: delayWords(reasons.delayBurn),
    });
  });

  describe("through and after a burn, where the comms model can be asked", () => {
    const reachOf =
      (limit: number): DelayWorld["linkAt"] =>
      (from, to) => ({
        known: true,
        connected: Math.hypot(...sub(from.position, to.position)) <= limit,
        rateBitsPerSecond: null,
      });
    const sub = (a: readonly number[], b: readonly number[]) =>
      a.map((v, i) => v - (b[i] ?? 0)) as [number, number, number];
    /** Coasting to 60 s, burning from 120 s to 180 s, coasting again from 240 s, each 100 km higher than the last. */
    const flown = [
      above(0, 100_000),
      above(60, 100_000),
      sample(120, [KERBIN + 200_000, 0, 0], 50),
      sample(180, [KERBIN + 300_000, 0, 0], 50),
      sample(240, [KERBIN + 400_000, 0, 0]),
      sample(300, [KERBIN + 600_000, 0, 0]),
    ];

    it("states the delay before, during and after the burn from the flown places, and no route where the craft flies out of reach", () => {
      const out = run(world({ linkAt: reachOf(500_000) }), flown, system({}));
      if (!("t" in out)) throw new Error(out.notKnown);
      for (const [t, height] of [
        [60, 100_000],
        [120, 200_000],
        [180, 300_000],
        [240, 400_000],
      ] as const) {
        expect(delayAtColumns(out, t)).toMatchObject({
          oneWaySeconds: expect.closeTo(height / SPEED, 12),
          route: [OWN, KSC],
        });
      }
      expect(delayAtColumns(out, 300)).toEqual({ noRoute: true });
    });

    it("ignores the plan's windows from the burn on, so a link the plan held shut is open where the craft reaches it", () => {
      const out = run(
        world({
          linkAt: reachOf(500_000),
          contacts: contacts([pair(OWN, KSC, [{ closeUt: 30 }])]),
        }),
        flown,
        system({}),
      );
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 60)).toEqual({ noRoute: true });
      expect(delayAtColumns(out, 180)).toMatchObject({ route: [OWN, KSC] });
    });

    it("is not known after the burn where the model cannot say whether a link carries", () => {
      const out = run(
        world({
          linkAt: () => ({
            known: false,
            connected: false,
            rateBitsPerSecond: null,
          }),
        }),
        flown,
        system({}),
      );
      if (!("t" in out)) throw new Error(out.notKnown);
      expect(delayAtColumns(out, 240)).toEqual({
        notKnown: delayWords(reasons.delayLinkUnknown),
      });
    });
  });

  it("is not known where the provider gives no turning for the body the station stands on", () => {
    const unturned = new SolarSystem("Kerbin", bodies, 0, {
      bodies: {},
      analyticBodies: {},
      vessels: {},
    });
    const out = run(world(), [above(0, 100_000), above(60, 100_000)], unturned);
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toEqual({
      notKnown: delayWords(reasons.delayBodyNotTurned("Kerbin")),
    });
  });

  it("is not known where a link the plan cannot call open could make the route shorter", () => {
    const w = world({
      contacts: contacts([pair(OWN, KSC, [], [{ fromUt: 0 }])]),
    });
    const out = run(w, [above(0, 100_000), above(60, 100_000)], system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toEqual({
      notKnown: delayWords(reasons.delayLinkUnknown),
    });
  });

  it("is not known where a relay on an open link has no orbit the catalog gives, and never a straight stand-in", () => {
    const relay = "vessel:relay";
    const w = world({
      contacts: contacts([pair(OWN, relay, [{}]), pair(relay, KSC, [{}])]),
    });
    const out = run(w, [above(0, 100_000), above(60, 100_000)], system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toEqual({
      notKnown: delayWords(reasons.delayRelayUnplaced),
    });
  });

  it("states nothing outside the samples", () => {
    const out = run(world(), [above(10, 1), above(70, 1)], system({}));
    if (!("t" in out)) throw new Error(out.notKnown);
    expect(delayAtColumns(out, 0)).toBeUndefined();
    expect(delayAtColumns(out, 71)).toBeUndefined();
  });

  it("is the craft-to-station length where the craft is about a moon of the body the station stands on", () => {
    const MUN_FROM_KERBIN = 12_000_000;
    const slow = 2_997_924.58;
    const moonBodies = [
      ...bodies,
      {
        name: "Mun",
        index: 2,
        parent: "Kerbin",
        radius: 200_000,
        mu: 6.5138398e10,
        soi: 2_429_559,
        rotationPeriod: 138_984.38,
        initialRotation: 0,
        orbit: {
          sma: MUN_FROM_KERBIN,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
        },
      },
    ];
    const standing = (pos: readonly [number, number, number]) =>
      [0, 600, 1200, 1800].map((ut) => ({
        ut,
        pos,
        vel: [0, 0, 0] as const,
      }));
    /* The launch body is the Mun, as it is for a craft that was never launched from Kerbin. */
    const aboutMun = new SolarSystem("Mun", moonBodies, 0, {
      bodies: {
        Kerbin: standing([1.36e10, 0, 0]),
        Mun: standing([MUN_FROM_KERBIN, 0, 0]),
      },
      analyticBodies: {},
      vessels: {},
      orientations: Object.fromEntries(
        ["Kerbin", "Mun"].map((name) => [
          name,
          [0, 600, 1200, 1800].map((ut) => ({
            ut,
            q: [0, 0, 0, 1] as const,
          })),
        ]),
      ),
    });
    const moonSample: DelaySample = {
      t: 0,
      body: "Mun",
      state: { position: [-300_000, 0, 0], velocity: [0, 0, 0] },
      propulsion: { currentThrust: 0 },
    };
    const out = run(
      world({
        signalSpeed: slow,
        bodies: {
          bodies: [
            { index: 1, name: "Kerbin", radius: value("m", KERBIN) },
            { index: 2, name: "Mun", radius: value("m", 200_000) },
          ],
        },
      }),
      [moonSample, { ...moonSample, t: 60 }],
      aboutMun,
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    /* 12 000 km less the station's 600 km and the craft's 300 km, over a hundredth of light speed. */
    expect(delayAtColumns(out, 0)).toMatchObject({
      oneWaySeconds: expect.closeTo(11_100_000 / slow, 6),
      route: [OWN, KSC],
    });
  });
});

describe("the relays the provider is asked for", () => {
  it("are the craft the plan names that the catalog gives an orbit for", () => {
    const w = world({
      contacts: contacts([
        pair(OWN, "vessel:relay", [{}]),
        pair("vessel:gone", KSC, [{}]),
      ]),
      catalog: catalogOf("vessel:relay"),
    });
    expect(relayAsks(w).vessels.map((v) => v.name)).toEqual(["vessel:relay"]);
  });
});

describe("delayTimes", () => {
  it("keeps the first and last sample and at least a minute between the others", () => {
    const samples = Array.from({ length: 200 }, (_, i) => above(i * 10, 1));
    const times = delayTimes(samples, 1990);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBe(1990);
    for (let i = 1; i < times.length - 1; i++)
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(60);
  });
});

function relayVessel(id: string) {
  return {
    name: id,
    about: "Kerbin",
    orbit: {
      sma: 1_000_000,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
    },
  };
}

function catalogOf(...ids: string[]): DelayCatalog {
  return {
    entries: ids.map((id) => ({
      vesselId: id.slice("vessel:".length),
      bodyIndex: 1,
      orbit: {
        sma: value("m", 1_000_000),
        ecc: value("1", 0),
        inc: value("°", 0),
        lan: value("°", 0),
        argPe: value("°", 0),
        meanAnomalyAtEpoch: value("rad", 0),
        epoch: value("ut", 0),
      },
    })),
  };
}

describe("minRelayTechLevelOf", () => {
  it("is not read while there is no configuration or the model states no such rule", () => {
    expect(minRelayTechLevelOf(undefined)).toBeUndefined();
    expect(minRelayTechLevelOf({})).toBeUndefined();
  });

  it("is the configuration's own level", () => {
    expect(minRelayTechLevelOf({ minRelayTechLevel: 3 })).toBe(3);
  });

  it("is 0, which gates nothing, where the model's data states no minimum", () => {
    expect(minRelayTechLevelOf({ minRelayTechLevel: null })).toBe(0);
    expect(minRelayTechLevelOf({ minRelayTechLevel: 0 })).toBe(0);
  });
});

describe("the route home where the comms model's game searches in link order", () => {
  const relay = "vessel:relay";
  const HM = "ground:Harvester Massif";
  const twoStations: DelayStations = {
    stations: [
      {
        id: "Harvester Massif",
        name: "Harvester Massif",
        bodyName: "Kerbin",
        latitude: 0,
        longitude: 30,
        altitude: 0,
      },
      ...stations.stations,
    ],
  };
  /** The craft's direct links carry less than a route through the relay multiplies to. */
  const linkAt: DelayWorld["linkAt"] = (from, to) => ({
    known: true,
    connected: true,
    rateBitsPerSecond: null,
    strength:
      from.id === relay || to.id === relay
        ? from.id === OWN || to.id === OWN
          ? 0.9996
          : 1
        : from.id === HM || to.id === HM
          ? 0.99
          : 0.9968,
  });
  /** The order the game states, read at `ut`: each node's links by place, and the empty places some of them list. */
  const stated = (
    ut: number,
    places: Record<string, (string | null)[]>,
    free: Record<string, number[]> = {},
  ): NonNullable<DelayWorld["linkOrder"]> => ({
    ut,
    nodes: Object.fromEntries(
      Object.entries(places).map(([id, p]) => [
        id,
        { places: p, free: free[id] ?? [] },
      ]),
    ),
  });
  const samples = [above(0, 100_000), above(60, 100_000)];
  const routes = (
    pairs: CommsContacts["pairs"],
    linkOrder?: DelayWorld["linkOrder"],
  ) => {
    const w = world({
      contacts: contacts(pairs),
      stations: twoStations,
      catalog: catalogOf(relay),
      linkAt,
      routeSearch: "linkOrder",
      ...(linkOrder ? { linkOrder } : {}),
    });
    const out = run(
      w,
      samples,
      system({ [relay]: [KERBIN + 500_000, 500_000, 0] }),
      { vessels: [relayVessel(relay)] },
    );
    if (!("t" in out)) throw new Error(out.notKnown);
    return out;
  };
  const bothWays = [
    pair(OWN, KSC, [{}]),
    pair(OWN, relay, [{}]),
    pair(relay, KSC, [{}]),
  ];

  it("keeps the direct link to a station the relay also reaches where the game holds the station's link first, though the relay's hops multiply to more", () => {
    const out = routes(
      bothWays,
      stated(0, {
        [OWN]: [KSC, relay],
        [KSC]: [OWN, relay],
        [relay]: [KSC, OWN],
      }),
    );
    expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
    expect(out.gaps).toEqual([]);
  });

  it("takes the relay to the same station where the game holds the relay's link first", () => {
    const out = routes(
      bothWays,
      stated(0, {
        [OWN]: [relay, KSC],
        [KSC]: [OWN, relay],
        [relay]: [KSC, OWN],
      }),
    );
    expect(delayAtColumns(out, 0)).toMatchObject({
      route: [OWN, relay, KSC],
    });
  });

  it("is not known, with no reason to print, where the order is not stated and would decide the route", () => {
    const out = routes(bothWays);
    expect(delayAtColumns(out, 0)).toEqual({ notKnown: "" });
    expect(out.gaps).toEqual([]);
  });

  it("is known with no order stated where every order gives the same route", () => {
    expect(
      delayAtColumns(
        routes([
          pair(OWN, KSC, [{}]),
          pair(OWN, relay, [{}]),
          pair(relay, HM, [{}]),
        ]),
        0,
      ),
    ).toMatchObject({ route: [OWN, relay, HM] });
    expect(
      delayAtColumns(routes([pair(OWN, KSC, [{}]), pair(OWN, HM, [{}])]), 0),
    ).toMatchObject({ route: [OWN, KSC] });
    expect(
      delayAtColumns(
        routes([pair(OWN, relay, [{}]), pair(relay, KSC, [{}])]),
        0,
      ),
    ).toMatchObject({ route: [OWN, relay, KSC] });
  });

  it("takes the relay to the station the craft links to once the relay's link forms into a place a closed link left before that station's", () => {
    const out = routes(
      [
        pair(OWN, HM, [{ closeUt: 30 }]),
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{ openUt: 40 }]),
        pair(relay, KSC, [{}]),
      ],
      stated(0, {
        [OWN]: [HM, KSC],
        [HM]: [OWN],
        [KSC]: [OWN, relay],
        [relay]: [KSC],
      }),
    );
    expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
    expect(delayAtColumns(out, 60)).toMatchObject({
      route: [OWN, relay, KSC],
    });
  });

  it("keeps the direct link where the relay's link formed before the other closed, so it took the last place", () => {
    const out = routes(
      [
        pair(OWN, HM, [{ closeUt: 30 }]),
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{ openUt: 20 }]),
        pair(relay, KSC, [{}]),
      ],
      stated(0, {
        [OWN]: [HM, KSC],
        [HM]: [OWN],
        [KSC]: [OWN, relay],
        [relay]: [KSC],
      }),
    );
    expect(delayAtColumns(out, 60)).toMatchObject({ route: [OWN, KSC] });
  });

  it("puts a link that forms into the empty place the game stated it fills next", () => {
    const out = routes(
      [
        pair(OWN, KSC, [{}]),
        pair(OWN, relay, [{ openUt: 40 }]),
        pair(relay, KSC, [{}]),
      ],
      stated(
        0,
        { [OWN]: [null, KSC], [KSC]: [OWN, relay], [relay]: [KSC] },
        { [OWN]: [0] },
      ),
    );
    expect(delayAtColumns(out, 60)).toMatchObject({
      route: [OWN, relay, KSC],
    });
  });

  it("does not use the stated order at a sample before it was read", () => {
    const out = routes(
      bothWays,
      stated(30, {
        [OWN]: [KSC, relay],
        [KSC]: [OWN, relay],
        [relay]: [KSC, OWN],
      }),
    );
    expect(delayAtColumns(out, 0)).toEqual({ notKnown: "" });
    expect(delayAtColumns(out, 60)).toMatchObject({ route: [OWN, KSC] });
  });

  it("stops following the order where two of a node's links change with nothing to say which came first", () => {
    const out = routes(
      [...bothWays, pair(OWN, HM, [{}])],
      stated(0, { [OWN]: [KSC], [KSC]: [OWN, relay], [relay]: [KSC] }),
    );
    expect(delayAtColumns(out, 0)).toEqual({ notKnown: "" });
  });

  it("keeps a link the game holds to a node the plan has no pair for in its place, and never crosses it", () => {
    const out = routes(
      bothWays,
      stated(0, {
        [OWN]: [KSC, "vessel:other", relay],
        [KSC]: [OWN, relay],
        [relay]: [KSC, OWN],
        "vessel:other": [OWN],
      }),
    );
    expect(delayAtColumns(out, 0)).toMatchObject({ route: [OWN, KSC] });
  });

  it("is not known where a link the plan cannot call open would change the route", () => {
    const out = routes([
      pair(OWN, KSC, [{}]),
      pair(OWN, relay, [{}]),
      pair(relay, HM, [], [{}]),
    ]);
    expect(delayAtColumns(out, 0)).toEqual({
      notKnown: delayWords(reasons.delayLinkUnknown),
    });
  });
});
