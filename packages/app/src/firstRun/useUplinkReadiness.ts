/*
 * The reading a new operator needs on first boot: for every Uplink the running
 * mod says is installed, did a client for it actually load.
 *
 * It is a join of two things the app already has and never puts side by side.
 * `system.uplinkHealth` is the mod's own roster of what is installed; the
 * loader's outcome store is what the browser managed to do about it. Neither
 * alone answers the question, because an id present in one and absent from the
 * other is exactly the case worth surfacing.
 *
 * There is no fetch here. An earlier version of this hook read a central index
 * over the network to offer a download; that index is gone and so is the
 * download, so both inputs are already-live subscriptions and nothing can fail
 * to arrive except the roster itself.
 */

import { logger } from "@ksp-gonogo/logger";
import type {
  ContractVersionReading,
  SystemUplinkHealth,
  UplinkHealthEntry,
} from "@ksp-gonogo/sitrep-client";
import { useStream } from "@ksp-gonogo/sitrep-client";
import { useEffect, useSyncExternalStore } from "react";
import {
  getUplinkOutcomes,
  subscribeUplinkOutcomes,
  type UplinkLoadOutcome,
} from "../uplinks/loaderState";
import { useUplinkClientNotes } from "../uplinks/uplinkClientNotes";

/**
 * One Uplink's resolved client state.
 *
 * `no-client` and `quarantined` are deliberately separate. A quarantine is a
 * client that was found and refused, and it carries the refusal reason;
 * `skipped` is the operator's own answer at the consent prompt, a choice that
 * is not a fault;
 * `no-client` is nothing having been attempted at all, which the app cannot
 * explain further from here and does not pretend to.
 */
export type UplinkReadinessState =
  | "loaded"
  | "loading"
  | "quarantined"
  | "skipped"
  | "contract-mismatch"
  | "no-client"
  | "mod-only"
  | "unavailable";

export interface UplinkReadinessEntry {
  /** The mod-reported id, and the join key. */
  id: string;
  /** The loader's resolved name where it recorded one, else the name the Uplink gives itself, else the id. */
  name: string;
  /** The version one of the two sides reported, or null when neither did. */
  version: string | null;
  /** Present in the mod's roster. False for a client loaded from an earlier session. */
  installed: boolean;
  /** The mod's `available` flag and its own health both allow it, meaningful only when `installed`. */
  modAvailable: boolean;
  /** The mod's own reason, carried verbatim and never reworded. */
  modReason: string | null;
  /** The contract version this Uplink was built against, as the mod reports it. */
  declaredContract: ContractVersionReading | null;
  /** The contract version the running mod speaks, repeated per row so a row renders alone. */
  coreContract: ContractVersionReading | null;
  /** The mod's whole roster row, health self-report included, or null for an id the mod does not list. */
  rosterEntry: UplinkHealthEntry | null;
  /**
   * Part of the core mod rather than an add-on the operator installed: the mod
   * lists it with no author and no repository, which every installable Uplink
   * declares. An Uplink the mod refused for its contract also lists neither,
   * but it is an add-on whose refusal the operator needs, so it is never
   * bundled. The setup does not count a bundled Uplink or draw a row for it.
   */
  bundled: boolean;
  /** The source repository the Uplink's manifest names, or null when it names none. */
  repo: string | null;
  /** The mod took it down after it threw while the game was running, rather than refusing it at load. */
  stoppedWhileRunning: boolean;
  /** The recorded load outcome, or null when nothing was attempted for this id. */
  outcome: UplinkLoadOutcome | null;
  state: UplinkReadinessState;
  /**
   * What the loaded client says is wrong from this browser, such as a sidecar it
   * cannot reach, which the mod half cannot see. Null while it has nothing to say.
   */
  clientNote?: string | null;
}

/**
 * A contract-major refusal, recognised by applying the mod's own rule to the
 * mod's own two numbers rather than by re-adjudicating anything: the host
 * refused it (`available: false`) and the majors differ. Both versions have to
 * have arrived, so an older mod that reports neither reads as a plain
 * unavailability, which is what it was before the numbers existed.
 */
function isContractRefusal(
  modAvailable: boolean,
  declared: ContractVersionReading | null,
  core: ContractVersionReading | null,
): boolean {
  return (
    !modAvailable &&
    declared !== null &&
    core !== null &&
    declared.major !== core.major
  );
}

/**
 * A contract refusal outranks every load outcome, `loaded` included. The mod
 * never ran that Uplink's `Register`, so nothing it declares is being served
 * whatever the browser managed to do with its client, and a row reading "client
 * loaded" over a dead mod half is the same silence in a friendlier font.
 */
function stateOf(
  outcome: UplinkLoadOutcome | null,
  installed: boolean,
  modAvailable: boolean,
  contractRefused: boolean,
  declaresClient: boolean,
): UplinkReadinessState {
  if (installed && contractRefused) return "contract-mismatch";
  if (outcome?.status === "loaded") return "loaded";
  /* A client waiting on its Uplink loads by itself once the Uplink is ready. */
  if (outcome?.status === "loading" || outcome?.status === "waiting")
    return "loading";
  if (outcome?.status === "quarantined" && outcome.skippedByOperator)
    return "skipped";
  if (outcome?.status === "quarantined") return "quarantined";
  if (installed && !modAvailable) return "unavailable";
  if (installed && !declaresClient) return "mod-only";
  return "no-client";
}

/**
 * The pure join. One row per id in either input, roster order first so the rows
 * read in the order the mod lists them, then any id that loaded but is no
 * longer in the roster: an operator's running widget must not vanish from this
 * list because the mod stopped reporting it mid-session.
 *
 * `clientDeclarations` is the ids whose mod half names a client to load. An
 * installed Uplink outside it, with no load tried, is `mod-only`: it has no
 * client to be missing. `undefined` means the mod has not said, which is read as
 * every Uplink declaring one rather than as none.
 *
 * `bundledIds` is the ids of the Uplinks that ship inside the core mod; none
 * when the mod has not said.
 *
 * `rows` is what the raw `system.uplinks` row says of each Uplink beyond its
 * health: its repository and whether it stopped while the game was running.
 *
 * `roster` is tri-state. `undefined` means the mod has not answered yet and
 * `null` means it answered with a tombstone; both contribute no roster rows,
 * and only the hook's `loading` flag tells them apart.
 */
export function computeUplinkReadiness(
  roster: SystemUplinkHealth | null | undefined,
  outcomes: readonly UplinkLoadOutcome[],
  clientDeclarations?: ReadonlySet<string>,
  bundledIds?: ReadonlySet<string>,
  rows?: ReadonlyMap<string, RosterRowFacts>,
): UplinkReadinessEntry[] {
  const rosterById = new Map(
    (roster?.uplinks ?? []).map((entry) => [entry.id, entry]),
  );
  const outcomeById = new Map(outcomes.map((outcome) => [outcome.id, outcome]));
  const ids = new Set<string>([...rosterById.keys(), ...outcomeById.keys()]);

  const coreContract = roster?.coreContract ?? null;

  return [...ids].map((id) => {
    const rosterEntry = rosterById.get(id);
    const outcome = outcomeById.get(id) ?? null;
    const installed = rosterEntry !== undefined;
    const healthUnavailable = rosterEntry?.health.state === "unavailable";
    const modAvailable =
      (rosterEntry?.available ?? false) && !healthUnavailable;
    const declaredContract = rosterEntry?.contract ?? null;
    const contractRefused = isContractRefusal(
      modAvailable,
      declaredContract,
      coreContract,
    );
    return {
      id,
      name: outcome?.name ?? rosterEntry?.name ?? id,
      version: rosterEntry?.version ?? outcome?.version ?? null,
      installed,
      modAvailable,
      modReason:
        rosterEntry?.reason ??
        (healthUnavailable ? rosterEntry.health.detail : null),
      declaredContract,
      coreContract,
      rosterEntry: rosterEntry ?? null,
      bundled: installed && (bundledIds?.has(id) ?? false),
      repo: rows?.get(id)?.repo ?? null,
      stoppedWhileRunning:
        installed && rows?.get(id)?.stoppedWhileRunning === true,
      outcome,
      state: stateOf(
        outcome,
        installed,
        modAvailable,
        contractRefused,
        clientDeclarations?.has(id) ?? true,
      ),
    };
  });
}

/** The fields of a raw `system.uplinks` entry that say whether the Uplink ships a client and whether it is compiled into the core mod. */
/** What a raw `system.uplinks` row says of an Uplink that its decoded health row does not carry. */
export interface RosterRowFacts {
  repo: string | null;
  stoppedWhileRunning: boolean;
}

interface RawClientDeclarations {
  uplinks: Array<{
    id: string;
    bundled?: boolean;
    repo?: string | null;
    stoppedWhileRunning?: boolean;
    expectedClientHash?: string | null;
    clientSource?: unknown;
  }>;
}

/**
 * The Uplinks compiled into the core mod that are not working as shipped: the
 * mod could not load the assembly, or the browser quarantined the client. An
 * expansion that is not installed reads as unavailable health and is not one.
 */
export function bundledDefects(
  entries: readonly UplinkReadinessEntry[],
): Array<{ id: string; reason: string }> {
  const defects: Array<{ id: string; reason: string }> = [];
  for (const entry of entries) {
    if (!entry.bundled) continue;
    if (entry.outcome?.status === "quarantined") {
      defects.push({
        id: entry.id,
        reason: entry.outcome.reason ?? "the client was refused",
      });
      continue;
    }
    if (entry.rosterEntry?.available === false)
      defects.push({
        id: entry.id,
        reason: entry.rosterEntry.reason ?? "the mod did not load it",
      });
  }
  return defects;
}

const bundledLog = logger.tag("uplink-bundled");
const reportedDefects = new Set<string>();

export interface UseUplinkReadinessResult {
  entries: UplinkReadinessEntry[];
  /** True only while the mod has said nothing at all yet. */
  waitingForMod: boolean;
}

/**
 * Live wrapper over {@link computeUplinkReadiness}: the `system.uplinkHealth`
 * stream and the loader's outcome store, re-derived whenever either moves.
 */
export function useUplinkReadiness(): UseUplinkReadinessResult {
  const reading = useStream<SystemUplinkHealth>("system.uplinkHealth");
  // A held roster is still the roster: uplinks do not come and go with the link.
  const roster =
    reading.state === "observed" || reading.state === "held"
      ? reading.value
      : reading.state === "absent"
        ? null
        : undefined;
  const outcomes = useSyncExternalStore(
    subscribeUplinkOutcomes,
    getUplinkOutcomes,
  );
  const declarations = useStream<RawClientDeclarations>("system.uplinks");
  const clientDeclarations =
    declarations.state === "observed" || declarations.state === "held"
      ? new Set(
          declarations.value.uplinks
            .filter((u) => u.expectedClientHash != null || u.clientSource)
            .map((u) => u.id),
        )
      : undefined;

  const bundledIds =
    declarations.state === "observed" || declarations.state === "held"
      ? new Set(
          declarations.value.uplinks
            .filter((u) => u.bundled === true)
            .map((u) => u.id),
        )
      : undefined;

  const rows =
    declarations.state === "observed" || declarations.state === "held"
      ? new Map(
          declarations.value.uplinks.map((u) => [
            u.id,
            {
              repo: u.repo ?? null,
              stoppedWhileRunning: u.stoppedWhileRunning === true,
            },
          ]),
        )
      : undefined;

  const joined = computeUplinkReadiness(
    roster,
    outcomes,
    clientDeclarations,
    bundledIds,
    rows,
  );
  const notes = useUplinkClientNotes(joined.map((entry) => entry.id));

  useEffect(() => {
    for (const { id, reason } of bundledDefects(joined)) {
      const key = `${id}:${reason}`;
      if (reportedDefects.has(key)) continue;
      reportedDefects.add(key);
      bundledLog.error(`bundled Uplink ${id} is not working: ${reason}`);
    }
  });

  return {
    entries: joined.map((entry) => ({
      ...entry,
      clientNote: notes.get(entry.id) ?? null,
    })),
    waitingForMod: roster === undefined,
  };
}
