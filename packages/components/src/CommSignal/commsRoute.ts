import {
  type CatalogEntry,
  type CommsHop,
  type CommsNetworkNode,
  delayVisibility,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";

export type { CommSignalHopRateEntry } from "@ksp-gonogo/sitrep-sdk";

/**
 * The join key for a hop, shared by the route schedule and every
 * `comm-signal.hop-rates` contributor. A unit-separator control character
 * delimits the two ids so a node name cannot forge a collision.
 */
export function commsHopId(fromNodeId: string, toNodeId: string): string {
  return `${fromNodeId}${toNodeId}`;
}

/**
 * The bottleneck hop's id: the minimum-rate hop, first in path order on a tie.
 * `undefined` unless at least two hops carry a rate, since a bottleneck only
 * means something relative to another leg.
 */
export function commsBottleneckHopId(
  hops: readonly CommsHop[],
  rateByHopId: ReadonlyMap<string, number>,
): string | undefined {
  let minId: string | undefined;
  let minRate = Number.POSITIVE_INFINITY;
  let rated = 0;
  for (const hop of hops) {
    const id = commsHopId(hop.from, hop.to);
    const rate = rateByHopId.get(id);
    if (rate === undefined) continue;
    rated++;
    if (rate < minRate) {
      minRate = rate;
      minId = id;
    }
  }
  return rated >= 2 ? minId : undefined;
}

/**
 * What each node of a route is called, by its hop id: a craft by its catalog
 * name, and any other node, a ground station among them, by the name the
 * network gives it. A node neither names has no entry.
 */
export function commsNodeNames(
  nodes: readonly Pick<CommsNetworkNode, "id" | "displayName">[] | undefined,
  craft: readonly Pick<CatalogEntry, "vesselId" | "name">[] | undefined,
): (nodeId: string) => string | undefined {
  const names = new Map<string, string>();
  for (const node of nodes ?? []) {
    if (node.displayName !== "") names.set(node.id, node.displayName);
  }
  for (const entry of craft ?? []) {
    if (entry.name !== "") names.set(entry.vesselId, entry.name);
  }
  return (nodeId) => names.get(nodeId);
}

/** One labelled stop along the vessel-to-command-centre chain. */
export interface CommsRouteNode {
  label: string;
  /** Hover text: what kind of node this is, for the title attribute. */
  title: string;
}

/**
 * Builds the display chain for a `comms.path` hop list: the active vessel by
 * name, each intermediate relay, and the resolved command centre (not the
 * hop's opaque "home" id). The vessel is named rather than addressed as "you"
 * because the command centre is the implicit reader. An intermediate stop
 * is labelled by `nameOf` where it knows the node, and by its hop id otherwise.
 *
 * `hops` is ordered vessel-to-centre, so an N-hop path yields N+1 nodes and
 * no hops yields an empty chain.
 */
export function buildCommsRouteNodes(
  hops: readonly CommsHop[],
  vesselLabel: string,
  centreLabel: string,
  nameOf?: (nodeId: string) => string | undefined,
): CommsRouteNode[] {
  if (hops.length === 0) return [];
  const nodes: CommsRouteNode[] = [
    { label: vesselLabel, title: "Source vessel" },
  ];
  for (let i = 0; i < hops.length - 1; i++) {
    nodes.push({ label: nameOf?.(hops[i].to) ?? hops[i].to, title: "Relay" });
  }
  nodes.push({ label: centreLabel, title: "Command centre" });
  return nodes;
}

/**
 * Relay nodes between the vessel and the command centre: hop count minus one.
 * Position-based because a crewed-vessel command centre never marks its hop
 * `Home`, so counting by kind would over-count.
 */
export function commsRouteRelayCount(hops: readonly CommsHop[]): number {
  return Math.max(0, hops.length - 1);
}

/**
 * One leg's signal delay: the path's total one-way delay apportioned by the
 * hop's share of the route distance. The legs sum to the total delay and the
 * save's light speed cancels out, so it never has to be known.
 *
 * `undefined` when the hop or any hop of the route has no distance, or the total delay or the leg's
 * share of it is too short to read as more than zero: a route that carries no delay gets no signal
 * delay annotation.
 */
export function commsLegTime(
  hop: CommsHop,
  hops: readonly CommsHop[],
  pathDelay: Value<"s"> | null | undefined,
): Value<"s"> | undefined {
  const hopDistance = hop.distanceMeters;
  // Loose equality: an unmeasured hop arrives as an explicit null.
  if (hopDistance == null) return undefined;
  if (!pathDelay || delayVisibility(pathDelay) !== "shown") return undefined;
  // One unmeasured hop leaves the total distance unknown, so every leg is, rather than the measured ones carrying the whole delay.
  if (hops.some((h) => h.distanceMeters == null)) return undefined;
  const totalDistance = hops.reduce(
    (sum, h) => (h.distanceMeters ? sum.plus(h.distanceMeters) : sum),
    value("m", 0),
  );
  if (!totalDistance.greaterThan(0)) return undefined;
  const leg = pathDelay.times(hopDistance.per(totalDistance));
  // A leg too short to print as more than zero is left out with the delay of zero it would read as.
  return delayVisibility(leg) === "shown" ? leg : undefined;
}
