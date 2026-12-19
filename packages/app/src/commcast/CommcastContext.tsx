import { useTelemetry } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import {
  useObservedVantage,
  useTelemetryClientOptional,
} from "@ksp-gonogo/sitrep-client";
import type {
  CommandCentreEntry,
  UnreachableCentreEntry,
  UnreachableReason,
  Value,
} from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { useSeat, useUtNow } from "@ksp-gonogo/sitrep-sdk/spine";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getStationKey } from "../peer/stationPeerId";
import { useExplicitStationNameOptional } from "../stationIdentity";
import { CommcastLog } from "./CommcastLog";
import { useCommcastLogOptional } from "./CommcastLogContext";
import { attachCommcastModLink } from "./CommcastModLink";
import type { PlannedContact } from "./commcastSendStatus";
import {
  type SeparationMatrix,
  separationBetween,
  transitSecondsOf,
  type Vantage,
} from "./reveal";
import type { CommsRecipient, RecipientId } from "./types";

const CommcastContext = createContext<CommcastLog | null>(null);

/**
 * Mounts this screen's own log and puts it on the mod.
 *
 * Every screen runs the same log. A host's is built at screen level (see
 * `MainScreen`) so it hears what is said to its vantage whether or not the tile
 * is showing, and reaches the widget through `CommcastLogProvider`; every other
 * screen builds its own here, on whatever Sitrep client it reads from.
 */
export function CommcastProvider({
  log: injected,
  children,
}: {
  /** Overrides the log this screen would build; for tests and probes. */
  log?: CommcastLog | null;
  children: ReactNode;
}) {
  const client = useTelemetryClientOptional();
  const fromContext = useCommcastLogOptional();
  const me = useLocalParticipant();
  const [built, setBuilt] = useState<CommcastLog | null>(null);

  const log = injected ?? fromContext ?? built;

  useEffect(() => {
    if (injected !== undefined || fromContext) return;
    /*
     * Keyed on the STATION key, which is this screen's stable identity. Two
     * tabs on one browser are two vantages with two logs, and a single key
     * would silently merge them into one, which is the central store in
     * miniature.
     */
    setBuilt(new CommcastLog({ screenKey: me.stationKey }));
  }, [injected, fromContext, me.stationKey]);

  /*
   * The log has to know where it is standing before it can tell its own mail
   * from everyone else's, and the vantage comes off the first frame, which is
   * later than the log exists.
   */
  useEffect(() => log?.setVantage(me.vantageId), [log, me.vantageId]);

  /*
   * A colleague's message at this vantage is timed by the same published
   * separations this screen times its own by.
   */
  const pairs = useSeparationMatrix();
  useEffect(() => {
    if (!log) return;
    log.setSeparations((to) => {
      // Before the first frame says where this screen stands there is nothing to measure from.
      if (me.vantageId === undefined) return undefined;
      const sep = separationBetween(me.vantageId, to, undefined, pairs);
      // A pair nothing has measured yet is not zero, and is left to be timed when it is.
      if (sep.kind === "unmeasured") return undefined;
      const seconds = transitSecondsOf(sep);
      return seconds === null ? null : value("s", seconds);
    });
    return () => log.setSeparations(undefined);
  }, [log, me.vantageId, pairs]);

  useEffect(() => {
    if (!log || !client || fromContext) return;
    return attachCommcastModLink(log, client);
  }, [log, client, fromContext]);

  return (
    <CommcastContext.Provider value={log}>{children}</CommcastContext.Provider>
  );
}

/** The game clock's present as a `ut` value, or `undefined` until the clock has one. */
export function useCommcastNow(): Value<"ut"> | undefined {
  const ut = useUtNow();
  return useMemo(() => (ut === undefined ? undefined : value("ut", ut)), [ut]);
}

/** This screen's log, or null before it has been built. */
export function useCommcastLog(): CommcastLog | null {
  return useContext(CommcastContext);
}

/**
 * Who the operator at this screen is.
 *
 * `stationKey` rather than a peer id: a peer id is fresh on every page load, so
 * attributing a message to one means the author of something said an hour ago
 * stops being the same person after they refresh. `vantageId` is the observed
 * vantage, which on a station is its host's, correctly: a station reads the
 * host's relayed frames, so the two are genuinely co-located.
 */
export function useLocalParticipant(): {
  stationKey: string;
  name: string;
  seat: ReturnType<typeof useSeat>;
  vantageId: string | undefined;
} {
  const seat = useSeat();
  const typed = useExplicitStationNameOptional();
  const vantageId = useObservedVantage();
  const roster = useTelemetry("commandCentre.roster");
  const rostered =
    roster.state === "observed" || roster.state === "held"
      ? roster.value
      : undefined;
  const centreName =
    vantageId === undefined
      ? undefined
      : rostered?.find((e) => e.id === vantageId)?.displayName;
  /*
   * Per seat, so a pilot page and the main screen in one browser keep separate
   * logs: a shared one would show the pilot the centre's outbox.
   */
  const stationKey = useMemo(() => getStationKey(undefined, seat), [seat]);
  // A name an operator typed wins; otherwise the centre the screen sits at.
  // A screen with neither still has a seat, and the seat is a truthful thing
  // to be called. Blank is the one thing it must never be: "from the ground"
  // and "from nobody" must not read the same.
  const name =
    typed ?? centreName ?? (seat === "pilot" ? "Pilot" : "Mission Control");
  return useMemo(
    () => ({ stationKey, name, seat, vantageId }),
    [stationKey, name, seat, vantageId],
  );
}

/**
 * The published vantage-to-vantage separations, as a lookup.
 *
 * `commandCentre.separation` carries the rows the mod already computes for its
 * own delay ledger, so this is the server's number rather than a client
 * derivation: the geometry is solved once, in the place that knows it. Sparse by
 * contract, because an unroutable pair has no separation to quote and a zero
 * would make an unreachable correspondent look merely distant.
 *
 * `undefined` until the first frame lands, which is what keeps a fresh page load
 * out of the `unmeasured` arm for a pair it simply has not heard about yet.
 */
export function useSeparationMatrix(): SeparationMatrix | undefined {
  const reading = useTelemetry("commandCentre.separation");
  const pairs =
    reading.state === "observed"
      ? reading.value.pairs
      : reading.state === "held"
        ? reading.value.pairs
        : undefined;
  return useMemo(() => {
    if (!pairs) return undefined;
    const byFrom = new Map<string, Map<string, number>>();
    for (const pair of pairs) {
      const seconds = pair.oneWaySeconds?.magnitude;
      if (seconds === undefined || !Number.isFinite(seconds)) continue;
      let row = byFrom.get(pair.from);
      if (!row) {
        row = new Map();
        byFrom.set(pair.from, row);
      }
      row.set(pair.to, seconds);
    }
    return byFrom;
  }, [pairs]);
}

/**
 * Who this screen can address.
 *
 * `commandCentre.roster` alone, and that is the whole answer rather than half
 * of it: the roster is the union of the ground stations and the crewed control
 * vessels (`Kind: "CrewedVessel"`, ids `"vessel:<guid>"`), so joining it with
 * `trackingStation.catalog` would add only craft with nobody aboard, which have nobody
 * to message. It is also the same vantage vocabulary `SetVantage` selects and
 * the separation ledger is keyed on, so an address needs no translation to
 * become a delay.
 *
 * This screen's own vantage is excluded. Talking to yourself is a real zero
 * rather than a broken model, but it is not a thing to offer in a picker.
 */
export function useRecipients(me: Vantage): readonly CommsRecipient[] {
  const reading = useTelemetry("commandCentre.roster");
  const entries: readonly CommandCentreEntry[] =
    reading.state === "observed"
      ? reading.value
      : reading.state === "held"
        ? reading.value
        : [];
  return useMemo(
    () =>
      entries
        .filter((e) => e.id !== undefined && e.id !== me.vantageId)
        .map((e) => ({
          id: e.id as string,
          name: e.displayName ?? (e.id as string),
          // A centre that is not a valid command source right now has nobody
          // sitting at it. Still addressable: a message to an empty room goes
          // unacknowledged, which is an honest outcome and not a reason to
          // hide the address.
          staffed: e.active === true,
        })),
    [entries, me.vantageId],
  );
}

/**
 * The contact plan's pairs. A held plan still counts:
 * it is a prediction from the orbits it was made from, and stays one until a
 * newer plan replaces it. `undefined` until the first plan lands.
 */
export function useContactPlan(): readonly PlannedContact[] | undefined {
  const reading = useTelemetry("comms.contacts");
  const pairs =
    reading.state === "observed" || reading.state === "held"
      ? reading.value.pairs
      : undefined;
  return pairs;
}

/**
 * The last value a reading held while it was defined, so a reading that blinks
 * to `undefined` between frames does not read as the value having gone.
 */
export function useRetained<T>(value: T | undefined): T | undefined {
  const held = useRef(value);
  if (value !== undefined) held.current = value;
  return held.current;
}

/**
 * The local reader's vantage, the shape every reveal decision is made against.
 * Once the stream has stamped a frame the vantage stays known, so the thread
 * bar's names do not change as the stamp blinks out and back.
 */
export function useMyVantage(): Vantage {
  const seat = useSeat();
  const vantageId = useRetained(useObservedVantage());
  return useMemo(
    () => ({ seat, ...(vantageId === undefined ? {} : { vantageId }) }),
    [seat, vantageId],
  );
}

/** An addressee that has left the roster. */
export interface Unreachable {
  /** When the mod last saw it on the roster; undefined when it never has, which is unknown rather than zero. */
  lastReachable: Value<"ut"> | undefined;
  /** Why it left, when the mod's word says; undefined when it does not, which is unknown rather than any one reason. */
  reason: UnreachableReason | undefined;
  /** What sort of centre it was, as the roster reported it; undefined when the mod never listed it. */
  kind: string | undefined;
}

const NO_REMEMBERED: readonly UnreachableCentreEntry[] = [];

/**
 * What an address nobody has named reads as. The first time each one is met it
 * is logged with the roster's own state, so a screen that names a member
 * "Unknown station" can be told apart from a roster that has not arrived.
 */
function unnamedAs(id: string, rosterState: string, seen: Set<string>): string {
  if (!seen.has(id) && seen.size < 50) {
    seen.add(id);
    logger.warn("[commcast] no roster entry names an address", {
      id,
      rosterState,
    });
  }
  return id.startsWith("vessel:") ? "Unknown vessel" : "Unknown station";
}

/** Who a thread's members are, by name, and which of them can no longer be reached. */
export interface AddressBook {
  /** A name for any address; an address nobody has named reads as a kind of correspondent, never as the address. */
  nameFor: (id: RecipientId) => string;
  /** Set for an address the roster no longer lists. Unset while the roster is still unknown, so a fresh page load greys nobody. */
  unreachableOf: (id: RecipientId) => Unreachable | undefined;
  /** The address of the craft being flown; undefined while no vessel is known. */
  activeId: RecipientId | undefined;
}

/**
 * Names every address a thread can hold, from the roster first and then from the
 * mod's memory of centres that left it. `commandCentre.unreachable` carries the
 * last-reachable time, so nothing here keeps its own record of who was seen.
 */
export function useAddressBook(): AddressBook {
  const roster = useTelemetry("commandCentre.roster");
  const gone = useTelemetry("commandCentre.unreachable");
  const identity = useTelemetry("vessel.identity");
  const activeVessel =
    identity.state === "observed" || identity.state === "held"
      ? { id: `vessel:${identity.value.vesselId}`, name: identity.value.name }
      : undefined;
  /*
   * Held across a reading that blinks to pending or absent, so a name this
   * screen already knew does not turn into "Unknown station" for the frames in
   * between.
   */
  const entries = useRetained<readonly CommandCentreEntry[]>(
    roster.state === "observed" || roster.state === "held"
      ? roster.value
      : undefined,
  );
  const rememberedNow: readonly UnreachableCentreEntry[] | undefined =
    gone.state === "observed" || gone.state === "held" ? gone.value : undefined;
  const remembered = useRetained(rememberedNow) ?? NO_REMEMBERED;
  const unnamed = useRef(new Set<string>());
  return useMemo(
    () => ({
      activeId: activeVessel?.id,
      nameFor: (id) =>
        entries?.find((e) => e.id === id)?.displayName ??
        remembered.find((e) => e.id === id)?.displayName ??
        // A craft the roster has not heard of yet is still the active vessel, which the screen can name.
        (activeVessel?.id === id ? activeVessel.name : undefined) ??
        unnamedAs(id, roster.state, unnamed.current),
      unreachableOf: (id) => {
        // The roster lists a craft only once its own word has arrived, so the screen's active vessel is not absent for having left.
        if (
          entries === undefined ||
          entries.some((e) => e.id === id) ||
          activeVessel?.id === id
        ) {
          return undefined;
        }
        const seen = remembered.find((e) => e.id === id);
        return {
          lastReachable: seen?.lastReachableUt,
          reason: seen?.reason ?? undefined,
          kind: seen?.kind,
        };
      },
    }),
    [entries, remembered, activeVessel?.id, activeVessel?.name, roster.state],
  );
}
