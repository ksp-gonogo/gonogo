import { describe, expect, it } from "vitest";
import { LinkOrderNetwork } from "./linkOrderRoute";

const TARGET = "vessel:target";
const A = "vessel:a";
const B = "vessel:b";
const KSC = "ground:Kerbin: KSC";
const HARVESTER = "ground:Kerbin: Harvester Massif";
const MESA = "ground:Kerbin: Mesa South";
const NORTH = "ground:Kerbin: North Station One";
const NYE = "ground:Kerbin: Nye Island";

const isGround = (id: string) => id.startsWith("ground:");
const routeOf = (net: LinkOrderNetwork) =>
  net.routeHome(TARGET, isGround)?.route;

/*
 * Strengths the game reported on its own control path for a probe about the
 * Mun with two relays, as `comms.path` carried them. The direct hops are near
 * 0.9968 and every relay route multiplies to about 0.9996.
 */
const DIRECT_KSC = 0.9968141122814856;
const DIRECT_HARVESTER = 0.996836821028109;
const TARGET_A = 0.9996712080369405;
const A_HARVESTER = 0.999999897518162;
const A_MESA = 0.9999998996434878;
const A_KSC = 0.999999903097426;
const TARGET_B = 0.9996664791528099;
const B_KSC = 0.9999999017999408;
const B_HARVESTER = 0.9999998964194169;
const B_NYE = 0.9999998750997793;

const A_STATION: Record<string, number> = {
  [NORTH]: 0.999999896,
  [MESA]: A_MESA,
  [HARVESTER]: A_HARVESTER,
  [KSC]: A_KSC,
};
const B_STATION: Record<string, number> = {
  [NORTH]: 0.99999989,
  [MESA]: 0.999999895,
  [HARVESTER]: B_HARVESTER,
  [KSC]: B_KSC,
};

/** The network as the game formed it when the scene loaded: every station's links first, then the craft's. */
function loaded(): LinkOrderNetwork {
  const net = new LinkOrderNetwork();
  for (const [station, direct] of [
    [NORTH, 0.99665],
    [MESA, 0.99674],
    [HARVESTER, 0.99671],
    [KSC, DIRECT_KSC],
  ] as const) {
    net.connect(station, TARGET, direct);
    net.connect(station, A, A_STATION[station]);
  }
  net.connect(TARGET, A, TARGET_A);
  return net;
}

describe("the route a search in link order gives", () => {
  it("keeps the direct link to a station while a relay that reaches the same station multiplies to more", () => {
    expect(TARGET_A * A_KSC).toBeGreaterThan(DIRECT_KSC);
    expect(routeOf(loaded())).toEqual([TARGET, KSC]);
  });

  it("takes the relay to each station as the craft's own link to it closes", () => {
    const net = loaded();
    net.disconnect(HARVESTER, TARGET);
    expect(routeOf(net)).toEqual([TARGET, A, HARVESTER]);
    net.disconnect(MESA, TARGET);
    expect(routeOf(net)).toEqual([TARGET, A, MESA]);
    net.disconnect(NORTH, TARGET);
    net.disconnect(KSC, TARGET);
    expect(routeOf(net)).toEqual([TARGET, A, KSC]);
  });

  it("takes a relay to a station the craft does not link to over the craft's direct link to another", () => {
    const net = new LinkOrderNetwork();
    net.connect(NYE, B, B_NYE);
    net.connect(HARVESTER, TARGET, DIRECT_HARVESTER);
    net.connect(HARVESTER, B, 0.9999998851773675);
    net.connect(TARGET, B, 0.9996132473457168);
    expect(routeOf(net)).toEqual([TARGET, B, NYE]);
    net.disconnect(HARVESTER, TARGET);
    expect(routeOf(net)).toEqual([TARGET, B, HARVESTER]);
  });

  it("gives a closed link's place to the next link the node forms, so a relay formed into an early place is searched before the stations after it", () => {
    const net = loaded();
    for (const station of [HARVESTER, MESA, NORTH, KSC])
      net.disconnect(station, TARGET);
    for (const station of [NORTH, MESA, HARVESTER, KSC])
      net.connect(station, B, B_STATION[station]);
    net.connect(TARGET, B, TARGET_B);
    net.disconnect(TARGET, A);
    expect(routeOf(net)).toEqual([TARGET, B, KSC]);
    /* The craft's links to the stations form again in the order it rises over them, the last into the place the relay's search comes before. */
    net.connect(HARVESTER, TARGET, 0.99653);
    expect(routeOf(net)).toEqual([TARGET, B, KSC]);
    net.connect(MESA, TARGET, 0.99665);
    net.connect(NORTH, TARGET, 0.99661);
    net.connect(KSC, TARGET, 0.9968);
    expect(B_KSC).toBeGreaterThan(B_HARVESTER);
    expect(routeOf(net)).toEqual([TARGET, B, HARVESTER]);
  });

  it("reaches no station where no link carries", () => {
    const net = new LinkOrderNetwork();
    net.connect(KSC, TARGET, 0);
    expect(routeOf(net)).toBeUndefined();
  });

  it("searches a copy without changing the network it was made from", () => {
    const net = loaded();
    const trial = net.copy();
    trial.disconnect(KSC, TARGET);
    expect(routeOf(net)).toEqual([TARGET, KSC]);
    expect(routeOf(trial)).not.toEqual([TARGET, KSC]);
  });
});

describe("a network started from the order the game stated", () => {
  const order = (
    places: Record<string, (string | null)[]>,
    free: Record<string, number[]> = {},
  ) => ({
    ut: 0,
    nodes: Object.fromEntries(
      Object.entries(places).map(([id, p]) => [
        id,
        { places: p, free: free[id] ?? [] },
      ]),
    ),
  });

  it("searches each node's links in the stated places", () => {
    const stationFirst = LinkOrderNetwork.stated(
      order({ [TARGET]: [KSC, A], [KSC]: [TARGET, A], [A]: [KSC, TARGET] }),
    );
    const relayFirst = LinkOrderNetwork.stated(
      order({ [TARGET]: [A, KSC], [KSC]: [TARGET, A], [A]: [KSC, TARGET] }),
    );
    for (const net of [stationFirst, relayFirst]) {
      net?.connect(KSC, TARGET, DIRECT_KSC);
      net?.connect(KSC, A, A_KSC);
      net?.connect(TARGET, A, TARGET_A);
    }
    expect(stationFirst && routeOf(stationFirst)).toEqual([TARGET, KSC]);
    expect(relayFirst && routeOf(relayFirst)).toEqual([TARGET, A, KSC]);
  });

  it("fills the stated empty places in the stated order, then new places after the last", () => {
    const net = LinkOrderNetwork.stated(
      order(
        {
          [TARGET]: [null, KSC, null],
          [KSC]: [TARGET, A, B],
          [A]: [KSC],
          [B]: [KSC],
        },
        { [TARGET]: [2, 0] },
      ),
    );
    if (!net) throw new Error("not read");
    net.connect(KSC, TARGET, DIRECT_KSC);
    net.connect(KSC, A, A_KSC);
    net.connect(KSC, B, B_KSC);
    /* The first link formed takes place 2, after the station, so the station's direct link stands. */
    net.connect(TARGET, A, TARGET_A);
    expect(routeOf(net)).toEqual([TARGET, KSC]);
    /* The second takes place 0, before the station, and is searched first. */
    net.connect(TARGET, B, TARGET_B);
    expect(routeOf(net)).toEqual([TARGET, B, KSC]);
  });

  it("is not read where an empty place is not listed as free, or a link is held at one end only", () => {
    expect(
      LinkOrderNetwork.stated(
        order({ [TARGET]: [null, KSC], [KSC]: [TARGET] }),
      ),
    ).toBeUndefined();
    expect(
      LinkOrderNetwork.stated(order({ [TARGET]: [KSC], [KSC]: [] })),
    ).toBeUndefined();
    expect(
      LinkOrderNetwork.stated(order({ [TARGET]: [KSC], [KSC]: [TARGET] })),
    ).toBeDefined();
  });
});

describe("the route where the order is not known", () => {
  const free = (links: [string, string, number][]) => {
    const got = LinkOrderNetwork.orderFreeRoute(
      links.map(([a, b, strength]) => ({ a, b, strength })),
      TARGET,
      isGround,
    );
    return typeof got === "string" ? got : got.route;
  };

  it("is decided by the order where a relay reaches a station the craft also links to", () => {
    expect(
      free([
        [TARGET, KSC, DIRECT_KSC],
        [TARGET, A, TARGET_A],
        [A, KSC, A_KSC],
      ]),
    ).toBe("order");
  });

  it("is decided by the order where the craft links to one station and a relay reaches that one and another", () => {
    expect(
      free([
        [TARGET, KSC, DIRECT_KSC],
        [TARGET, A, TARGET_A],
        [A, KSC, A_KSC],
        [A, HARVESTER, A_HARVESTER],
      ]),
    ).toBe("order");
  });

  it("is the relay's station under every order where the craft links to no station the relay reaches", () => {
    expect(
      free([
        [TARGET, KSC, DIRECT_KSC],
        [TARGET, A, TARGET_A],
        [A, HARVESTER, A_HARVESTER],
      ]),
    ).toEqual([TARGET, A, HARVESTER]);
  });

  it("is the strongest direct station where there is no relay, and the strongest relay route where there is no direct link", () => {
    expect(
      free([
        [TARGET, KSC, DIRECT_KSC],
        [TARGET, HARVESTER, 0.99671],
      ]),
    ).toEqual([TARGET, KSC]);
    expect(
      free([
        [TARGET, A, TARGET_A],
        [A, KSC, A_KSC],
        [A, HARVESTER, A_HARVESTER],
      ]),
    ).toEqual([TARGET, A, KSC]);
  });

  it("reaches no station where no link carries to one", () => {
    expect(free([[TARGET, A, TARGET_A]])).toBe("none");
    expect(free([[TARGET, KSC, 0]])).toBe("none");
  });
});
