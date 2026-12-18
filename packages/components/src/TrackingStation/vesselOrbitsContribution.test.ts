import {
  CatalogContact,
  type CatalogEntry,
  CommsHopKind,
  type CommsNetwork,
  type CommsNetworkEdge,
  type CommsNetworkNode,
  PropagationHorizonKind,
  RosterCommsControlSource,
  Situation,
  type SystemBodies,
  type TrackingStationCatalog,
  TrajectoryKind,
  VesselType,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  computeCommsNetworkEntities,
  computeVesselOrbitEntities,
} from "./vesselOrbitsContribution";

/** A stock body's fixed conic about a fixed parent is a published fact at any UT, so there is no drift to bound. */
const STOCK_BODY_HORIZON = {
  kind: PropagationHorizonKind.Unbounded,
  trajectoryKind: TrajectoryKind.Analytic,
};

function bodies(): SystemBodies {
  return {
    bodies: [
      {
        index: 0,
        name: "Kerbol",
        parentIndex: undefined,
        orbit: undefined,
        horizon: STOCK_BODY_HORIZON,
      },
      {
        index: 1,
        name: "Kerbin",
        parentIndex: 0,
        orbit: undefined,
        horizon: STOCK_BODY_HORIZON,
        isHome: true,
      },
    ],
  };
}

function vessel(overrides: Partial<CatalogEntry>): CatalogEntry {
  return {
    vesselId: "v-1",
    name: "Tester",
    vesselType: VesselType.Ship,
    situation: Situation.Orbiting,
    bodyIndex: 1,
    ...overrides,
  };
}

function wire(vessels: CatalogEntry[]): TrackingStationCatalog {
  return { entries: vessels };
}

describe("computeVesselOrbitEntities", () => {
  it("draws a faint orbit-path for a vessel with a usable orbit", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          orbit: {
            sma: value("m", 700_000),
            ecc: value("1", 0.1),
            inc: value("°", 5),
            lan: value("°", 20),
            argPe: value("°", 30),
            meanAnomalyAtEpoch: value("rad", 0),
            epoch: value("ut", 0),
          },
        }),
      ]),
      bodies(),
    );

    expect(entities).toHaveLength(1);
    const entity = entities[0];
    expect(entity.id).toBe("vessel-orbit:v-1");
    expect(entity.shape).toEqual({ kind: "orbit-path" });
    expect(entity.style).toEqual({ emphasis: "faint" });
    expect(entity.position).toEqual({
      kind: "orbit",
      parentName: "Kerbin",
      sma: 700_000,
      ecc: 0.1,
      lan: 20,
      argPe: 30,
      // Carried: a contributed ring with no inclination is one the diagram cannot turn.
      inclination: 5,
      epoch: 0,
      meanAnomalyAtEpoch: 0,
    });
  });

  it("draws no ring when an element the conic needs was never reported, only the dot at its body", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          orbit: {
            sma: value("m", 700_000),
            lan: value("°", 20),
            argPe: value("°", 30),
          },
        }),
      ]),
      bodies(),
    );
    expect(entities).toHaveLength(1);
    expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it.each([
    "ecc",
    "inc",
    "lan",
    "argPe",
  ] as const)("draws no ring when %s arrives as null, only the dot at its body", (element) => {
    const orbit = {
      sma: value("m", 700_000),
      ecc: value("1", 0.1),
      inc: value("°", 5),
      lan: value("°", 20),
      argPe: value("°", 30),
      [element]: null,
    };
    const entities = computeVesselOrbitEntities(
      wire([vessel({ orbit })]),
      bodies(),
    );
    expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
    expect(entities[0].position.kind).toBe("fixed");
  });

  it("draws a ring for a reported zero, which is not an absence", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          orbit: {
            sma: value("m", 700_000),
            ecc: value("1", 0),
            inc: value("°", 0),
            lan: value("°", 0),
            argPe: value("°", 0),
          },
        }),
      ]),
      bodies(),
    );
    expect(entities[0].shape).toEqual({ kind: "orbit-path" });
  });

  it("degrades a vessel with no sma to a faint dot at its body, never a fabricated orbit", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ situation: Situation.Landed, orbit: undefined })]),
      bodies(),
    );
    expect(entities).toHaveLength(1);
    expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
    expect(entities[0].style).toEqual({ emphasis: "faint" });
    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("draws a destroyed craft as a dot at its body, on no orbit", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          contact: CatalogContact.Gone,
          orbit: {
            sma: value("m", 700_000),
            ecc: value("1", 0.1),
            inc: value("°", 5),
            lan: value("°", 20),
            argPe: value("°", 30),
            meanAnomalyAtEpoch: value("rad", 0),
            epoch: value("ut", 0),
          },
        }),
      ]),
      bodies(),
    );
    expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("degrades a non-finite/zero sma the same as a missing orbit", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ orbit: { sma: value("m", 0) } })]),
      bodies(),
    );
    expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
  });

  it("draws a craft on an open orbit on its own path, not as a dot at its body", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          orbit: {
            sma: value("m", -842_845),
            ecc: value("1", 1.2966),
            inc: value("°", 0),
            lan: value("°", 0),
            argPe: value("°", 333),
            meanAnomalyAtEpoch: value("rad", -1.06),
            epoch: value("ut", 0),
          },
        }),
      ]),
      bodies(),
    );
    expect(entities[0].shape).toEqual({ kind: "orbit-path" });
    expect(entities[0].position).toMatchObject({
      kind: "orbit",
      parentName: "Kerbin",
      sma: -842_845,
      ecc: 1.2966,
      meanAnomalyAtEpoch: -1.06,
    });
  });

  it("degrades a closed orbit with a negative sma, and a parabolic one, to the dot", () => {
    for (const [sma, ecc] of [
      [-700_000, 0.2],
      [700_000, 1],
    ]) {
      const entities = computeVesselOrbitEntities(
        wire([
          vessel({
            orbit: {
              sma: value("m", sma),
              ecc: value("1", ecc),
              inc: value("°", 0),
              lan: value("°", 0),
              argPe: value("°", 0),
            },
          }),
        ]),
        bodies(),
      );
      expect(entities[0].shape).toEqual({ kind: "point", radiusPx: 3 });
    }
  });

  it("omits a vessel whose body can't be resolved (no data, not a fabricated position)", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ bodyIndex: 99 })]),
      bodies(),
    );
    expect(entities).toEqual([]);
  });

  it("omits a vessel with no bodyIndex at all", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ bodyIndex: undefined })]),
      bodies(),
    );
    expect(entities).toEqual([]);
  });

  it("carries the roster fields (name/type/situation/body/crew/comms) in meta", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          name: "Intrepid",
          vesselType: VesselType.Probe,
          situation: Situation.Orbiting,
          crewCount: value("count", 2),
          crewCapacity: value("count", 4),
          commsControlSource: RosterCommsControlSource.Full,
          orbit: { sma: value("m", 700_000) },
        }),
      ]),
      bodies(),
    );
    expect(entities[0].meta).toEqual({
      name: "Intrepid",
      type: "Probe",
      situation: "Orbiting",
      body: "Kerbin",
      crew: "2/4",
      comms: "connected",
    });
  });

  it("reports unresolved crew count as unknown rather than fabricating 0", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ crewCount: undefined, crewCapacity: undefined })]),
      bodies(),
    );
    expect(entities[0].meta?.crew).toBe("unknown");
  });

  it("reports missing commsControlSource as unknown, distinct from a confirmed no-link", () => {
    const entities = computeVesselOrbitEntities(
      wire([vessel({ commsControlSource: undefined })]),
      bodies(),
    );
    expect(entities[0].meta?.comms).toBe("unknown");
  });

  it("reports no link for a craft the centre is out of contact with, whatever control it last reported", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({
          contact: CatalogContact.Silent,
          commsControlSource: RosterCommsControlSource.Full,
        }),
      ]),
      bodies(),
    );
    expect(entities[0].meta?.comms).toBe("none");
  });

  it("draws every vessel on the roster, not just craft (unlike VesselCatalog's isRosterCraft filter)", () => {
    const entities = computeVesselOrbitEntities(
      wire([
        vessel({ vesselId: "debris-1", vesselType: VesselType.Debris }),
        vessel({ vesselId: "flag-1", vesselType: VesselType.Flag }),
        vessel({ vesselId: "eva-1", vesselType: VesselType.EVA }),
      ]),
      bodies(),
    );
    expect(entities.map((e) => e.id)).toEqual([
      "vessel-orbit:debris-1",
      "vessel-orbit:flag-1",
      "vessel-orbit:eva-1",
    ]);
  });

  it("returns nothing when the roster hasn't arrived yet", () => {
    expect(computeVesselOrbitEntities(undefined, bodies())).toEqual([]);
  });

  it("returns nothing when the mod confirms there is no roster", () => {
    expect(computeVesselOrbitEntities(null, bodies())).toEqual([]);
  });

  it("returns nothing for an empty roster", () => {
    expect(computeVesselOrbitEntities(wire([]), bodies())).toEqual([]);
  });
});

function node(overrides: Partial<CommsNetworkNode>): CommsNetworkNode {
  return {
    id: "home",
    displayName: "KSC",
    kind: CommsHopKind.Home,
    ...overrides,
  };
}

function edge(a: string, b: string, active = true): CommsNetworkEdge {
  return { a, b, active };
}

function network(
  nodes: CommsNetworkNode[],
  edges: CommsNetworkEdge[],
): CommsNetwork {
  return { nodes, edges, meta: { source: "test" } };
}

describe("computeCommsNetworkEntities", () => {
  it("joins a vessel node's edge endpoint to that vessel's own orbit position", () => {
    const relay = vessel({
      vesselId: "v-relay",
      orbit: {
        sma: value("m", 3_468_750),
        ecc: value("1", 0),
        inc: value("°", 0),
        lan: value("°", 0),
        argPe: value("°", 0),
      },
    });
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-relay", kind: CommsHopKind.Relay }),
        ],
        [edge("home", "v-relay")],
      ),
      wire([relay]),
      bodies(),
    );

    expect(entities).toHaveLength(1);
    expect(entities[0].shape).toEqual({
      kind: "connection-line",
      to: {
        kind: "orbit",
        parentName: "Kerbin",
        sma: 3_468_750,
        ecc: 0,
        lan: 0,
        argPe: 0,
        inclination: 0,
      },
    });
    expect(entities[0].style).toEqual({ emphasis: "faint" });
  });

  it("joins a vessel node with no usable orbit to a fixed point at its body, same degrade as the fleet contribution", () => {
    const landed = vessel({
      vesselId: "v-landed",
      situation: Situation.Landed,
      orbit: undefined,
    });
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-landed", kind: CommsHopKind.Vessel }),
        ],
        [edge("home", "v-landed")],
      ),
      wire([landed]),
      bodies(),
    );

    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("places the home node at the body flagged isHome, independent of vessel data", () => {
    const entities = computeCommsNetworkEntities(
      network(
        [node({ id: "home" }), node({ id: "v-1", kind: CommsHopKind.Vessel })],
        [edge("home", "v-1")],
      ),
      wire([vessel({ orbit: { sma: value("m", 700_000) } })]),
      bodies(),
    );

    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("locates the home body by isHome, not by a fixed index, under a hypothetical planet pack ordering", () => {
    const reorderedBodies: SystemBodies = {
      bodies: [
        {
          index: 0,
          name: "Kerbol",
          parentIndex: undefined,
          orbit: undefined,
          horizon: STOCK_BODY_HORIZON,
        },
        {
          index: 1,
          name: "Moho",
          parentIndex: 0,
          orbit: undefined,
          horizon: STOCK_BODY_HORIZON,
        },
        {
          index: 2,
          name: "HomeworldX",
          parentIndex: 0,
          orbit: undefined,
          horizon: STOCK_BODY_HORIZON,
          isHome: true,
        },
      ],
    };
    const entities = computeCommsNetworkEntities(
      network(
        [node({ id: "home" }), node({ id: "v-1", kind: CommsHopKind.Vessel })],
        [edge("home", "v-1")],
      ),
      wire([vessel({ orbit: { sma: value("m", 700_000) }, bodyIndex: 2 })]),
      reorderedBodies,
    );

    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "HomeworldX",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("recognises a home-role node by CommsHopKind.Home even when its id isn't literally 'home'", () => {
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "ground-relay-alpha", kind: CommsHopKind.Home }),
          node({ id: "v-1", kind: CommsHopKind.Vessel }),
        ],
        [edge("ground-relay-alpha", "v-1")],
      ),
      wire([vessel({ orbit: { sma: value("m", 700_000) } })]),
      bodies(),
    );

    expect(entities).toHaveLength(1);
    expect(entities[0].position).toEqual({
      kind: "fixed",
      parentName: "Kerbin",
      xMetres: 0,
      yMetres: 0,
      zMetres: 0,
    });
  });

  it("omits an edge whose endpoint id matches no known vessel and isn't home, never fabricating a position", () => {
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-ghost", kind: CommsHopKind.Relay }),
        ],
        [edge("home", "v-ghost")],
      ),
      wire([]), // v-ghost never lands on the roster
      bodies(),
    );

    expect(entities).toEqual([]);
  });

  it("omits an edge whose vessel endpoint's body can't be resolved yet", () => {
    const orphan = vessel({ vesselId: "v-orphan", bodyIndex: 99 });
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-orphan", kind: CommsHopKind.Vessel }),
        ],
        [edge("home", "v-orphan")],
      ),
      wire([orphan]),
      bodies(),
    );

    expect(entities).toEqual([]);
  });

  it("draws every other edge even when one is omitted for an unresolvable endpoint", () => {
    const relay = vessel({
      vesselId: "v-relay",
      orbit: {
        sma: value("m", 3_468_750),
        ecc: value("1", 0),
        inc: value("°", 0),
        lan: value("°", 0),
        argPe: value("°", 0),
      },
    });
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-relay", kind: CommsHopKind.Relay }),
          node({ id: "v-ghost", kind: CommsHopKind.Vessel }),
        ],
        [edge("home", "v-relay"), edge("v-relay", "v-ghost")],
      ),
      wire([relay]),
      bodies(),
    );

    expect(entities.map((e) => e.id)).toEqual(["comms-edge:home:v-relay"]);
  });

  it("omits an edge to home when no body is flagged isHome yet", () => {
    const relay = vessel({
      vesselId: "v-relay",
      orbit: {
        sma: value("m", 3_468_750),
        ecc: value("1", 0),
        inc: value("°", 0),
        lan: value("°", 0),
        argPe: value("°", 0),
      },
    });
    const entities = computeCommsNetworkEntities(
      network(
        [
          node({ id: "home" }),
          node({ id: "v-relay", kind: CommsHopKind.Relay }),
        ],
        [edge("home", "v-relay")],
      ),
      wire([relay]),
      {
        bodies: [
          {
            index: 0,
            name: "Kerbol",
            orbit: undefined,
            horizon: STOCK_BODY_HORIZON,
          },
          {
            index: 1,
            name: "Kerbin",
            parentIndex: 0,
            orbit: undefined,
            horizon: STOCK_BODY_HORIZON,
          }, // present, but not flagged home
        ],
      },
    );

    expect(entities).toEqual([]);
  });

  it("returns nothing when comms.network hasn't arrived yet", () => {
    expect(computeCommsNetworkEntities(undefined, wire([]), bodies())).toEqual(
      [],
    );
  });

  it("returns nothing when the mod confirms there is no network", () => {
    expect(computeCommsNetworkEntities(null, wire([]), bodies())).toEqual([]);
  });

  it("returns nothing for a network with no edges", () => {
    expect(
      computeCommsNetworkEntities(
        network([node({ id: "home" })], []),
        wire([]),
        bodies(),
      ),
    ).toEqual([]);
  });
});
