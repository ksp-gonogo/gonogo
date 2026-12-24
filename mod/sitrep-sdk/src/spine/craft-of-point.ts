import type { TimelinePoint } from "./client-timeline";

/** How a payload's `meta.source` begins when it names a craft. */
export const CRAFT_SOURCE_PREFIX = "vessel:";

/** The node a craft's own readings are delivered from, as the envelope's `meta.source` names it. */
const CRAFT_NODE_PREFIX = "fleet.";

/**
 * The craft a reading describes, lower-cased as a payload's `meta.source`: the
 * payload's own word, else the craft whose node delivered it. An Uplink's payload
 * may carry no meta of its own, and a reading kept per craft is still delivered
 * from that craft's node.
 */
export function craftOfPoint(
  point: Pick<TimelinePoint<unknown>, "payload" | "meta">,
): string | undefined {
  const own = craftSourceOf(point.payload);
  if (own !== undefined) return own.toLowerCase();
  const node = point.meta.source;
  return typeof node === "string" && node.startsWith(CRAFT_NODE_PREFIX)
    ? `${CRAFT_SOURCE_PREFIX}${node.slice(CRAFT_NODE_PREFIX.length)}`.toLowerCase()
    : undefined;
}

/** The `meta.source` a payload carries, when it names a craft. */
export function craftSourceOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const meta = (payload as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const source = (meta as { source?: unknown }).source;
  return typeof source === "string" && source.startsWith(CRAFT_SOURCE_PREFIX)
    ? source
    : undefined;
}
