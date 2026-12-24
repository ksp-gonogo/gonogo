import {
  useAwaitingFirstSignal,
  useNoRouteToCraft,
  useScreen,
  useTelemetry,
  useTimeContexts,
} from "@ksp-gonogo/core";
import {
  readCentreDelays,
  readOneWaySeconds,
  useObservedVantage,
  useSelectedVantage,
} from "@ksp-gonogo/sitrep-client";
import {
  delayVisibility,
  hasAnswered,
  heldBySilence,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  overlayCovers,
  TelemetryOverlayProvider,
  useLatestValue,
  useOwnCraftVantage,
  useTelemetryOverlay,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  AwaitingSignal,
  Countdown,
  NULL_DISPLAY,
  Text,
  Unit,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { usePeerClient } from "../peer/PeerClientContext";
import { peerHostService } from "../peer/PeerHostService";
import { useActiveCentres } from "./VantageControl";

/** What the header can truthfully say about the delay in force. */
type SignalDelayState =
  | { kind: "delay"; seconds: number }
  | { kind: "disconnected" }
  | { kind: "awaiting"; seconds: number | undefined }
  | { kind: "unknown"; spoken: string };

const LINK_UNKNOWN = "Signal delay unknown, no link report yet";
const NOT_REPORTED = "Signal delay from this command centre is not reported";

/** `"awaiting"` while the link's first report is still on its way, and `undefined` when it has none to give. */
type LinkConnected = boolean | "awaiting" | undefined;

/**
 * The header's delay decision, as arithmetic over what the screen knows about
 * one centre's path to the active craft.
 *
 * `centreDelays` is `commandCentre.activeVesselDelay`: each centre with a delay
 * of its own, or `undefined` before that list has arrived. Home is never on it,
 * because home's delay is `comms.delay`, so `homeSeconds` answers for home. Any
 * other centre the list leaves out has no delay of its own to quote, and no
 * other centre's figure is borrowed for it: it reads as unknown.
 *
 * A link reported down wins over every number, because the number held through
 * a blackout is right for the clock and would be a falsehood in a readout. A
 * link not yet reported is awaited, which is neither up nor down and gets no
 * number, only the time its first report is expected in when that is known. A
 * delay already sent for the craft is the exception: `delayReported` says one
 * has been, and it needs no word from the craft, so the figure is shown while the
 * link's own report is still on its way.
 *
 * A craft is no distance from itself, so a centre that is the craft reads zero
 * whatever the link home says.
 */
function deriveSignalDelay({
  centreId,
  isOwnCraft,
  isHome,
  homeSeconds,
  centreDelays,
  linkConnected,
  delayReported,
}: {
  centreId: string | undefined;
  isOwnCraft: boolean;
  isHome: boolean;
  homeSeconds: number | undefined;
  centreDelays: ReadonlyMap<string, number> | undefined;
  linkConnected: LinkConnected;
  delayReported: boolean;
}): SignalDelayState {
  if (isOwnCraft) return { kind: "delay", seconds: 0 };
  if (linkConnected === false) return { kind: "disconnected" };
  if (linkConnected === "awaiting") {
    const seconds = isHome ? homeSeconds : centreDelays?.get(centreId ?? "");
    return delayReported && seconds !== undefined
      ? { kind: "delay", seconds }
      : { kind: "awaiting", seconds };
  }
  if (linkConnected === undefined) {
    return { kind: "unknown", spoken: LINK_UNKNOWN };
  }
  if (centreId === undefined) return { kind: "unknown", spoken: NOT_REPORTED };
  if (isHome) {
    return homeSeconds === undefined
      ? { kind: "unknown", spoken: NOT_REPORTED }
      : { kind: "delay", seconds: homeSeconds };
  }
  if (centreDelays === undefined) {
    return { kind: "unknown", spoken: NOT_REPORTED };
  }
  const seconds = centreDelays.get(centreId);
  if (seconds !== undefined) return { kind: "delay", seconds };
  return { kind: "unknown", spoken: NOT_REPORTED };
}

/**
 * The one-way signal delay between the active craft and a command centre, for
 * the dashboard header.
 *
 * Which centre depends on the seat. A command-centre screen shows its own, the
 * one named beside it, whose signal delay its view clock runs on. A pilot is
 * aboard the craft, so the distance that matters is to the centre mission
 * control is standing at: how long the pilot's words take to reach the ground,
 * and the ground's to reach them.
 *
 * Not a live region: the strip it sits in deliberately is not one, and a delay
 * that moves with the craft would announce on every change.
 */
export function SignalDelayReadout({ wrap }: { wrap?: Wrap }) {
  const pilot = useScreen() === "pilot";
  const mode = useTelemetryOverlay();
  const link = useTelemetry("comms.link");
  const delay = useTelemetry("comms.delay");
  if (mode && link.state === "pending") return <ModeSignalDelay wrap={wrap} />;
  const ownDelayLiveLink =
    mode !== undefined &&
    overlayCovers(mode, "comms.delay") &&
    !overlayCovers(mode, "comms.link");
  /*
   * A mode's view clock runs on no delay, so a figure taken from it is always
   * zero and a zero is left out. Once the mode has a delay of its own, that
   * figure is the one for the moment on screen, whatever the live link says.
   */
  if (ownDelayLiveLink && hasAnswered(delay)) {
    return <ModeSignalDelay wrap={wrap} />;
  }
  /*
   * Until its first run is worked out the mode has no figure. Read through the
   * mode then, a pending delay beside a link that is up would look like a
   * switch to a craft not heard from yet, so the live game's figure stands
   * until the mode has one.
   */
  const live = ownDelayLiveLink && delay.state === "pending";
  return (
    <TelemetryOverlayProvider overlay={live ? undefined : mode}>
      {pilot ? (
        <PilotSignalDelay wrap={wrap} />
      ) : (
        <CentreSignalDelay wrap={wrap} />
      )}
    </TelemetryOverlayProvider>
  );
}

/**
 * Puts the readout inside whatever labels it, drawn only when the readout
 * itself is, so a delay of zero leaves neither the figure nor its caption.
 */
type Wrap = (readout: ReactNode) => ReactNode;

function CentreSignalDelay({ wrap }: { wrap: Wrap | undefined }) {
  /*
   * Split on the selection the same way `OwnCraftDelayGate` is, so a screen
   * that has chosen no vantage does not subscribe `vessel.orbit` just to learn
   * it is not standing on the craft.
   */
  return useSelectedVantage() === undefined ? (
    <CentreSignalDelayValue ownCraftVantage={false} wrap={wrap} />
  ) : (
    <OwnCraftAwareSignalDelay wrap={wrap} />
  );
}

function OwnCraftAwareSignalDelay({ wrap }: { wrap: Wrap | undefined }) {
  return (
    <CentreSignalDelayValue
      ownCraftVantage={useOwnCraftVantage()}
      wrap={wrap}
    />
  );
}

/**
 * A command-centre screen's own delay, keyed on the centre the picker shows.
 * Outside a mode that states its own delay, whatever number it prints is the
 * view clock's, which reads the same row, so the header can never quote a
 * signal delay the clock is not running on; the list decides only whether that
 * signal delay is this centre's own or home's.
 */
function CentreSignalDelayValue({
  ownCraftVantage,
  wrap,
}: {
  ownCraftVantage: boolean;
  wrap: Wrap | undefined;
}) {
  const { owltSeconds } = useTimeContexts();
  const { homeId } = useActiveCentres();
  const selected = useSelectedVantage();
  const observed = useObservedVantage();
  const centreId = selected ?? observed;
  const linkConnected = useLinkConnected();
  const centreDelays = useCentreDelays();
  /*
   * After a switch the clock runs on the craft left behind's delay until the new
   * craft's own arrives, and the store reads that figure as not the active
   * craft's. The header quotes no figure meanwhile, only that it is awaited.
   */
  const delay = useTelemetry("comms.delay");
  const anotherCraftsDelay = delay.state === "pending";
  /*
   * A mode that answers the delay states its own, and its clock need not run on
   * it: a replay's runs on none, so the figure there is the recording's.
   */
  const mode = useTelemetryOverlay();
  const statedByMode = mode !== undefined && overlayCovers(mode, "comms.delay");
  const modeSeconds =
    statedByMode && (delay.state === "observed" || delay.state === "held")
      ? (readOneWaySeconds(delay.value) ?? undefined)
      : undefined;
  /* A delay that says there is no path has no figure, whatever the clock still runs on. */
  const noPathHome =
    (delay.state === "observed" || delay.state === "held") &&
    delay.value.oneWaySeconds === null;

  const derived = deriveSignalDelay({
    centreId,
    isOwnCraft: ownCraftVantage,
    isHome: centreId !== undefined && centreId === homeId,
    homeSeconds:
      anotherCraftsDelay || noPathHome
        ? undefined
        : statedByMode
          ? modeSeconds
          : owltSeconds,
    centreDelays: anotherCraftsDelay ? undefined : centreDelays,
    linkConnected:
      anotherCraftsDelay && linkConnected === true ? "awaiting" : linkConnected,
    delayReported: delay.state === "observed",
  });
  const state = useHeldUntilCraftNamed(
    derived.kind === "delay" && !statedByMode
      ? { ...derived, seconds: owltSeconds }
      : derived,
    centreId,
  );
  return <SignalDelayValue state={state} wrap={wrap} />;
}

/**
 * `state`, or the last one drawn for the craft the header still names while
 * readings of the next craft are already arriving. After a switch the mod's
 * frames can land in either order, so the new craft's delay or identity may come
 * before the game's word that it is active. The header's name follows that word,
 * and holding the delay until then makes the two change together.
 *
 * A mode answers for its own craft whatever the live game is flying, so nothing
 * is held under one.
 */
function useHeldUntilCraftNamed(
  state: SignalDelayState,
  centreId: string | undefined,
): SignalDelayState {
  const mode = useTelemetryOverlay();
  const active = useTelemetry("ksp.activeVessel");
  const heard = [
    craftIdOf(useLatestValue<unknown>("ksp.activeVessel")),
    craftIdOf(useLatestValue<unknown>("vessel.identity")),
    craftIdOf(useLatestValue<unknown>("comms.delay")),
    craftIdOf(useLatestValue<unknown>("comms.link")),
  ];
  const named =
    active.state === "observed" || active.state === "held"
      ? craftIdOf(active.value)
      : undefined;
  const drawn = useRef<{
    craft: string;
    centreId: string | undefined;
    state: SignalDelayState;
  }>(undefined);
  if (mode !== undefined || named === undefined) return state;
  if (drawn.current?.craft !== named) drawn.current = undefined;
  const nextCraftHeard = heard.some((id) => id !== undefined && id !== named);
  if (!nextCraftHeard) {
    drawn.current = { craft: named, centreId, state };
    return state;
  }
  return drawn.current?.centreId === centreId
    ? (drawn.current?.state ?? state)
    : state;
}

/** The id of the craft a payload is about, lower-cased: its own `vesselId`, else the craft its `meta.source` names. */
function craftIdOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { vesselId, meta } = payload as {
    vesselId?: unknown;
    meta?: { source?: unknown } | null;
  };
  if (typeof vesselId === "string" && vesselId !== "") {
    return vesselId.toLowerCase();
  }
  const source = meta?.source;
  return typeof source === "string" && source.startsWith("vessel:")
    ? source.slice("vessel:".length).toLowerCase()
    : undefined;
}

/**
 * A pilot's delay to the centre mission control stands at. The pilot's own
 * clock runs aboard, at zero, so this reads the latest figures themselves:
 * home's off `comms.delay`, any other centre's off the list.
 */
function PilotSignalDelay({ wrap }: { wrap: Wrap | undefined }) {
  const hostCentre = useHostCommandCentre();
  const aboard = useSelectedVantage();
  const { homeId } = useActiveCentres();
  const linkConnected = useLinkConnected();
  const routeHome = useRouteHome();
  const centreDelays = useCentreDelays();
  const delay = useTelemetry("comms.delay");
  /* After a switch the latest figures are the craft left behind's until the new craft's own arrive. */
  const anotherCraftsDelay = delay.state === "pending";
  const homeSeconds =
    readOneWaySeconds(useLatestValue<unknown>("comms.delay")) ?? undefined;

  const derived: SignalDelayState =
    hostCentre === null
      ? {
          kind: "unknown",
          spoken: "Signal delay to mission control unknown, not heard from yet",
        }
      : deriveSignalDelay({
          centreId: hostCentre,
          isOwnCraft: hostCentre === aboard,
          isHome: hostCentre === homeId,
          homeSeconds: anotherCraftsDelay ? undefined : homeSeconds,
          centreDelays: anotherCraftsDelay ? undefined : centreDelays,
          linkConnected:
            routeHome === false
              ? false
              : anotherCraftsDelay && linkConnected === true
                ? "awaiting"
                : linkConnected,
          delayReported: delay.state === "observed",
        });
  const state = useHeldUntilCraftNamed(derived, hostCentre ?? undefined);
  return <SignalDelayValue state={state} wrap={wrap} />;
}

/**
 * The delay where a mode answers for the craft with a figure of its own: the
 * mode's figure for the way home at the moment on screen. No report is on its
 * way, so nothing is awaited, and the figure for home answers for no other
 * command centre.
 */
function ModeSignalDelay({ wrap }: { wrap: Wrap | undefined }) {
  const pilot = useScreen() === "pilot";
  const hostCentre = useHostCommandCentre();
  const selected = useSelectedVantage();
  const observed = useObservedVantage();
  const isOwnCraft = useOwnCraftVantage() && !pilot;
  const { homeId } = useActiveCentres();
  const delay = useTelemetry("comms.delay");
  const centreId = pilot ? hostCentre : (selected ?? observed);
  const homeSeconds =
    (delay.state === "observed" || delay.state === "held") &&
    centreId !== undefined &&
    centreId === homeId
      ? readOneWaySeconds(delay.value)
      : null;
  const seconds = isOwnCraft ? 0 : homeSeconds;
  return (
    <SignalDelayValue
      state={
        seconds === null
          ? { kind: "unknown", spoken: NOT_REPORTED }
          : { kind: "delay", seconds }
      }
      wrap={wrap}
    />
  );
}

/**
 * Whether the craft has a route to a command centre, as the link report tells
 * a pilot aboard it. That report's own `connected` always reads true at the
 * craft, so this field is the only place an outage reaches the pilot; it is
 * `undefined` whenever the craft is in contact or nothing is reported yet.
 */
function useRouteHome(): boolean | undefined {
  const linkReading = useTelemetry("comms.link");
  return linkReading.state === "observed"
    ? (linkReading.value.routeHome ?? undefined)
    : undefined;
}

/**
 * Observed only: silence is evidence about a link, so a held "connected" is
 * not one. The same read `SignalLossIndicator` and `CommSignal` take. A scene
 * load is no silence of the craft's, so its last report stands through one. So
 * does the last report of a craft gone quiet: the delay is worked out without a
 * word from the craft, so its silence takes no figure away.
 */
function useLinkConnected(): LinkConnected {
  const linkReading = useTelemetry("comms.link");
  const awaiting = useAwaitingFirstSignal();
  if (useNoRouteToCraft()) return false;
  if (awaiting) return "awaiting";
  const stands =
    linkReading.state === "observed" ||
    (linkReading.state === "held" &&
      (linkReading.grade === "loading" || heldBySilence(linkReading)));
  return stands ? (linkReading.value.connected ?? undefined) : undefined;
}

/**
 * Each centre's own delay to the active craft, or `undefined` before the list
 * has arrived. The latest list off the wire, the same one the view clock's
 * delay authority holds, so the header and the clock agree on which centres
 * have a route. It goes quiet exactly while the craft is out of contact, and
 * the link read above is what says so.
 */
function useCentreDelays(): ReadonlyMap<string, number> | undefined {
  const payload = useLatestValue<unknown>("commandCentre.activeVesselDelay");
  if (payload === undefined) return undefined;
  return readCentreDelays(payload) ?? undefined;
}

/**
 * The centre mission control stands at: the host's, told to a joined or remote
 * screen over its peer link, or this screen's own on a screen that hosts.
 */
function useHostCommandCentre(): string | null {
  const peer = usePeerClient();
  const [centreId, setCentreId] = useState<string | null>(
    () => peer?.getHostCommandCentre() ?? peerHostService.getCommandCentre(),
  );
  useEffect(() => {
    if (peer) return peer.onHostCommandCentreChange(setCentreId);
    setCentreId(peerHostService.getCommandCentre());
    return peerHostService.onCentresChanged(() =>
      setCentreId(peerHostService.getCommandCentre()),
    );
  }, [peer]);
  return centreId;
}

function SignalDelayValue({
  state,
  wrap,
}: {
  state: SignalDelayState;
  wrap: Wrap | undefined;
}) {
  if (state.kind === "delay" && delayVisibility(state.seconds) === "hidden") {
    return null;
  }
  const readout = <SignalDelayFigure state={state} />;
  return <>{wrap ? wrap(readout) : readout}</>;
}

/** A delay under a second in milliseconds, as Comm Signal draws it, and a longer one on the ladder of whole units. */
function DelayFigure({ seconds }: { seconds: number }) {
  return seconds < 1 ? (
    <Countdown value={value("s", seconds)} precise />
  ) : (
    // The ladder truncates, which suits a countdown; a delay is a measurement, so 3.9997 s reads as 4s.
    <Unit value={value("s", Math.round(seconds))} />
  );
}

function SignalDelayFigure({ state }: { state: SignalDelayState }) {
  switch (state.kind) {
    case "delay":
      return (
        <>
          <VisuallyHidden>Signal delay </VisuallyHidden>
          <DelayFigure seconds={state.seconds} />
        </>
      );
    case "disconnected":
      return (
        <>
          <VisuallyHidden>Signal delay: </VisuallyHidden>
          <Text tone="warn" size="xs">
            disconnected
          </Text>
        </>
      );
    case "awaiting":
      return (
        <>
          <VisuallyHidden>Signal delay: </VisuallyHidden>
          <Text level="muted" size="xs">
            <AwaitingSignal expectedIn={state.seconds} />
          </Text>
        </>
      );
    case "unknown":
      return <NoDelay spoken={state.spoken} />;
  }
}

/** The null token for the eye, and the reason there is no number for the ear. */
function NoDelay({ spoken }: { spoken: string }) {
  return (
    <>
      <VisuallyHidden>{spoken}</VisuallyHidden>
      <Text level="muted" size="xs" aria-hidden="true">
        {NULL_DISPLAY}
      </Text>
    </>
  );
}
