import type {
  CatalogEntry,
  OrbitStatesInput,
  Value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  conicElements,
  restsOnBody,
  ringPlace,
} from "./vesselOrbitsContribution";

/** The flown craft as its command centre's record draws it: the conic the record gives, and where on it the craft is at the instant on screen. */
export interface RecordedCraft {
  parentName: string;
  sma: number;
  ecc: number;
  /** Longitude of the ascending node, degrees. */
  lan: number;
  /** Argument of periapsis, degrees. */
  argPe: number;
  /** Inclination, degrees. */
  inclination: number;
  /** True anomaly at the instant on screen, degrees. */
  trueAnomaly: number;
}

/**
 * The record's orbit as the propagation provider is asked about it: its conic,
 * its place as a mean anomaly at an epoch, its body and that body's pull. Null
 * when any of them is unread: an unread element is never filled in.
 */
export function recordedOrbit({
  entry,
  nameOf,
  muOf,
}: {
  entry: CatalogEntry | undefined;
  nameOf: (bodyIndex: number) => string | undefined;
  muOf: (bodyName: string) => number | null | undefined;
}): (OrbitStatesInput & { parentName: string }) | null {
  if (entry == null || entry.bodyIndex == null) return null;
  const parentName = nameOf(entry.bodyIndex);
  if (parentName === undefined) return null;
  const elements = conicElements(entry);
  const place = ringPlace(entry);
  const mu = muOf(parentName);
  if (elements === null || place === null || mu == null) return null;
  return {
    parentName,
    referenceBodyIndex: entry.bodyIndex,
    sma: elements.sma,
    ecc: elements.ecc,
    inc: elements.inclination,
    lan: elements.lan,
    argPe: elements.argPe,
    meanAnomalyAtEpoch: place.meanAnomalyAtEpoch,
    epoch: place.epoch,
    mu,
  };
}

/**
 * The flown craft as its command centre's record places it, when the record
 * knows more than the craft's own report: the record's place was fixed after
 * the instant the report's elements are for, which is the case once the centre
 * has seen the craft since it last heard from it. Null when the record is no
 * newer, when its orbit, its body or that body's gravitational parameter is
 * unread, and when the propagation provider has not placed the craft at the
 * instant on screen: `anomalyAt` answers where on the record's orbit it is.
 */
export function recordedFlownCraft({
  entry,
  reportEpoch,
  nameOf,
  muOf,
  anomalyAt,
}: {
  entry: CatalogEntry | undefined;
  /** The instant the craft's own report's elements are for; undefined when no report has arrived. */
  reportEpoch: Value<"ut"> | undefined;
  nameOf: (bodyIndex: number) => string | undefined;
  muOf: (bodyName: string) => number | null | undefined;
  anomalyAt: (orbit: OrbitStatesInput) => number | null;
}): RecordedCraft | null {
  const placedAt = entry?.placeAsOfUt;
  if (entry == null || placedAt == null) return null;
  if (restsOnBody(entry.situation)) return null;
  if (!placedAt.isFinite()) return null;
  if (reportEpoch !== undefined && !placedAt.greaterThan(reportEpoch)) {
    return null;
  }
  const orbit = recordedOrbit({ entry, nameOf, muOf });
  const elements = conicElements(entry);
  if (orbit === null || elements === null) return null;
  const trueAnomaly = anomalyAt(orbit);
  if (trueAnomaly === null) return null;
  return { parentName: orbit.parentName, ...elements, trueAnomaly };
}
