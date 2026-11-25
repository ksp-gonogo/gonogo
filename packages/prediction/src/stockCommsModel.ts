import type {
  CommsConfiguration,
  CommsEnd,
  CommsFrames,
  CommsLinkState,
  CommsModel,
} from "@ksp-gonogo/sitrep-sdk";
import { stockLinkStrength } from "@ksp-gonogo/sitrep-sdk";

/**
 * The input the stock comms model links by: the longest range, in metres, the
 * game's own range model gives each pair, captured when a node's antennas or power
 * change. A pair is keyed by {@link stockPairKey}.
 */
export interface StockCommsModelData {
  ranges: Readonly<Record<string, number>>;
}

/** The key a pair's longest range is stored under: the two ids in sorted order, joined by `|`. */
export function stockPairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function separation(from: CommsEnd, to: CommsEnd): number {
  const dx = from.position[0] - to.position[0];
  const dy = from.position[1] - to.position[1];
  const dz = from.position[2] - to.position[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/*
 * Stock CommNet has no data rate (null, never 0) and no route cost: a link carries or it does not,
 * and a route is chosen by the product of its links' strengths. A pair whose range
 * was not captured is not known, never estimated.
 */
const UNKNOWN: CommsLinkState = {
  known: false,
  connected: false,
  rateBitsPerSecond: null,
  strength: null,
  routeCost: null,
  receiverTechLevel: null,
};

/** The comms model for an install with no mod replacing the game's communications. */
export const stockCommsModel: CommsModel = {
  id: "stock",
  configure(data: unknown): CommsConfiguration {
    const ranges = (data as StockCommsModelData).ranges;
    return {
      linkAt(
        from: CommsEnd,
        to: CommsEnd,
        _ut: number,
        _frames: CommsFrames,
      ): CommsLinkState {
        const range = ranges[stockPairKey(from.id, to.id)];
        if (range === undefined) return UNKNOWN;
        const strength = stockLinkStrength(separation(from, to), range);
        if (strength === null) return UNKNOWN;
        return {
          known: true,
          connected: strength > 0,
          rateBitsPerSecond: null,
          strength,
          routeCost: null,
          receiverTechLevel: null,
        };
      },
    };
  },
};
