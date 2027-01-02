import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type EntryPath,
  type EntryPoint,
  fieldOf,
  numberOf,
  pointAt,
  type StoredSample,
  touchdownUt,
} from "./entryPath";

/** The hottest a part gets against the temperature it survives. */
export interface PartHeat {
  title: string;
  /** Kelvin. */
  temperature: number;
  /** The share of its own limit it is at. */
  share: number;
}

/** One thing that happens on the way down, received where it was received and otherwise as predicted. */
export interface EntryMoment {
  ut: number;
  /** True where the figures are the craft's own, as received. */
  measured: boolean;
  /** Metres above sea level. */
  altitude?: number;
  /** m/s. */
  speed?: number;
  /** In g. */
  load?: number;
  heat?: PartHeat;
}

/** What happens on the way down. Each is absent where neither the craft nor the prediction says. */
export interface EntryMoments {
  peakHeat?: EntryMoment;
  /** The most the air loads the craft by before a parachute opens. */
  load?: EntryMoment;
  chutesPart?: EntryMoment;
  /** The parachutes opening fully, with the most the craft is loaded by from then to the ground. */
  chutesFull?: EntryMoment;
}

/** What has been received of the way down besides the flight itself. */
export interface EntryReceived {
  parts: readonly StoredSample[];
  landing: readonly StoredSample[];
}

/** A predicted peak must beat the one received by this share to be the one still to come, so the two meeting at the peak does not turn it over and over. */
const STILL_RISING = 1.01;

/** How near a moment a reading must be for the moment to have been received, s. */
const RECEIVED_WITHIN = 15;

/** The last second before the ground, whose load is the touchdown's. */
const TOUCHDOWN_SECONDS = 1;

/** The hottest part against its own limits in one reading of the craft's parts. */
function hottestPart(payload: unknown): PartHeat | undefined {
  const parts = fieldOf(payload, "parts");
  if (!Array.isArray(parts)) return undefined;
  let hottest: PartHeat | undefined;
  for (const part of parts) {
    const title = fieldOf(part, "title");
    for (const [at, limit] of [
      ["skinTemp", "skinMaxTemp"],
      ["currentTemp", "maxTemp"],
    ]) {
      const temperature = numberOf(part, at);
      const most = numberOf(part, limit);
      if (temperature === undefined || most === undefined || most <= 0)
        continue;
      const share = temperature / most;
      if (hottest && share <= hottest.share) continue;
      hottest = {
        title: typeof title === "string" ? title : "",
        temperature,
        share,
      };
    }
  }
  return hottest;
}

/** When a reading first says `is` after one that says it is not, or nothing where no such change was received. */
function changedAt(
  samples: readonly StoredSample[],
  is: (payload: unknown) => boolean | undefined,
): number | undefined {
  let was = false;
  for (const { validAt, payload } of samples) {
    const now = is(payload);
    if (now === undefined) continue;
    if (now && was) return validAt;
    if (now) return undefined;
    was = true;
  }
  return undefined;
}

const canopyIs =
  (...states: readonly string[]) =>
  (payload: unknown): boolean | undefined => {
    const state = fieldOf(payload, "parachuteDeployment");
    return typeof state === "string" ? states.includes(state) : undefined;
  };

/** Whether any parachute of the craft is out, by its parts. Nothing for a craft whose parts list none. */
function partChuteOut(payload: unknown): boolean | undefined {
  const states = parachuteWords(payload);
  return states.length === 0 ? undefined : states.includes("extended");
}

function parachuteWords(payload: unknown): unknown[] {
  const parts = fieldOf(payload, "parts");
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => {
    const modules = fieldOf(part, "moduleStates");
    return Array.isArray(modules)
      ? modules
          .filter((m) => fieldOf(m, "type") === "parachute")
          .map((m) => fieldOf(m, "state"))
      : [];
  });
}

/** True for a craft whose parts include a parachute that has not been cut. */
export function hasParachute(payload: unknown): boolean {
  return parachuteWords(payload).some((state) => state !== "broken");
}

/**
 * Whether a parachute is still closed at `ut`: by the craft's parts as last
 * received, less those the prediction has opened since. True for a craft whose
 * parts are not known.
 */
export function chutesLeft(
  payload: unknown,
  run: LiveRun | undefined,
  ut: number,
): boolean {
  const words = parachuteWords(payload);
  if (words.length === 0) return true;
  const closed = words.filter((w) => w === "stowed" || w === "armed").length;
  const opened = (run?.events ?? []).filter(
    (e) =>
      e.kind === "parachute" && e.opening === "semi-deployed" && e.ut <= ut,
  ).length;
  return closed > opened;
}

/** The point of `points` with the greatest load between two instants, off the engines. */
function mostLoaded(
  points: readonly EntryPoint[],
  from: number,
  to: number,
): EntryPoint | undefined {
  let most: EntryPoint | undefined;
  for (const p of points) {
    if (p.burning || p.load === undefined || p.ut < from || p.ut >= to)
      continue;
    if (most?.load === undefined || p.load > most.load) most = p;
  }
  return most;
}

interface Peak {
  value: number;
  /** The greatest is where the record starts, so the true peak may lie before it. */
  first: boolean;
  moment: EntryMoment;
}

/**
 * The peak that stands out of the greatest received so far, the greatest still
 * predicted, and the one predicted before. `closed` says nothing still to come
 * can beat the one received. A peak whose time went by unheard keeps the
 * figures it was predicted with, and one that went by before the first reading
 * is not given.
 */
function standingPeak(
  received: Peak | undefined,
  predicted: Peak | undefined,
  before: EntryMoment | undefined,
  beforeValue: number | undefined,
  heardAt: (ut: number) => boolean,
  lastHeard: number,
  closed: boolean,
): EntryMoment | undefined {
  if (
    predicted &&
    !predicted.first &&
    (!received || predicted.value > received.value * STILL_RISING)
  )
    return predicted.moment;
  const unheard =
    before !== undefined && !before.measured && !heardAt(before.ut);
  if (unheard && (beforeValue ?? 0) > (received?.value ?? 0)) return before;
  /* With no prediction, a peak still to come cannot be told from one that has gone by. */
  const over =
    predicted !== undefined ||
    closed ||
    (before !== undefined && before.ut <= lastHeard);
  if (received?.first) return before?.measured ? before : undefined;
  return received && over ? received.moment : undefined;
}

/**
 * What happens on the way down, from what was received and what the run says is
 * still to come. `before` is what the last call gave for the same descent,
 * which is where a moment that went by out of contact is remembered from.
 */
export function momentsOf(
  path: EntryPath,
  { parts, landing }: EntryReceived,
  run: LiveRun | undefined,
  before: EntryMoments = {},
): EntryMoments {
  const began = path.flown[0]?.ut ?? path.ahead[0]?.ut;
  if (began === undefined) return {};
  const lastHeard = path.flown.at(-1)?.ut ?? Number.NEGATIVE_INFINITY;
  const since = (samples: readonly StoredSample[]) =>
    samples.filter((s) => s.validAt >= began);
  const near = (uts: readonly number[]) => (ut: number) =>
    uts.some((at) => Math.abs(at - ut) <= RECEIVED_WITHIN);
  const flightHeard = near(path.flown.map((p) => p.ut));
  const heats = since(parts).flatMap((s) => {
    const heat = hottestPart(s.payload);
    return heat ? [{ ut: s.validAt, heat }] : [];
  });

  /* A run with no landing may have its hottest moment past the end of the path, where no place on the path is its own. */
  const ends =
    touchdownUt(run) === undefined ? path.ahead.at(-1)?.ut : undefined;
  const moment = (ut: number, measured: boolean): EntryMoment => {
    const p = ends !== undefined && ut > ends ? undefined : pointAt(path, ut);
    return { ut, measured, altitude: p?.altitude, speed: p?.speed };
  };

  const openings = (run?.events ?? []).filter((e) => e.kind === "parachute");
  const opening = (
    receivedAt: number | undefined,
    predictedAt: number | undefined,
    kept: EntryMoment | undefined,
  ): EntryMoment | undefined => {
    if (receivedAt !== undefined) return moment(receivedAt, true);
    if (predictedAt !== undefined && predictedAt > lastHeard)
      return moment(predictedAt, false);
    return kept && (kept.measured || kept.ut <= lastHeard) ? kept : undefined;
  };
  const partAt =
    changedAt(since(landing), canopyIs("semi-deployed", "deployed")) ??
    changedAt(since(parts), partChuteOut);
  const chutesPart = opening(partAt, openings[0]?.ut, before.chutesPart);
  const full = opening(
    changedAt(since(landing), canopyIs("deployed")),
    openings.find((e) => e.opening === "deployed")?.ut,
    before.chutesFull,
  );

  const openedAt = chutesPart?.ut ?? Number.POSITIVE_INFINITY;
  const closed = openedAt <= lastHeard;
  const loadPeak = (
    points: readonly EntryPoint[],
    measured: boolean,
    from: number,
    to: number,
  ): Peak | undefined => {
    const p = mostLoaded(points, from, to);
    return p?.load === undefined
      ? undefined
      : {
          value: p.load,
          first: p === points[0],
          moment: { ...moment(p.ut, measured), load: p.load },
        };
  };
  const groundAt =
    (touchdownUt(run) ?? Number.POSITIVE_INFINITY) - TOUCHDOWN_SECONDS;
  const load = standingPeak(
    loadPeak(path.flown, true, began, openedAt),
    loadPeak(
      path.ahead.slice(1),
      false,
      lastHeard,
      Math.min(openedAt, groundAt),
    ),
    before.load,
    before.load?.load,
    flightHeard,
    lastHeard,
    closed,
  );

  const hottest = heats
    .filter((h) => h.ut <= openedAt)
    .reduce<(typeof heats)[number] | undefined>(
      (best, h) => (best && best.heat.share >= h.heat.share ? best : h),
      undefined,
    );
  const due = run?.peakHeat;
  const peakHeat = standingPeak(
    hottest && {
      value: hottest.heat.share,
      first: hottest.ut === heats[0]?.ut,
      moment: { ...moment(hottest.ut, true), heat: hottest.heat },
    },
    due && {
      value: due.share,
      first: due.ut <= lastHeard,
      moment: {
        ...moment(due.ut, false),
        heat: {
          title: due.title,
          temperature: due.temperature,
          share: due.share,
        },
      },
    },
    before.peakHeat,
    before.peakHeat?.heat?.share,
    near(heats.map((h) => h.ut)),
    lastHeard,
    closed,
  );

  /* The run states the load of an opening still to come. The path is drawn a second apart, and an opening is over in less. */
  const stated = openings.flatMap((e) =>
    full && e.ut >= full.ut && e.ut > lastHeard ? (e.peakLoad ?? []) : [],
  );
  const loads = full && [
    loadPeak(path.flown, true, full.ut, groundAt)?.value ?? [],
    stated.length > 0
      ? stated
      : (loadPeak(path.ahead.slice(1), false, full.ut, groundAt)?.value ?? []),
  ];
  const jolt = loads?.flat().reduce((a, b) => Math.max(a, b), 0);
  const chutesFull = full && { ...full, load: jolt || full.load };
  return {
    ...(peakHeat ? { peakHeat } : {}),
    ...(load ? { load } : {}),
    ...(chutesPart ? { chutesPart } : {}),
    ...(chutesFull ? { chutesFull } : {}),
  };
}
