import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef } from "react";
import {
  followTouchdown,
  NO_TOUCHDOWN,
  type TouchdownSpeed,
  type TouchdownTrack,
} from "./touchdown";
import { widenTrendDomain } from "./trendDomain";

const DESCENT_HISTORY_MAX = 60;

/** What the widget reads of the craft at one draw, as far as its descent is remembered from it. */
export interface DescentReading {
  vesselId: string | undefined;
  /** Changes when a revert, a load or a restart of the game takes the descent back. */
  timeline: unknown;
  landed: boolean;
  /** m/s, negative while coming down. */
  verticalSpeed: number | undefined;
  /** The instant the flight figures were read at. */
  sampleUt: number | undefined;
  /** m/s, over the ground and into it together. */
  speed: number | undefined;
  /** Height of the craft's lowest point above the surface, m. */
  surfaceGap: number | null;
  /** Thrust over mass less gravity, m/s². Null when no thrust is reported. */
  brakingAcceleration: number | null;
  /** Wings or a parachute still to open can take the sink off a craft just above the ground. */
  airCanBrake: boolean;
  /** The speed the craft survives coming down at, as it is read now. */
  limit: Value<"m/s"> | null;
  /** `limit` is for the sink alone, on a craft landing on wheels. */
  onWheels: boolean;
  /** Degrees, at the predicted site. */
  slope: number | undefined;
  /** At the predicted site, m. */
  roughness: number | undefined;
}

/** What is remembered of one craft's descent. */
export interface DescentRecord {
  /** The last vertical speeds, oldest first, so a developing over-speed reads as a trend. */
  history: number[];
  /** The widest the vertical speed has been, with zero in it, or null before any. */
  domain: [number, number] | null;
  /** The limit as last read before the craft was down, since `vessel.landing` ends at the touchdown. */
  limit: Value<"m/s"> | null;
  onWheels: boolean;
  /** The ground as last predicted on the way down. Null on a screen opened after the landing. */
  ground: { slope?: number; roughness?: number } | null;
  /** The speed the craft came down at, which every speed reading loses in the impact. */
  touchdown: TouchdownSpeed | null;
}

interface Kept extends DescentRecord {
  track: TouchdownTrack;
}

interface Remembered {
  /** The reading the record was last brought up to date with, or null before the first. */
  reading: DescentReading | null;
  record: Kept;
}

const NOTHING_YET: Kept = {
  history: [],
  domain: null,
  limit: null,
  onWheels: false,
  ground: null,
  touchdown: null,
  track: NO_TOUCHDOWN,
};

function withTrend(record: Kept, { verticalSpeed }: DescentReading): Kept {
  if (verticalSpeed === undefined || !Number.isFinite(verticalSpeed))
    return record;
  return {
    ...record,
    history: [...record.history, verticalSpeed].slice(-DESCENT_HISTORY_MAX),
    domain: widenTrendDomain(record.domain, verticalSpeed),
  };
}

function withLimit(
  record: Kept,
  { landed, limit, onWheels }: DescentReading,
): Kept {
  return landed || limit === null ? record : { ...record, limit, onWheels };
}

function withGround(
  record: Kept,
  { landed, slope, roughness }: DescentReading,
): Kept {
  return landed || (slope === undefined && roughness === undefined)
    ? record
    : { ...record, ground: { slope, roughness } };
}

function withTouchdown(record: Kept, now: DescentReading): Kept {
  const { sampleUt, verticalSpeed, speed } = now;
  if (sampleUt === undefined || verticalSpeed === undefined) return record;
  if (speed === undefined || !Number.isFinite(speed)) return record;
  const track = followTouchdown(record.track, {
    ut: sampleUt,
    verticalSpeed,
    speed,
    height: now.surfaceGap,
    brakingAcceleration: now.brakingAcceleration,
    airCanBrake: now.airCanBrake,
    landed: now.landed,
  });
  return { ...record, track, touchdown: track.after.held };
}

/** Each part of the record, with the figures it is taken from: it takes a reading in only when one of them has changed. */
const PARTS: readonly {
  from: readonly (keyof DescentReading)[];
  take: (record: Kept, now: DescentReading) => Kept;
}[] = [
  { from: ["verticalSpeed"], take: withTrend },
  { from: ["landed", "limit", "onWheels"], take: withLimit },
  { from: ["landed", "slope", "roughness"], take: withGround },
  {
    from: [
      "sampleUt",
      "verticalSpeed",
      "speed",
      "surfaceGap",
      "brakingAcceleration",
      "airCanBrake",
      "landed",
    ],
    take: withTouchdown,
  },
];

function remember(before: Remembered, now: DescentReading): Remembered {
  const changed = (keys: readonly (keyof DescentReading)[]) =>
    keys.some(
      (key) =>
        before.reading === null || !Object.is(before.reading[key], now[key]),
    );
  // One craft's descent is not another's, and a reverted one is flown again.
  const from = changed(["vesselId", "timeline"]) ? NOTHING_YET : before.record;
  return {
    reading: now,
    record: PARTS.reduce(
      (record, part) => (changed(part.from) ? part.take(record, now) : record),
      from,
    ),
  };
}

/** The descent so far with `now` taken in, worked out in the draw that reads it, so recording it asks for no other. */
export function useDescentRecord(now: DescentReading): DescentRecord {
  const kept = useRef<Remembered>({ reading: null, record: NOTHING_YET });
  const next = remember(kept.current, now);
  // Kept only once the draw is on screen: one React repeats or drops must not count its reading twice.
  useEffect(() => {
    kept.current = next;
  });
  return next.record;
}
