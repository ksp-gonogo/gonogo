import type { CommsDelay } from "../__generated__/contract";
import type { ServerMessage } from "../envelope";
import { isValue } from "../unit-system/value";
import { ROUTE_TOPIC, readRouteDelays } from "./comms-route";

/**
 * The `comms.delay` channel topic: the one-way signal delay between the vessel
 * and the command centre, published by the core `SignalDelay` capability. Useful
 * for timing everything the operator sees by how long the signal takes to
 * arrive. Read by `DelayAuthority`.
 *
 * It is a `Delayed` channel, so it travels home at the same delay as every
 * other channel. A reading describes the delay when the signal left the vessel
 * and not the delay now.
 */
export const COMMS_DELAY_TOPIC = "comms.delay";

/**
 * The `commandCentre.activeVesselDelay` channel topic: each command centre's
 * own delay to the active vessel, the rows the mod times that centre's traffic
 * by. Useful for showing the operator the delay at a forward command centre.
 * Read by `DelayAuthority`.
 *
 * The rows are sparse: home and any centre without a route are absent, and
 * both use `comms.delay`.
 */
export const CENTRE_DELAY_TOPIC = "commandCentre.activeVesselDelay";

export const ROSTER_TOPIC = "commandCentre.roster";

/**
 * The `vessel.identity` channel topic: which craft is active. Read by
 * `DelayAuthority` to see a change of craft that `comms.delay` has not shown,
 * because the new craft's delay is still on its way or the craft is out of
 * contact.
 */
export const IDENTITY_TOPIC = "vessel.identity";

/** Names the active craft with no signal delay, so ahead of everything the craft itself sends. */
const ACTIVE_CRAFT_TOPIC = "ksp.activeVessel";

/**
 * What `DelayAuthority` needs of a client: Topic subscription, and the vantage
 * the session stands at, which picks which command centre's delay applies.
 * Taken by the `DelayAuthority` constructor, and met by the telemetry client.
 */
export interface DelaySubscribable {
  subscribe(topic: string, cb: (payload: unknown) => void): () => void;
  /** The centre this session asked to observe from, if it has asked. */
  readonly selectedVantage?: string;
  /** The centre the latest ordinary frame was delayed from. */
  readonly observedVantage?: string;
  /** Whether this session stays at the active craft, whichever that is. */
  readonly followsActiveCraft?: boolean;
  /** Taps every raw frame, which is where the timeline epoch of each is read. */
  onRawMessage?(listener: (message: ServerMessage) => void): () => void;
}

/**
 * A wire seconds field, bare or wrapped by the decode, as a finite
 * non-negative number, or `null` for anything else. The one unwrap in this
 * file: the view clock takes a plain number.
 */
function readSeconds(field: unknown): number | null {
  const seconds =
    typeof field === "number"
      ? field
      : isValue(field)
        ? field.magnitude
        : undefined;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  return seconds;
}

/**
 * Each listed command centre's own delay to the active vessel, keyed by centre
 * id, or `null` for a payload that is not a `commandCentre.activeVesselDelay`
 * payload. Useful for showing the operator the delay at each command centre.
 * Used by the signal delay readout, the chip that shows the one-way delay
 * between a command centre and a vessel.
 *
 * An entry with no usable number is left out and never read as zero, so that
 * centre uses `comms.delay`, as it does when its row is missing.
 */
export function readCentreDelays(
  payload: unknown,
): ReadonlyMap<string, number> | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("centres" in payload) || !Array.isArray(payload.centres)) return null;
  const delays = new Map<string, number>();
  for (const entry of payload.centres) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = "id" in entry ? entry.id : undefined;
    const seconds = readSeconds(
      "oneWaySeconds" in entry ? entry.oneWaySeconds : undefined,
    );
    if (typeof id === "string" && id !== "" && seconds !== null) {
      delays.set(id, seconds);
    }
  }
  return delays;
}

/**
 * The id of the command centre marked home in a roster payload, or `null` for a
 * payload that names none. Useful for telling which command centre the operator
 * is at by default.
 */
export function readHomeCentre(payload: unknown): string | null {
  if (!Array.isArray(payload)) return null;
  for (const entry of payload) {
    if (typeof entry !== "object" || entry === null) continue;
    if ("isHome" in entry && entry.isHome === true && "id" in entry) {
      return typeof entry.id === "string" ? entry.id : null;
    }
  }
  return null;
}

/**
 * The one-way delay in seconds that a `comms.delay` payload reports, or
 * `null` when it reports no measurable delay. Useful for anything timed by
 * the signal delay. Used by the delay clock and by the signal delay readout.
 * A caller keeps its previous delay through a `null` and never reads it as
 * zero.
 *
 * The answer comes from the value and never from `source`, because
 * `CommsDelaySource.None` covers two opposite states: a 0 is "the delay
 * feature is off and the vessel is connected", and a null is "there is no
 * path home to measure".
 *
 * Only a finite, non-negative delay is returned, as a bare number or as the
 * magnitude of a `Value`. An absent or malformed payload, NaN and a negative
 * all return `null`, because a zero reported wrongly would release every
 * delayed channel at once.
 */
export function readOneWaySeconds(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const delay = payload as Partial<CommsDelay>;
  return readSeconds(delay.oneWaySeconds);
}

/** The `vesselId` a `vessel.identity` payload names, or `null` for one that names none, such as a withdrawn reading. */
function readIdentityCraft(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const id = "vesselId" in payload ? payload.vesselId : undefined;
  return typeof id === "string" && id !== "" ? id : null;
}

/** The craft a payload describes, from its `meta.source`, or `null` where it names none (the session, or no stamp). */
function readPayloadCraft(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const source = (payload as { meta?: { source?: unknown } }).meta?.source;
  return typeof source === "string" && source.startsWith("vessel:")
    ? source
    : null;
}

/**
 * What {@link DelayAuthority.delaySeconds} reads while the delay to the active
 * craft is not known: after a change of craft and before the new craft's delay
 * arrives, and while a craft is active and no delay has been heard at all, as
 * on a page just opened or after the game restarts. The view clock puts its
 * confirmed edge at negative infinity for it, so telemetry and video stay where
 * they were instead of running live or on the previous craft's figure.
 */
const UNKNOWN_DELAY = Number.POSITIVE_INFINITY;

/**
 * Whether a `comms.delay` payload names a craft and reports, as a null, that
 * there is no path home to it. The mod delivers such a craft's readings at the
 * instant they are made, with no signal in flight, so there is nothing for the
 * view to wait for; a malformed payload or one naming no craft is not this.
 */
function reportsNoPathHome(payload: unknown): boolean {
  return (
    readPayloadCraft(payload) !== null &&
    typeof payload === "object" &&
    payload !== null &&
    "oneWaySeconds" in payload &&
    payload.oneWaySeconds === null
  );
}

/**
 * Holds the one-way delay between this session's command centre and the vessel,
 * which times the frames the operator sees, and exposes it as `delaySeconds()`
 * for the view clock to read (`ViewClockOptions.delaySeconds`). Useful for
 * keeping telemetry and video aligned to how long the signal takes to arrive.
 * Used by `TelemetryProvider`, which builds one for the shared view clock.
 *
 * The delay is the session's own command centre's row on
 * `commandCentre.activeVesselDelay` where it has one, and otherwise
 * `comms.delay`, the delay used by every centre without a row. So a session at
 * a forward centre runs its clock on that centre's delay, and one at home on
 * home's.
 *
 * It enforces nothing: the mod has already withheld each channel's samples
 * until `UT <= now - delay`. The value only sizes how far `utNowEstimate()`
 * leads `confirmedEdgeUt()`. Media reads the same clock.
 */
export class DelayAuthority {
  /*
   * **This is legibility, not enforcement.** The mod's reveal gate
   * (`ChannelEngine`) has already withheld each channel's samples
   * until `UT <= now - delay`, so the raw timeline the client receives is
   * already delayed: for the SDK, a curl script, or a station relay alike.
   * This value does not re-gate anything; it only sizes the SDK's
   * predict-forward horizon: how far `utNowEstimate()` leads `confirmedEdgeUt()`
   * so a delayed vessel can be dead-reckoned to the predicted present and the
   * certainty-horizon snap is drawn in the right place. Because
   * media (kerbcast `DelayedPlayoutBuffer`) reads the same clock, aligning this
   * one value aligns telemetry and video for free.
   *
   * There is no loop here, though it takes a moment to see why. `comms.delay` is
   * itself `Delayed`, so the reading arrives one signal delay after the delay it
   * reports took that value. What decides when it arrives is the server's ledger,
   * not this clock, and `attach` below subscribes to the raw stream rather than
   * to a view-time-gated reading, so nothing the view clock computes feeds back
   * into what the view clock is computed from. The consequence is only that the
   * horizon is sized from the last delay the operator could have known, which is
   * the same standard every other readout on this wire is held to.
   */
  private oneWaySeconds = 0;
  /** Whether {@link oneWaySeconds} is a stand-in for a delay nobody has measured yet, rather than a measurement. */
  private standIn = true;
  private figureGeneration = 0;
  /** Whether the craft has changed and no delay of the new one has been read since. */
  private newCraftAwaited = false;
  /**
   * The figure the latest `comms.delay` reported for the active craft, with no
   * hold: `null` before any figure, after a report with none, and after a
   * change of craft until the new craft's figure arrives.
   */
  private reportedSeconds: number | null = null;
  /** The instant the held one-way figure was measured at, so an older figure replayed after a newer one cannot replace it. */
  private heldFigureValidAt = Number.NEGATIVE_INFINITY;
  /** The craft the held delays were measured for, once a payload has named one. */
  private measuredCraft: string | undefined;
  /** The craft `vessel.identity` last named. */
  private identityCraft: string | undefined;
  /** Whether `vessel.identity` has been withdrawn since it last named a craft. */
  private identityWithdrawn = false;
  /** Whether `comms.delay` has already moved to another craft since `vessel.identity` last changed. */
  private delayMovedCraft = false;
  /** Whether the craft `vessel.identity` last named was named on a timeline since left, with no craft named on this one yet. */
  private identityOfTimelineBefore = false;
  private ownCraftVantage = false;
  /** Whether `ksp.activeVessel` last named a craft. */
  private craftActive = false;
  /** Whether the delay is unknown because a craft is active and none has been heard since this authority, or its timeline, started. */
  private firstDelayAwaited = false;
  /** The newest timeline epoch a frame has carried. */
  private seenEpoch: number | undefined;
  /** Whether the timeline has started over since a craft was last named. */
  private epochAwaitsCraft = false;
  private centreDelays: ReadonlyMap<string, number> = new Map();
  /** Each centre's own delay as last listed, kept after its row goes. */
  private readonly lastCentreDelays = new Map<string, number>();
  /** Each centre's predicted downlink delay, waits included, from the latest routes. */
  private routeDelays: ReadonlyMap<string, number> = new Map();
  /** Each centre's last predicted live downlink delay, kept after the route stops being live. */
  private readonly lastLiveRouteDelays = new Map<string, number>();
  /** The centre the roster names home, once a roster has said. */
  private homeCentre: string | undefined;
  private vantageSource: DelaySubscribable | undefined;

  /**
   * Feed one `comms.delay` payload. A frame that reports a measurable one-way
   * time sets it; one that reports none (no path home, or a malformed frame)
   * holds the last known delay.
   *
   * Holding is what makes a blackout behave like a blackout. Losing the path
   * does not move the craft closer, and `comms.delay` stops arriving while the
   * link is down (an ordinary Delayed channel freezes at last-known), so
   * holding is the only behaviour that leaves the horizon where the last real
   * measurement put it. `comms.link` is freeze-exempt and keeps arriving, as do
   * the TrueNow channels, so `ViewClock.maxSampleUt` still advances through the
   * outage: the sample clamp does not hold the horizon back, only the delay
   * term does. Reset it to 0
   * and `confirmedEdgeUt()` snaps a whole signal delay forward at the moment the
   * craft becomes unreachable, dumping the media playout buffer and reporting
   * the disconnect at T+0 instead of the T+delay `CommsLink` promises.
   *
   * The three alternatives all lose something this keeps. Freezing the clock
   * (a non-finite delay) drives `confirmedEdgeUt()` to `-Infinity`, which is
   * the post-rewind "resynchronizing" state: every widget drops its last-known
   * reading, where the blackout design wants exactly those held and labelled
   * `LastBeforeBlackout`. Refusing to advance view time stalls the release of
   * samples already in flight, which are real and still arriving. A large
   * constant is a fabricated measurement, and would misplace the certainty
   * horizon by however much it missed by.
   *
   * A LAN session is unaffected once its first reading is in: the reading is 0,
   * and `confirmedEdgeUt()` sits on `utNowEstimate()` byte-for-byte. A real zero
   * (delay switched off, vessel connected) sets 0 like any other reading.
   */
  observe(payload: unknown): void {
    this.forgetOtherCraft(payload);
    const reported = readOneWaySeconds(payload);
    this.reportedSeconds = reported;
    if (reported === null) {
      if (this.oneWaySeconds === UNKNOWN_DELAY && reportsNoPathHome(payload)) {
        this.oneWaySeconds = 0;
        this.standIn = true;
        this.firstDelayAwaited = false;
      }
      return;
    }
    this.takeFigure(reported);
  }

  /*
   * A real zero is a measurement. Any other figure only counts once it
   * reaches the delay the view is held back by, which {@link delayEpoch}
   * watches.
   */
  private takeFigure(seconds: number): void {
    if (seconds === 0) this.standIn = false;
    this.oneWaySeconds = seconds;
    this.firstDelayAwaited = false;
  }

  /**
   * Feed one `comms.delay` frame of the active craft's history, in whatever
   * order it arrives, so the last measured one-way delay is held even when the
   * newest frame reports none. Useful for a screen that joins during a
   * blackout and is handed the delay's recent frames after the fact, where the
   * newest only says there is no path home. Used by `TelemetryProvider`, for
   * every `comms.delay` frame its client receives.
   *
   * A frame measured earlier than the figure already held is ignored, and a
   * frame that reports no delay changes nothing.
   */
  observeFigure(payload: unknown, validAt: number): void {
    const reported = readOneWaySeconds(payload);
    if (reported === null || !(validAt >= this.heldFigureValidAt)) return;
    const craft = readPayloadCraft(payload);
    if (
      craft !== null &&
      this.measuredCraft !== undefined &&
      craft !== this.measuredCraft
    ) {
      return;
    }
    this.heldFigureValidAt = validAt;
    this.takeFigure(reported);
  }

  /*
   * A delay held through a blackout belongs to the craft that was measured. A
   * payload about a different craft starts from nothing, so a craft with no
   * path is not timed by the delay of the one before it.
   */
  private forgetOtherCraft(payload: unknown): void {
    const craft = readPayloadCraft(payload);
    if (craft === null) return;
    const previous = this.measuredCraft;
    this.measuredCraft = craft;
    if (previous === craft) return;
    if (previous === undefined) {
      /*
       * Nothing is held to forget. Where `vessel.identity` still names the
       * craft of the timeline before, the delay has moved to the next craft
       * ahead of the identity, and the figure this payload carries is that
       * craft's own.
       */
      if (
        this.identityOfTimelineBefore &&
        craft !== this.identityCraft &&
        craft !== `vessel:${this.identityCraft}`
      ) {
        this.delayMovedCraft = true;
      }
      return;
    }
    this.delayMovedCraft = true;
    this.forgetCraft();
  }

  private forgetCraft(): void {
    this.oneWaySeconds = UNKNOWN_DELAY;
    this.standIn = false;
    this.newCraftAwaited = true;
    this.heldFigureValidAt = Number.NEGATIVE_INFINITY;
    this.reportedSeconds = null;
    this.centreDelays = new Map();
    this.lastCentreDelays.clear();
    this.routeDelays = new Map();
    this.lastLiveRouteDelays.clear();
  }

  /**
   * Feed the timeline epoch a frame carries. When the timeline starts over (a
   * revert, a quickload) and no craft is active in the new one, the delay held
   * for the craft of the old timeline is forgotten: it times nothing, and a
   * stopped game clock would otherwise stand that far in the past for good.
   * Useful for a revert to the vehicle assembly building from a flight with a
   * real signal delay. Called by `attach` for every frame its client receives.
   *
   * Where a craft is still named, its own delay is re-measured as it arrives
   * and the held figure stands until then.
   */
  observeEpoch(epoch: number): void {
    if (this.seenEpoch === undefined || epoch <= this.seenEpoch) {
      this.seenEpoch ??= epoch;
      return;
    }
    this.seenEpoch = epoch;
    if (this.identityWithdrawn) this.forgetEpoch();
    else this.epochAwaitsCraft = true;
  }

  private forgetEpoch(): void {
    this.epochAwaitsCraft = false;
    this.forgetCraft();
    this.newCraftAwaited = false;
    this.oneWaySeconds = 0;
    this.standIn = true;
    this.measuredCraft = undefined;
    this.identityOfTimelineBefore = this.identityCraft !== undefined;
    this.firstDelayAwaited = false;
    this.awaitFirstDelay();
  }

  /**
   * Feed one `ksp.activeVessel` payload, which arrives with no signal delay. A
   * craft named here before any delay has been heard is some unknown distance
   * away, so the delay reads as unknown until its own arrives and nothing of it
   * is shown early. With no craft active there is nothing to wait for.
   */
  observeActiveCraft(payload: unknown): void {
    this.craftActive = readIdentityCraft(payload) !== null;
    if (this.craftActive) {
      this.awaitFirstDelay();
      return;
    }
    if (!this.firstDelayAwaited) return;
    this.firstDelayAwaited = false;
    this.newCraftAwaited = false;
    this.oneWaySeconds = 0;
    this.standIn = true;
  }

  private awaitFirstDelay(): void {
    const unheard =
      this.standIn &&
      this.oneWaySeconds === 0 &&
      this.measuredCraft === undefined;
    if (!this.craftActive || !unheard) return;
    this.firstDelayAwaited = true;
    this.newCraftAwaited = true;
    this.standIn = false;
    this.oneWaySeconds = UNKNOWN_DELAY;
  }

  /**
   * Feed one `vessel.identity` payload. A change to another craft forgets every
   * delay held for the craft before it, as a `comms.delay` naming another craft
   * does, unless `comms.delay` has already moved on: the two can arrive in
   * either order, and the new craft's own figure is not forgotten.
   *
   * A withdrawn identity, which the mod sends on a change of craft before the
   * new craft has been heard and also when no craft is active, makes the
   * command delay unknown until a craft is named again. It leaves the view
   * clock's delay alone, since it does not say which craft, if any, is active.
   */
  observeIdentity(payload: unknown): void {
    const craft = readIdentityCraft(payload);
    if (craft === null) {
      if (this.identityCraft !== undefined) this.identityWithdrawn = true;
      if (this.epochAwaitsCraft) this.forgetEpoch();
      return;
    }
    this.identityWithdrawn = false;
    this.epochAwaitsCraft = false;
    this.identityOfTimelineBefore = false;
    const previous = this.identityCraft;
    this.identityCraft = craft;
    if (previous === undefined || previous === craft) return;
    if (!this.delayMovedCraft) {
      this.forgetCraft();
      this.measuredCraft = undefined;
    }
    this.delayMovedCraft = false;
  }

  /**
   * Feed one `commandCentre.activeVesselDelay` payload: each listed centre's
   * own delay to the active craft replaces the last set whole, since a centre
   * dropped from the list has lost its row. A payload that is not one leaves
   * the last set standing.
   *
   * Nothing here is held per centre through a blackout because nothing needs
   * to be: the channel is Delayed, so it stops arriving while the craft is out
   * of contact, and the last set stands until it resumes.
   */
  observeCentreDelays(payload: unknown): void {
    const delays = readCentreDelays(payload);
    if (delays === null) return;
    this.centreDelays = delays;
    for (const [centre, seconds] of delays) {
      this.lastCentreDelays.set(centre, seconds);
    }
  }

  /**
   * Feed one `comms.route` payload: each centre's predicted downlink delay
   * replaces the last set whole, and a live one is also kept as that centre's
   * last live delay.
   */
  observeRoutes(payload: unknown): void {
    const routes = readRouteDelays(payload);
    if (routes === null) return;
    const delays = new Map<string, number>();
    for (const [centre, route] of routes) {
      const seconds = readSeconds(route.seconds);
      if (seconds === null) continue;
      delays.set(centre, seconds);
      if (route.live) this.lastLiveRouteDelays.set(centre, seconds);
    }
    this.routeDelays = delays;
  }

  /** Feed one `commandCentre.roster` payload, to learn which centre is home. */
  observeRoster(payload: unknown): void {
    const home = readHomeCentre(payload);
    if (home !== null) this.homeCentre = home;
  }

  /**
   * Tell the authority whether this session's selected vantage is the craft
   * its own telemetry is about (`isOwnCraftVantage`). While it is, the delay
   * is 0 whatever `comms.delay` reports.
   *
   * The craft's own centre is also listed at zero on
   * `commandCentre.activeVesselDelay`, and this flag covers the moment before
   * that list reaches the new session: a pilot's vantage changes on the frame
   * the craft names itself, and until then the clock would read home's
   * `comms.delay` over frames the mod is already delivering live. At a
   * signal delay over the timeline's retention that is not merely late:
   * `ClientTimeline.at(viewUt)` falls below the oldest retained point and
   * every widget goes absent on a live feed.
   */
  setOwnCraftVantage(ownCraft: boolean): void {
    this.ownCraftVantage = ownCraft;
  }

  /**
   * The current one-way delay in seconds. Pass `authority.delaySeconds` (bound
   * below) straight into `ViewClockOptions.delaySeconds`. Bound as an arrow
   * field so the identity is stable across renders and `this` is preserved
   * when handed off as a bare function reference.
   *
   * Zero while the session is at its own craft's vantage, per
   * `setOwnCraftVantage`, and for as long as it follows the active craft, with
   * or without one. Otherwise the selected centre's own row, or the
   * observed one's before this session has chosen. A centre whose row has gone
   * has lost its own route, which is not home's, so it holds the delay it was
   * last listed at, as `comms.delay` holds home's through a blackout; playing
   * it at home's delay would show it pictures and readings on a path it does
   * not have. A centre never listed takes its own routed delay from
   * `comms.route` once the roster has said it is not home: its last live route
   * if it has had one, held through a gap as the listed delay is, and otherwise
   * the route that would reach it, waits included. `comms.delay` is home's, and
   * every centre's until the roster and a route say otherwise. All of it is
   * kept across a vantage change, so a move to another centre reports that
   * centre's last measured signal delay immediately instead of waiting a whole
   * one to re-learn it.
   */
  delaySeconds = (): number => {
    if (this.ownCraftVantage) return 0;
    /*
     * With no active craft the mod reads a following session from home. Taking
     * home's delay then would stop the view just before the word that the craft
     * is gone, and leave the craft flying on screen for that whole delay.
     */
    if (this.vantageSource?.followsActiveCraft) return 0;
    const vantage =
      this.vantageSource?.selectedVantage ??
      this.vantageSource?.observedVantage;
    if (vantage === undefined) return this.oneWaySeconds;
    return (
      this.centreDelays.get(vantage) ??
      this.lastCentreDelays.get(vantage) ??
      this.routedDelay(vantage) ??
      this.oneWaySeconds
    );
  };

  /**
   * A count that rises each time the view has to start afresh at a new delay.
   * That is when the first measured delay replaces a stand-in zero, as when a
   * page opens while the craft is out of contact, and when the first delay of
   * another craft arrives after a switch, whichever Topic carries the delay.
   * Pass `authority.delayEpoch` as `ViewClockOptions.delayEpoch` so the view
   * clock starts at that figure and does not hold for the difference.
   */
  delayEpoch = (): number => {
    /*
     * A stand-in zero is a placeholder and not a delay the view was ever behind
     * by, so the first measured delay that reaches it starts the view afresh,
     * whichever Topic carried that delay. Held to the monotonic cursor, the
     * view would stand still for one whole delay while the game caught up.
     */
    if (this.standIn) {
      const seconds = this.delaySeconds();
      if (Number.isFinite(seconds) && seconds > 0) {
        this.standIn = false;
        this.figureGeneration++;
      }
    }
    /*
     * A craft further away than the one before it is seen at an earlier instant.
     * That is the new craft's own time and not a step back in the old one's.
     */
    if (this.newCraftAwaited && Number.isFinite(this.delaySeconds())) {
      this.newCraftAwaited = false;
      this.figureGeneration++;
    }
    return this.figureGeneration;
  };

  /**
   * The one-way delay a command to the active craft takes from `vantage`, or
   * from the session's own centre when `vantage` is not given, in seconds.
   * Useful for showing the operator how long a command to the craft being
   * flown takes to arrive. Used by `useCommand` for every command whose target
   * is the active craft.
   *
   * The same figure {@link delaySeconds} reads, without its holds: `null`
   * where the client knows no delay. That is before any `comms.delay` figure,
   * when the latest one reports no path, after a change of craft until the new
   * craft's own figure arrives, and while `vessel.identity` is withdrawn. It is
   * never the figure of a craft before the current one.
   */
  commandDelaySeconds(vantage?: string): number | null {
    if (this.identityWithdrawn) return null;
    if (vantage === undefined && this.ownCraftVantage) return 0;
    const centre =
      vantage ??
      this.vantageSource?.selectedVantage ??
      this.vantageSource?.observedVantage;
    if (centre !== undefined) {
      const own =
        this.centreDelays.get(centre) ??
        this.lastCentreDelays.get(centre) ??
        this.routedDelay(centre);
      if (own !== undefined) return own;
    }
    return this.reportedSeconds;
  }

  private routedDelay(vantage: string): number | undefined {
    if (this.homeCentre === undefined || vantage === this.homeCentre) {
      return undefined;
    }
    return (
      this.lastLiveRouteDelays.get(vantage) ?? this.routeDelays.get(vantage)
    );
  }

  /**
   * Subscribe to `comms.delay`, `commandCentre.activeVesselDelay`,
   * `comms.route`, `commandCentre.roster`, `vessel.identity` and
   * `ksp.activeVessel` on `client`, keeping `delaySeconds()` current, and read
   * the session's vantage off it from then on. `TelemetryClient.subscribe` replays its sticky last
   * value immediately, so a late-attaching authority still learns the current
   * delay on the next delivery: no full-cycle wait. Returns the unsubscribe
   * function.
   */
  attach(client: DelaySubscribable): () => void {
    this.vantageSource = client;
    const detachHome = client.subscribe(COMMS_DELAY_TOPIC, (payload) =>
      this.observe(payload),
    );
    const detachCentres = client.subscribe(CENTRE_DELAY_TOPIC, (payload) =>
      this.observeCentreDelays(payload),
    );
    const detachRoutes = client.subscribe(ROUTE_TOPIC, (payload) =>
      this.observeRoutes(payload),
    );
    const detachRoster = client.subscribe(ROSTER_TOPIC, (payload) =>
      this.observeRoster(payload),
    );
    const detachIdentity = client.subscribe(IDENTITY_TOPIC, (payload) =>
      this.observeIdentity(payload),
    );
    const detachActiveCraft = client.subscribe(ACTIVE_CRAFT_TOPIC, (payload) =>
      this.observeActiveCraft(payload),
    );
    const detachEpochs = client.onRawMessage?.((message) => {
      if (message.type === "stream-data") {
        this.observeEpoch(message.meta.timelineEpoch);
      }
    });
    return () => {
      detachEpochs?.();
      detachActiveCraft();
      detachIdentity();
      detachRoster();
      detachRoutes();
      detachCentres();
      detachHome();
      if (this.vantageSource === client) this.vantageSource = undefined;
    };
  }
}
