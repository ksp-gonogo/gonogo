import { isValue, type Value } from "@ksp-gonogo/sitrep-sdk";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";

export interface LaunchSiteEntry {
  name: string;
  displayName: string;
  facility: string;
  /** The `trackingStation.bodies` index of the body the site stands on; `null` when the site reported none. */
  bodyIndex: number | null;
  /** Surface latitude of the site; `null` when it reported none, never a zero. */
  latitude: Value<"°"> | null;
  /** Surface longitude of the site, `null` under the same condition as {@link latitude}. */
  longitude: Value<"°"> | null;
  /** Whether the site ships with the game; `null` when it did not say, which is not a claim of either. */
  isStock: boolean | null;
  /**
   * Whether a vessel is standing on this pad, `null` when this site reports no
   * occupancy at all. The mod reports occupancy for the stock VAB pad alone, so
   * every other site carries `null`, not a claim that it is clear.
   */
  occupied: boolean | null;
  /** The occupying vessel's name; `null` whenever {@link occupied} is not true. */
  occupantName: string | null;
  /** The occupying vessel's id, the one a recovery names; `null` whenever {@link occupied} is not true or the mod sent none. */
  occupantId: string | null;
  /** Vehicles standing ready here that are not vessels of the game yet, by name, an empty string for one with none; empty when nothing reports any. They do not block a launch. */
  standing: readonly string[];
  /** The names of the only vehicles that can be launched from here, null when nothing limits the site and any saved craft may be. */
  launchable: readonly string[] | null;
}

/** Whether something is standing on the pad: a vessel holding it, or a vehicle ready on it. */
export function isPadTaken(site: LaunchSiteEntry): boolean {
  return site.occupied === true || site.standing.length > 0;
}

/** Whether nobody has said what is on this pad. */
export function isPadUnreported(site: LaunchSiteEntry): boolean {
  return site.occupied === null && site.standing.length === 0;
}

/**
 * Parse `spaceCenter.launchSites`; null when the channel is absent so the
 * picker collapses. Every entry is selectable: the mod enumerates only the
 * sites available to launch from.
 */
export function parseLaunchSites(raw: unknown): LaunchSiteEntry[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return null;
  const out: LaunchSiteEntry[] = [];
  const entries: unknown[] = raw;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === "string" ? e.name : null;
    if (!name) continue;
    out.push({
      name,
      displayName:
        typeof e.displayName === "string" && e.displayName
          ? e.displayName
          : name,
      facility: typeof e.editorFacility === "string" ? e.editorFacility : "",
      bodyIndex: typeof e.bodyIndex === "number" ? e.bodyIndex : null,
      latitude: isValue(e.latitude) ? (e.latitude as Value<"°">) : null,
      longitude: isValue(e.longitude) ? (e.longitude as Value<"°">) : null,
      isStock: typeof e.isStock === "boolean" ? e.isStock : null,
      // Only a real boolean is an answer; anything else is a site that reported no occupancy.
      occupied: typeof e.padOccupied === "boolean" ? e.padOccupied : null,
      occupantName:
        typeof e.padVesselTitle === "string" && e.padVesselTitle
          ? e.padVesselTitle
          : null,
      occupantId:
        typeof e.padVesselId === "string" && e.padVesselId
          ? e.padVesselId
          : null,
      standing: Array.isArray(e.standingVehicles)
        ? e.standingVehicles.filter((v): v is string => typeof v === "string")
        : [],
      launchable: Array.isArray(e.launchableVehicles)
        ? e.launchableVehicles.filter((v): v is string => typeof v === "string")
        : null,
    });
  }
  return out;
}

/**
 * The pads, with the taken ones first, stable otherwise.
 * An unreported pad keeps its place, so silence never outranks the stock pad
 * that answers.
 */
export function orderPads(
  sites: readonly LaunchSiteEntry[],
): LaunchSiteEntry[] {
  return [...sites].sort(
    (a, b) => (isPadTaken(a) ? 0 : 1) - (isPadTaken(b) ? 0 : 1),
  );
}

/**
 * The name of every body a pad can stand on that is not the home world, by
 * index. The home world is the unmarked case, so it is left out; a body whose
 * home flag is unreported keeps its name, since naming it is still true.
 */
export function awayBodyNames(
  bodies: readonly {
    index: number;
    name?: string | null;
    isHome?: boolean | null;
  }[],
): ReadonlyMap<number, string> {
  const out = new Map<number, string>();
  for (const body of bodies) {
    if (!body.name || body.isHome === true) continue;
    out.set(body.index, body.name);
  }
  return out;
}

/** The body a pad names beside its kind: only one resolved and away from home, never a guess. */
export function padBodyName(
  site: LaunchSiteEntry,
  awayBodies: ReadonlyMap<number, string>,
): string | null {
  if (site.bodyIndex === null) return null;
  return awayBodies.get(site.bodyIndex) ?? null;
}

/** What a site's `EditorFacility` makes it, in the operator's words. */
export function padKindLabel(facility: string): string {
  if (facility === "VAB") return "Pad";
  if (facility === "SPH") return "Runway";
  return facility || NULL_DISPLAY;
}

// "all clear" needs every pad to have answered; otherwise it is a count of those that did.
function clearanceTerm(
  pads: number,
  occupied: number,
  unreported: number,
): string {
  if (occupied > 0) return `${occupied} occupied`;
  if (unreported === 0) return "all clear";
  return `${pads - unreported} clear`;
}

/** The subtitle's account of the pads; every pad silent about occupancy is not every pad clear. */
export function padSummary({
  pads,
  occupied,
  unreported,
}: {
  pads: number;
  occupied: number;
  unreported: number;
}): string {
  if (pads === 0) return "No pads";
  const label = `${pads} pad${pads === 1 ? "" : "s"}`;
  if (unreported === pads) return `${label} · occupancy unreported`;
  const parts = [label, clearanceTerm(pads, occupied, unreported)];
  if (unreported > 0) parts.push(`${unreported} unreported`);
  return parts.join(" · ");
}

/** The line for vehicles standing ready, an empty name reading as no value. */
export function standingText(names: readonly string[]): string {
  return `On pad: ${names.map((v) => v || NULL_DISPLAY).join(", ")}`;
}

/** What is standing on this pad, including the case where nobody said. */
export function occupancyText(site: LaunchSiteEntry): string {
  if (site.occupied === true) {
    return `On pad: ${site.occupantName ?? NULL_DISPLAY}`;
  }
  if (site.standing.length > 0) return standingText(site.standing);
  if (site.occupied === false) return "Clear";
  return "Occupancy unreported";
}
