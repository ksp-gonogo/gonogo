import type {
  CommsConfiguration,
  CommsEnd,
  CommsFrames,
  CommsLinkOrder,
  CommsLinkState,
  CommsModel,
} from "@ksp-gonogo/sitrep-sdk";

/**
 * What the game's range model says of one pair, captured when either node's
 * antennas or power change. A range is `CommRangeModel.GetMaximumRange` of the two
 * powers in question, in metres, or null where one of the powers is 0 so that
 * pairing cannot carry. "First" and "second" are the pair's ids in sorted order.
 */
export interface StockPairFacts {
  /** The first node's relay antenna against the second's. */
  relayRelayRange: number | null;
  /** The first node's relay antenna against the second's transmit antenna. */
  firstRelaySecondTransmitRange: number | null;
  /** The second node's relay antenna against the first's transmit antenna. */
  secondRelayFirstTransmitRange: number | null;
  /** The product of the two nodes' `GetSignalStrengthMultiplier`, 1 where nothing modifies the signal. */
  signalMultiplier: number;
}

/** A body's CommNet occluder, as the game built it, with its three semi-axes in metres. */
export interface StockOccluder {
  bodyIndex: number;
  radiusX: number;
  radiusY: number;
  radiusZ: number;
}

/** One key of a node's range curve, as the game holds it, with its tangents already worked out. */
export interface StockCurveKey {
  time: number;
  value: number;
  inTangent: number;
  outTangent: number;
}

/** A node's two range curves, the keys of `antennaRelay.rangeCurve` and `antennaTransmit.rangeCurve`, or null for one the node has none of. */
export interface StockNodeCurves {
  relay: readonly StockCurveKey[] | null;
  transmit: readonly StockCurveKey[] | null;
}

/** The input the stock comms model links by. */
export interface StockCommsModelData {
  /** Each pair's facts, by {@link stockPairKey}. */
  pairs: Readonly<Record<string, StockPairFacts>>;
  /** Each node's range curves, by id. A pairing in range whose curve is missing is not known. */
  curves: Readonly<Record<string, StockNodeCurves>>;
  /** Each node's `CommNode.distanceOffset`, in metres, by id; a node not listed has none. */
  distanceOffsets?: Readonly<Record<string, number>>;
  /** Every body's occluder. */
  occluders: readonly StockOccluder[];
  /** The order the game holds each node's links in, or null where it did not state every node's. */
  linkOrder?: CommsLinkOrder | null;
}

/** The key a pair's facts are stored under: the two ids in sorted order, joined by `|`. */
export function stockPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

type V3 = readonly [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * `OccluderHorizonCulling.Raycast` for an occluder whose three semi-axes are
 * equal, where the body's turn does not change the answer: whether the straight
 * line between the two points meets the sphere.
 */
function raycastSphere(
  sourceIn: V3,
  destIn: V3,
  center: V3,
  radius: number,
): boolean {
  let source = sub(sourceIn, center);
  let dest = sub(destIn, center);
  if (dot(source, source) > dot(dest, dest)) [source, dest] = [dest, source];
  const recip = 1.0 / radius;
  source = [source[0] * recip, source[1] * recip, source[2] * recip];
  dest = [dest[0] * recip, dest[1] * recip, dest[2] * recip];
  const num = dot(source, source) - 1.0;
  const lhs = sub(dest, source);
  const num2 = 0.0 - dot(lhs, source);
  if (num < 0.0) return num2 > 0.0;
  const sqrMagnitude = dot(lhs, lhs);
  if (num2 > num && (num2 * num2) / sqrMagnitude > num) return true;
  return false;
}

/**
 * `CommNetwork.TestOcclusion` over the bodies: true where nothing blocks the line
 * between the ends, false where a body does, and null where an occluder is not a
 * sphere, whose turn the run's frames cannot give in the game's own axes.
 */
function clearOfBodies(
  a: V3,
  b: V3,
  distance: number,
  occluders: readonly StockOccluder[],
  frames: CommsFrames,
  ut: number,
): boolean | null {
  for (const o of occluders) {
    /* An occluder with a zero semi-axis never reports in range. */
    if (o.radiusX === 0 || o.radiusY === 0 || o.radiusZ === 0) continue;
    if (o.radiusX !== o.radiusY || o.radiusY !== o.radiusZ) return null;
    const center = frames.bodyPosition(o.bodyIndex, ut);
    const reach = distance + o.radiusX;
    const apart = sub(a, center);
    if (dot(apart, apart) > reach * reach) continue;
    if (raycastSphere(a, b, center, o.radiusX)) return false;
  }
  return true;
}

/** `DoubleCurve.Evaluate`: Hermite between keys, clamped to the first and last value outside them. */
export function evaluateCurve(
  keys: readonly StockCurveKey[],
  tIn: number,
): number {
  if (keys.length === 0) return 0.0;
  let hi = keys.length - 1;
  let lo = 0;
  if (tIn < keys[0].time) return keys[lo].value;
  if (tIn > keys[keys.length - 1].time) return keys[hi].value;
  while (hi - lo > 1) {
    const mid = Math.trunc((hi + lo) / 2);
    const time = keys[mid].time;
    if (time === tIn) return keys[mid].value;
    if (time < tIn) lo = mid;
    else hi = mid;
  }
  const k0 = keys[lo];
  const k1 = keys[hi];
  const span = k1.time - k0.time;
  const m0 = k0.outTangent * span;
  const m1 = k1.inTangent * span;
  const t = (tIn - k0.time) / span;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
  const h10 = t3 - 2.0 * t2 + t;
  const h01 = t3 - t2;
  const h11 = -2.0 * t3 + 3.0 * t2;
  return h00 * k0.value + h10 * m0 + h01 * m1 + h11 * k1.value;
}

/* A pair the model was given no facts for is not known, never estimated. */
const UNKNOWN: CommsLinkState = {
  known: false,
  connected: false,
  rateBitsPerSecond: null,
  strength: null,
  routeCost: null,
  receiverTechLevel: null,
};

const NOT_LINKED: CommsLinkState = {
  known: true,
  connected: false,
  reason: "range",
  rateBitsPerSecond: null,
  strength: 0,
  routeCost: null,
  receiverTechLevel: null,
};

/*
 * Stock CommNet has no data rate (null, never 0) and no route cost: a link
 * carries or it does not, and a route's strength is the product of its links'
 * strengths. This is `CommNetwork.TryConnect` over the three pairings, then
 * `CommLink.GetSignalStrength(pathStartNode)`: an end that is not the craft the
 * route starts from must relay, so a link between two such ends carries by the
 * relay pairing alone, and one that cannot is linked with a strength of 0. Null
 * where a pairing in range has no curve to work its strength from.
 */
function linkOf(
  pair: StockPairFacts,
  first: StockNodeCurves | undefined,
  second: StockNodeCurves | undefined,
  distance: number,
  firstStarts: boolean,
  secondStarts: boolean,
): CommsLinkState | null {
  const within = (range: number | null): boolean =>
    range !== null && range > 0 && distance <= range;
  const relayRelay = within(pair.relayRelayRange);
  const firstSecond = within(pair.firstRelaySecondTransmitRange);
  const secondFirst = within(pair.secondRelayFirstTransmitRange);
  /* A relay pair in range makes both mixed pairings count, whether or not they are in range themselves. */
  const aCanRelay = relayRelay || firstSecond;
  const bCanRelay = relayRelay || secondFirst;
  if (!aCanRelay && !bCanRelay) return NOT_LINKED;

  let missing = false;
  const part = (
    range: number | null,
    allowed: boolean,
    a: readonly StockCurveKey[] | null | undefined,
    b: readonly StockCurveKey[] | null | undefined,
  ): number => {
    if (!allowed || range === null || !(range > 0)) return 0;
    const normalized = 1.0 - distance / range;
    if (!(normalized > 0)) return 0;
    if (!a || !b) {
      missing = true;
      return 0;
    }
    return (
      Math.sqrt(evaluateCurve(a, normalized) * evaluateCurve(b, normalized)) *
      pair.signalMultiplier
    );
  };
  const strengthRR = part(
    pair.relayRelayRange,
    relayRelay,
    first?.relay,
    second?.relay,
  );
  const strengthAR = part(
    pair.firstRelaySecondTransmitRange,
    aCanRelay,
    first?.relay,
    second?.transmit,
  );
  const strengthBR = part(
    pair.secondRelayFirstTransmitRange,
    bCanRelay,
    second?.relay,
    first?.transmit,
  );
  if (missing) return null;
  const viaFirstRelay =
    strengthRR > strengthAR
      ? strengthRR
      : strengthAR === 0
        ? strengthBR
        : strengthAR;
  const viaSecondRelay =
    strengthRR > strengthBR
      ? strengthRR
      : strengthBR === 0
        ? strengthAR
        : strengthBR;
  const strength = firstStarts
    ? viaSecondRelay
    : secondStarts
      ? viaFirstRelay
      : strengthRR;
  if (!(strengthRR > 0 || strengthAR > 0 || strengthBR > 0)) return NOT_LINKED;
  return {
    known: true,
    connected: true,
    rateBitsPerSecond: null,
    strength,
    routeCost: null,
    receiverTechLevel: null,
  };
}

/** Whether `data` is the input this model links by, so a payload that is not is not read as one. */
function isStockData(data: unknown): data is StockCommsModelData {
  return (
    typeof data === "object" &&
    data !== null &&
    "pairs" in data &&
    typeof data.pairs === "object" &&
    data.pairs !== null &&
    "curves" in data &&
    typeof data.curves === "object" &&
    data.curves !== null &&
    "occluders" in data &&
    Array.isArray(data.occluders)
  );
}

/** The comms model for an install with no mod replacing the game's communications. */
export const stockCommsModel: CommsModel = {
  id: "stock",
  configure(data: unknown): CommsConfiguration {
    if (!isStockData(data)) return { linkAt: () => UNKNOWN };
    const input = data;
    return {
      /*
       * `CommNetwork.FindClosestWhere` keeps its candidates in a queue and
       * marks each link with the pass's id the first time it meets it, so a
       * link is relaxed from one end only and a node's strength is never
       * carried on after the node has left the queue.
       */
      routeSearch: "linkOrder",
      linkOrder: input.linkOrder ?? null,
      /* The other craft the game's data gives an antenna curve for, which are the ones a signal can pass through. */
      relayIds: Object.keys(input.curves ?? {}).filter((id) =>
        id.startsWith("vessel:"),
      ),
      linkAt(
        from: CommsEnd,
        to: CommsEnd,
        ut: number,
        frames: CommsFrames,
      ): CommsLinkState {
        const facts = input.pairs[stockPairKey(from.id, to.id)];
        if (facts === undefined) return UNKNOWN;
        const apart = sub(to.position, from.position);
        let squared = dot(apart, apart);
        let distance = 0;
        const offset =
          (input.distanceOffsets?.[from.id] ?? 0) +
          (input.distanceOffsets?.[to.id] ?? 0);
        if (offset !== 0) {
          distance = Math.sqrt(squared) + offset;
          if (distance > 0) squared = distance * distance;
          else squared = distance = 0.0;
        }
        if (distance === 0) distance = Math.sqrt(squared);
        const [firstId, secondId] =
          from.id < to.id ? [from.id, to.id] : [to.id, from.id];
        const linked = linkOf(
          facts,
          input.curves[firstId],
          input.curves[secondId],
          distance,
          (from.id === firstId ? from : to).isRouteStart === true,
          (from.id === firstId ? to : from).isRouteStart === true,
        );
        if (linked === null) return UNKNOWN;
        if (!linked.connected) return linked;
        const clear = clearOfBodies(
          from.position,
          to.position,
          distance,
          input.occluders,
          frames,
          ut,
        );
        if (clear === null) return UNKNOWN;
        return clear
          ? linked
          : { ...linked, connected: false, strength: 0, reason: "blocked" };
      },
    };
  },
};
