import {
  isValue,
  KSP_EDITOR_FACILITY_NAMES,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { asQuantityish, magnitudeOf } from "../shared/magnitude";
import type { LaunchSiteEntry } from "./pads";

export interface SavedShip {
  name: string;
  /** The `.craft` file name without its extension: unique within a facility folder, and what `ksp.launch` resolves. {@link name} is operator-chosen text and repeats across files. */
  file: string;
  /** The three figures below are null where the wire did not carry them. */
  partCount: number | null;
  totalMass: number | null;
  /** KSP's own `EditorFacility` name, verbatim: the label shown on the row. */
  facility: string;
  /** KSP's `EditorFacility` ordinal, `null` when none was sent: what decides the launch editor; {@link facility} is display only. */
  facilityOrdinal: number | null;
  requiresFunds: number | null;
  missingParts: string[];
  /** Kerbals the craft seats, null where the wire did not carry it. */
  crewSeats: number | null;
  /** Whether a command module needs no crew (a probe core), null where the wire did not carry it. */
  canFlyUnmanned: boolean | null;
  /** The fewest crew any command module needs, null when the craft has none or the wire did not carry it. */
  minimumCrew: number | null;
  /** The universal time of the craft's most recent launch, null when it has never been launched. */
  lastLaunched: Value<"ut"> | null;
  /** True when {@link lastLaunched} came from a vessel in the save sharing the craft's name rather than from a recorded launch. */
  lastLaunchedByName: boolean;
}

/** One row of a pad's list: a saved craft, or the vehicle standing on the pad. */
export interface PadCraft extends SavedShip {
  /** A vehicle standing on this pad, built and ready to fly. */
  standing: boolean;
  /** Whether a saved craft file describes it; without one only its name is known. */
  onFile: boolean;
  /** The name `ksp.launch` is sent: the vehicle's own for a standing one, else {@link file}. */
  launchName: string;
}

/**
 * The pad's list with its standing vehicles first. A saved craft of a standing
 * vehicle's name is that vehicle's row, so it is listed once, and none of its
 * missing parts apply to a vehicle already built. A vehicle with no name has
 * no row, since a launch could not name it.
 */
export function withStanding(
  pad: LaunchSiteEntry | undefined,
  craft: readonly SavedShip[],
): PadCraft[] {
  const saved = [...craft];
  const standing: PadCraft[] = [];
  const seen = new Set<string>();
  for (const name of pad?.standing ?? []) {
    const wanted = name.toLowerCase();
    if (!name || seen.has(wanted)) continue;
    seen.add(wanted);
    const at = saved.findIndex(
      (s) => s.name.toLowerCase() === wanted || s.file.toLowerCase() === wanted,
    );
    const onFile = at !== -1;
    const design = onFile
      ? saved.splice(at, 1)[0]
      : nameOnly(name, pad?.facility === "SPH" ? "SPH" : "VAB");
    standing.push({
      ...design,
      name,
      missingParts: [],
      standing: true,
      onFile,
      launchName: name,
    });
  }
  return [
    ...standing,
    ...saved.map((s) => ({
      ...s,
      standing: false,
      onFile: true,
      launchName: s.file,
    })),
  ];
}

/**
 * What an opened pad lists: {@link withStanding}, or, where the site takes only
 * certain vehicles, those alone, each described by its saved craft where one
 * shares its name.
 */
export function padList(
  pad: LaunchSiteEntry | undefined,
  craft: readonly SavedShip[],
): PadCraft[] {
  if (!pad?.launchable) return withStanding(pad, craft);
  const standing = new Set(pad.standing.map((name) => name.toLowerCase()));
  return withStanding({ ...pad, standing: pad.launchable }, craft)
    .filter((row) => row.standing)
    .map((row) => ({
      ...row,
      standing: standing.has(row.launchName.toLowerCase()),
    }));
}

/** A craft nothing but its name and editor is known about. */
function nameOnly(name: string, facility: string): SavedShip {
  return {
    name,
    file: name,
    partCount: null,
    totalMass: null,
    facility,
    facilityOrdinal: null,
    requiresFunds: null,
    missingParts: [],
    crewSeats: null,
    canFlyUnmanned: null,
    minimumCrew: null,
    lastLaunched: null,
    lastLaunchedByName: false,
  };
}

function launchTime(raw: unknown): Value<"ut"> | null {
  if (isValue(raw)) return raw as Value<"ut">;
  return typeof raw === "number" && Number.isFinite(raw)
    ? value("ut", raw)
    : null;
}

/** A count off the wire, as a bare number, null where it carried none. */
function countOf(raw: unknown): number | null {
  return magnitudeOf(asQuantityish(raw));
}

export function parseSavedShips(raw: unknown): SavedShip[] | null {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) return null;
  const out: SavedShip[] = [];
  const entries: unknown[] = raw;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === "string" ? e.name : null;
    if (!name) continue;
    out.push({
      name,
      file: typeof e.file === "string" && e.file ? e.file : name,
      partCount: countOf(e.partCount),
      totalMass: magnitudeOf(asQuantityish(e.totalMass)),
      facility: typeof e.facility === "string" ? e.facility : "",
      facilityOrdinal:
        typeof e.facilityOrdinal === "number" ? e.facilityOrdinal : null,
      requiresFunds: magnitudeOf(asQuantityish(e.requiresFunds)),
      missingParts: Array.isArray(e.missingParts)
        ? e.missingParts.filter((p): p is string => typeof p === "string")
        : [],
      crewSeats: countOf(e.crewSeats),
      canFlyUnmanned:
        typeof e.canFlyUnmanned === "boolean" ? e.canFlyUnmanned : null,
      minimumCrew: countOf(e.minimumCrew),
      lastLaunched: launchTime(e.lastLaunchedUt),
      lastLaunchedByName: e.lastLaunchedByName === true,
    });
  }
  return out;
}

/**
 * The craft most recently launched first, then the ones never launched in
 * name order. A craft with no launch time sorts with the never-launched ones,
 * so a craft is never ranked on a time that is not a fact.
 */
export function sortByLastLaunched(
  ships: readonly SavedShip[],
): readonly SavedShip[] {
  return [...ships].sort(byLastLaunched);
}

function byLastLaunched(a: SavedShip, b: SavedShip): number {
  const { lastLaunched: first } = a;
  const { lastLaunched: second } = b;
  if (first === null && second === null) return a.name.localeCompare(b.name);
  if (first === null) return 1;
  if (second === null) return -1;
  if (first.greaterThan(second)) return -1;
  if (second.greaterThan(first)) return 1;
  return a.name.localeCompare(b.name);
}

/**
 * The editor a saved craft launches from, as `ksp.launch` spells it. Resolved
 * from the ordinal, never substituted with a default: a default in a dispatched
 * argument launches a spaceplane from the pad. An unknown ordinal passes the
 * raw name through so the mod refuses it visibly.
 */
export function launchFacilityArg(ship: SavedShip): string {
  const resolved =
    ship.facilityOrdinal === null
      ? undefined
      : KSP_EDITOR_FACILITY_NAMES.get(ship.facilityOrdinal);
  // `None` is not an editor: let the mod refuse rather than choosing one on the player's behalf.
  if (resolved === undefined || resolved === "None") return ship.facility;
  return resolved;
}

/**
 * The craft this pad can take: a VAB craft from a pad, an SPH craft from a
 * runway, matched on the editor resolved from the ordinal. A site whose
 * facility is neither offers every craft, since hiding the fleet is a claim
 * we cannot make.
 */
export function craftForPad(
  pad: LaunchSiteEntry | undefined,
  ships: readonly SavedShip[] | null,
): readonly SavedShip[] {
  if (ships === null) return [];
  if (pad === undefined) return ships;
  if (pad.facility !== "VAB" && pad.facility !== "SPH") return ships;
  return ships.filter((s) => launchFacilityArg(s) === pad.facility);
}

/**
 * Why the save cannot launch a craft now, one line per cause: more than the
 * funds on hand, parts still locked, no command module, or a craft that needs
 * crew when too few kerbals are free. `freeCrew` is the count of available
 * kerbals, null when the roster is unread, and a craft or roster the wire did
 * not read never blocks. Null for a craft it can launch.
 */
export function shipBlockedReason(
  ship: SavedShip,
  fundsAvailable: number,
  freeCrew: number | null = null,
): string | null {
  const causes = [
    ship.requiresFunds !== null && ship.requiresFunds > fundsAvailable
      ? "Insufficient funds"
      : null,
    ship.missingParts.length > 0
      ? `Missing: ${ship.missingParts.join(", ")}`
      : null,
    crewCause(ship, freeCrew),
  ].filter((cause) => cause !== null);
  return causes.length === 0 ? null : causes.join("\n");
}

function crewCause(ship: SavedShip, freeCrew: number | null): string | null {
  if (ship.canFlyUnmanned !== false) return null;
  if (ship.minimumCrew === null) return "No command module";
  if (freeCrew === null || freeCrew >= ship.minimumCrew) return null;
  return freeCrew === 0
    ? "Needs crew, and no kerbal is free"
    : `Needs ${ship.minimumCrew} crew, ${freeCrew} free`;
}

/** A craft the save cannot launch now: parts still locked, funds short, or crew it needs that is not free. */
export function shipBlocked(
  ship: SavedShip,
  fundsAvailable: number,
  freeCrew: number | null = null,
): boolean {
  return shipBlockedReason(ship, fundsAvailable, freeCrew) !== null;
}

/** The selection key of the craft open in the editor, which no saved file can carry. */
export const EDITOR_CRAFT_KEY = "\u0000editor";

/** The craft open in the editor, as the first row of the craft list. */
export interface LiveEditorCraft {
  name: string;
  /** The tag the row carries, such as "In VAB". */
  label: string;
  /** The craft's total mass, null where the wire did not carry it. */
  mass: Value<"t"> | null;
}

/**
 * The craft the editor holds now, named as the editor names it. Null outside
 * the VAB and the SPH, where there is nothing to launch from an editor.
 */
export function liveEditorCraft(
  craft: { name: string; facility: string; mass: Value<"t"> | null } | null,
): LiveEditorCraft | null {
  if (craft === null) return null;
  if (craft.facility !== "VAB" && craft.facility !== "SPH") return null;
  return {
    name: craft.name || "Unnamed craft",
    label: `In ${craft.facility}`,
    mass: craft.mass,
  };
}
