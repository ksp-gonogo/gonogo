import { useTelemetry, useTimeContexts } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { ArrowRightIcon, BannerRow, PlayIcon, StopIcon } from "@ksp-gonogo/ui";
import {
  Cluster,
  InfoIcon,
  NULL_DISPLAY,
  Tooltip,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect, useState } from "react";
import styled from "styled-components";
import { useViewUtSeconds } from "../telemetry/viewUtSeconds";
import { useAlarmHost, useAlarmSnapshot } from "./AlarmHostContext";
import { FIRST_SIGNAL_TARGET_ID } from "./AlarmWarpPlanner";
import { orderAlarms } from "./alarmOrder";
import { useFireBeep } from "./alarmTone";
import { FiredFacts } from "./FiredFacts";
import { ForeignFireNotice } from "./ForeignFireNotice";
import { collapseFiredContractParam } from "./firedCollapse";
import { measuredDelay } from "./measuredDelay";
import type { Alarm, AlarmSnapshot } from "./types";
import {
  MAX_WARP_SAFETY_MARGIN_SECONDS,
  MIN_WARP_SAFETY_MARGIN_SECONDS,
} from "./types";

/**
 * Persistent banner on the main screen.
 *
 * Always shows the current warp multiplier.
 * When there's an upcoming alarm, also shows its name + T-minus countdown.
 * When unscheduled-warp is flagged, a second strip offers an acknowledge
 * button. When an alarm is `arming`/`firing`, the banner colours escalate.
 */
export function AlarmBanner() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  return (
    <>
      <ForeignFireNotice
        snap={snap}
        onAcknowledge={(id) => host.acknowledgeAlarm(id)}
      />
      <FirstSignalStrip />
      <LocalAlarmStrip />
    </>
  );
}

/**
 * Offered after the game switches to another craft: that craft's telemetry only
 * started streaming at the switch, so nothing from it can reach the command
 * centre until one signal delay later. The button warps to that moment under
 * the warp-to ladder's own rate cap, and the strip goes when the craft's first
 * signal arrives.
 */
function FirstSignalStrip() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  const waiting = snap.firstSignal;
  if (!waiting) return null;
  const warping = snap.warpTo?.alarmId === FIRST_SIGNAL_TARGET_ID;
  return (
    <FirstSignalNotice
      waiting={waiting}
      actions={
        warping ? (
          <Tooltip text="Stop the managed warp and drop to 1×">
            <StopWarpButton type="button" onClick={() => host.cancelWarpTo()}>
              <StopIcon size={12} /> Stop warp
            </StopWarpButton>
          </Tooltip>
        ) : (
          <WarpToButton
            type="button"
            onClick={() => host.beginWarpToFirstSignal()}
          >
            <PlayIcon size={12} /> Warp to first signal
          </WarpToButton>
        )
      }
    />
  );
}

/**
 * The craft the game switched to and why nothing of it can be shown yet, as a
 * strip with its own controls on the right. Used by the main screen's banner
 * with the warp button, and by the station screen's banner with none.
 */
export function FirstSignalNotice({
  waiting,
  actions,
}: {
  waiting: NonNullable<AlarmSnapshot["firstSignal"]>;
  actions?: ReactNode;
}) {
  const delay =
    waiting.owltSeconds === null
      ? NULL_DISPLAY
      : `${waiting.estimated ? "~" : ""}${writeQuantity(measuredDelay(waiting.owltSeconds))}`;
  return (
    <Wrap $tone="idle" role="status">
      <BannerRow actions={actions}>
        <Label>Switched to</Label>
        <AlarmName>{waiting.vesselName}</AlarmName>
        <Tooltip
          focusable
          text={`Right now Gonogo can't stream from other vessels in the background, so vessel data only started streaming at the moment of the switch, which will take ${delay} to arrive here.`}
        >
          <InfoMark role="img" aria-label="Why there is no data yet">
            <InfoIcon size={14} />
          </InfoMark>
        </Tooltip>
      </BannerRow>
    </Wrap>
  );
}

const InfoMark = styled.span`
  display: inline-flex;
  color: var(--color-text-dim);
`;

function LocalAlarmStrip() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  const timeContexts = useTimeContexts();
  /* The view clock moves every frame; the snapshot's UT is the host's once-a-second sample, which under warp trails by up to a second times the rate. */
  const ut = useViewUtSeconds() ?? snap.ut;
  const delay = useTelemetry("comms.delay");
  // A reading of NO path, which is a different fact from a delay that merely has not arrived.
  const noPath =
    (delay.state === "observed" || delay.state === "held") &&
    delay.value.oneWaySeconds == null;

  // Force a re-render each second so T-minus counts down even without upstream telemetry ticks.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const firedAlarms = snap.alarms.filter((a) => a.state === "fired");
  const cpCollapse = collapseFiredContractParam(firedAlarms);
  // Hide the individual contract-parameter fires from pickNext so a
  // pile of them doesn't dominate the banner. They surface together as
  // a collapsed "N completed" row instead.
  const collapsedIds = cpCollapse ? new Set(cpCollapse.ids) : null;
  const refusals = snap.scetArmRefusals ?? {};
  const refused = snap.alarms.filter((a) => isRefused(a, refusals));
  const nextAlarm = pickNext(
    collapsedIds
      ? { ...snap, alarms: snap.alarms.filter((a) => !collapsedIds.has(a.id)) }
      : snap,
  );
  const tone = bannerTone(nextAlarm);

  // The "Warp to" button targets the next pending alarm. Time alarms
  // have a fire-UT; threshold alarms get a slope-projected ETA from the
  // host's rolling sample buffer. Equality ops can't be planned against
  // (no monotonic distance), so they're excluded.
  const warpToCandidate =
    nextAlarm && nextAlarm.state === "pending" && isWarpToCandidate(nextAlarm)
      ? nextAlarm
      : null;
  /*
   * The target rate comes off the snapshot, from the table the host actually
   * planned against: the rung numbers are the same everywhere, but the rates
   * behind them are the install's. Null while the host is probing a rung
   * nothing has said the rate of, and then the arrow is not drawn at all
   * rather than filled with a guess.
   */
  const warpToTargetRate = snap.warpTo?.targetRate ?? null;

  // Beep on every transition into firing/fired so a telemetry-triggered
  // alarm never silently vanishes. Tracks ids so subsequent re-renders
  // (from the 1Hz tick) don't replay the tone.
  useFireBeep(
    snap.alarms,
    (snap.scetForeignFired ?? []).map((f) => f.id),
  );

  // Renders ONLY when there is something to surface: warp ≠ 1×, an alarm
  // pending/firing, or a warpTo plan queued. A persistent banner at the top of
  // the viewport clobbers the top row of widgets for the whole session.
  const isQuiet =
    snap.warp.rate <= 1.0001 &&
    nextAlarm === null &&
    refused.length === 0 &&
    firedAlarms.length === 0 &&
    cpCollapse === null &&
    snap.warpTo === null;
  if (isQuiet) return null;

  const ackAllCollapsed = () => {
    if (!cpCollapse) return;
    for (const id of cpCollapse.ids) host.acknowledgeAlarm(id);
  };

  return (
    <Wrap $tone={tone} role={tone === "fire" ? "alert" : "status"}>
      <BannerRow
        actions={
          nextAlarm ? (
            <>
              {(nextAlarm.state === "fired" ||
                nextAlarm.state === "firing") && (
                <AckButton
                  type="button"
                  onClick={() => host.acknowledgeAlarm(nextAlarm.id)}
                >
                  Acknowledge
                </AckButton>
              )}
              {snap.warpTo !== null ? (
                <Tooltip text="Stop the managed warp and drop to 1×">
                  <StopWarpButton
                    type="button"
                    onClick={() => host.cancelWarpTo()}
                  >
                    <StopIcon size={12} /> Stop warp
                  </StopWarpButton>
                </Tooltip>
              ) : (
                warpToCandidate && (
                  <Tooltip text="Warp toward the next alarm at the highest safe rate">
                    <WarpToButton
                      type="button"
                      onClick={() => host.beginWarpTo()}
                    >
                      <PlayIcon size={12} /> Warp to alarm
                    </WarpToButton>
                  </Tooltip>
                )
              )}
            </>
          ) : cpCollapse ? (
            <AckButton type="button" onClick={ackAllCollapsed}>
              Ack all
            </AckButton>
          ) : null
        }
      >
        <Label>Warp</Label>
        <BannerValue>{formatWarp(snap.warp.index, snap.warp.rate)}</BannerValue>
        {warpToTargetRate !== null && (
          <>
            <WarpArrow aria-hidden="true">
              <ArrowRightIcon size="var(--icon-size-control)" />
            </WarpArrow>
            <WarpToTarget>{formatRate(warpToTargetRate)}</WarpToTarget>
          </>
        )}
        <VerticalRule />
        {nextAlarm ? (
          <>
            <Label>{headlineLabel(nextAlarm.state)}</Label>
            <AlarmName>{nextAlarm.name}</AlarmName>
            {/* Only render the countdown text when it adds information
                beyond the alarm name. A threshold alarm gets none: the
                operator's own name typically already encodes the condition
                ("latlong v.lat >= 80"), so rendering it beside the name
                reads as "latlong v.lat >= 80  v.lat >= 80". Time alarms get
                a T-minus, contract parameters the target-state label. */}
            {(() => {
              /* A time alarm's UT is the game's, which is a signal delay ahead of the
                 view clock the snapshot carries. */
              const next = formatNextLine(
                nextAlarm,
                ut === null ? null : ut + timeContexts.owltSeconds,
              );
              return next === null ? null : (
                <CountdownText $tone={tone}>{next}</CountdownText>
              );
            })()}
            {(nextAlarm.state === "fired" || nextAlarm.state === "firing") && (
              <FiredFacts
                alarm={nextAlarm}
                warpRate={snap.warp.rate}
                owltSeconds={timeContexts.owltSeconds}
                noPath={noPath}
                scet={timeContexts.scet}
                received={timeContexts.received}
                viewUt={ut}
              />
            )}
          </>
        ) : cpCollapse ? (
          <CollapsedCPInline count={cpCollapse.count} />
        ) : (
          <Quiet>No alarms set</Quiet>
        )}
      </BannerRow>
      {refused.map((a) => (
        <Cluster key={a.id} justify="start" align="baseline" wrap>
          <Label>Not armed</Label>
          <AlarmName>{a.name}</AlarmName>
          <Quiet>{refusals[a.id]}</Quiet>
        </Cluster>
      ))}
    </Wrap>
  );
}

/**
 * Sibling pill that surfaces the warp-to safety margin as its own
 * single-row banner. Rendered only when a warp-to session is active
 * (or a candidate exists), the operator only cares about the margin
 * when it's actively shaping behaviour. The hint moves to a `title`
 * tooltip so the pill stays one row tall like every other banner.
 */
export function SafetyMarginPill() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  const nextAlarm = pickNext(snap);
  const warpToCandidate =
    nextAlarm && nextAlarm.state === "pending" && isWarpToCandidate(nextAlarm)
      ? nextAlarm
      : null;
  if (snap.warpTo === null && !warpToCandidate) return null;
  return (
    <Wrap $tone="set" role="status">
      <Cluster justify="start" align="baseline" wrap>
        <Label>Safety</Label>
        <Tooltip text="Real seconds before arming: higher = step down earlier">
          <SafetyInput
            type="number"
            min={MIN_WARP_SAFETY_MARGIN_SECONDS}
            max={MAX_WARP_SAFETY_MARGIN_SECONDS}
            step={1}
            value={snap.warpSafetyMarginSeconds}
            onChange={(e) => {
              const n = Number.parseFloat(e.target.value);
              if (Number.isFinite(n)) host.setWarpSafetyMargin(n);
            }}
            aria-label="Warp-to safety margin in real seconds"
          />
        </Tooltip>
        <Label>s</Label>
        {/* Why the ladder is running slower than the box says. The controller
            holds open at least one light-time on a delayed craft, because a
            warp window cannot be aborted from inside and the operator's view
            is that far behind the event. */}
        {snap.owltSeconds !== undefined && (
          <Tooltip
            text="A delayed craft raises the margin to its own light-time"
            focusable
          >
            <Label>
              (light-time {writeQuantity(measuredDelay(snap.owltSeconds))} in
              force)
            </Label>
          </Tooltip>
        )}
      </Cluster>
    </Wrap>
  );
}

/**
 * One sibling pill per fired alarm not already represented in the
 * headline AlarmBanner. Contract-parameter fires collapse to a single
 * "N contract objectives completed" pill so a pile of them doesn't
 * crowd the stack. Each pill has its own Ack button, clicking
 * removes only that pill, leaving the others.
 */
export function FiredAlarmPills() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  const firedAlarms = orderAlarms(
    snap.alarms.filter((a) => a.state === "fired"),
  );
  const cpCollapse = collapseFiredContractParam(firedAlarms);
  const collapsedIds = cpCollapse ? new Set(cpCollapse.ids) : null;
  // Skip the alarm the headline AlarmBanner is already rendering so we don't duplicate it as a sibling pill.
  const headline = pickNext(
    collapsedIds
      ? { ...snap, alarms: snap.alarms.filter((a) => !collapsedIds.has(a.id)) }
      : snap,
  );
  const extras = firedAlarms.filter(
    (a) => a.id !== headline?.id && !collapsedIds?.has(a.id),
  );
  const ackAllCollapsed = () => {
    if (!cpCollapse) return;
    for (const id of cpCollapse.ids) host.acknowledgeAlarm(id);
  };
  const ackEveryFired = () => {
    for (const a of firedAlarms) host.acknowledgeAlarm(a.id);
  };
  if (extras.length === 0 && (cpCollapse === null || headline === null)) {
    return null;
  }
  return (
    <>
      {extras.length > 0 && (
        <Wrap $tone="fire" role="alert">
          <BannerRow
            actions={
              <AckButton type="button" onClick={ackEveryFired}>
                Acknowledge all
              </AckButton>
            }
          >
            <Label>Also fired</Label>
            <AlarmName>{extras.map((a) => a.name).join(", ")}</AlarmName>
          </BannerRow>
        </Wrap>
      )}
      {cpCollapse && headline !== null && (
        <Wrap $tone="fire" role="alert">
          <BannerRow
            actions={
              <AckButton type="button" onClick={ackAllCollapsed}>
                Ack all
              </AckButton>
            }
          >
            <Label>Fired</Label>
            <AlarmName>
              {cpCollapse.count} contract objectives completed
            </AlarmName>
          </BannerRow>
        </Wrap>
      )}
    </>
  );
}

/**
 * Sibling pill that surfaces an unscheduled warp change, KSP-side
 * warp wasn't triggered by an alarm or by the operator clicking the
 * banner's warp-to button. Stays distinct from the alarm pills so the
 * operator can ack it without affecting alarm state.
 */
export function UnscheduledWarpPill() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  if (!snap.unscheduledWarp) return null;
  return (
    <Wrap $tone="arm" role="alert">
      <BannerRow
        actions={
          <AckButton
            type="button"
            onClick={() => host.acknowledgeUnscheduledWarp()}
          >
            Ack
          </AckButton>
        }
      >
        <Label>Unscheduled warp</Label>
        <BannerValue>{formatRate(snap.warp.rate)}</BannerValue>
      </BannerRow>
    </Wrap>
  );
}

/**
 * Sibling pill saying the simulation cancelled alarms because the player
 * switched to another craft. The alarms themselves leave the list, so this is
 * how the operator learns why it is shorter.
 */
export function AlarmsCancelledPill() {
  const snap = useAlarmSnapshot();
  const host = useAlarmHost();
  if (!snap.alarmsCancelled) return null;
  const { count } = snap.alarmsCancelled;
  return (
    <Wrap $tone="arm" role="status">
      <BannerRow
        actions={
          <AckButton
            type="button"
            onClick={() => host.acknowledgeAlarmsCancelled()}
          >
            Ack
          </AckButton>
        }
      >
        <Label>{count === 1 ? "Alarm cancelled" : "Alarms cancelled"}</Label>
        <BannerValue>{count}</BannerValue>
        <Quiet>active vessel changed</Quiet>
      </BannerRow>
    </Wrap>
  );
}

function CollapsedCPInline({ count }: { count: number }) {
  return (
    <>
      <Label>Fired</Label>
      <AlarmName>{count} contract objectives completed</AlarmName>
    </>
  );
}

function isWarpToCandidate(alarm: Alarm): boolean {
  if (alarm.trigger.kind === "time") return true;
  // One that follows a Topic's instant has a ladder to plan toward once the simulation has read one.
  if (alarm.trigger.kind === "instant") return alarm.followedUT !== undefined;
  // Every other kind is judged by the simulation, which stops the warp itself.
  return false;
}

type Tone = "idle" | "set" | "arm" | "fire";

function bannerTone(alarm: Alarm | null): Tone {
  if (!alarm) return "idle";
  if (alarm.state === "firing" || alarm.state === "fired") return "fire";
  if (alarm.state === "arming") return "arm";
  return "set";
}

/** Whether the simulation refused to watch this alarm, which can then never fire. */
function isRefused(
  alarm: Alarm,
  refusals: Readonly<Record<string, string>>,
): boolean {
  return (
    (alarm.state === "pending" || alarm.state === "arming") &&
    alarm.id in refusals
  );
}

function pickNext(snap: AlarmSnapshot): Alarm | null {
  const refusals = snap.scetArmRefusals ?? {};
  return (
    orderAlarms(snap.alarms.filter((a) => !isRefused(a, refusals)))[0] ?? null
  );
}

/** Headline label per alarm state. "Firing" / "Fired" carry the urgency
 *  word so an operator scanning the banner sees an active alert before
 *  reading the alarm name; "Arming" makes the imminent state explicit;
 *  "Next alarm" is the resting / pending case. */
function headlineLabel(state: Alarm["state"]): string {
  switch (state) {
    case "firing":
      return "Firing";
    case "fired":
      return "Fired";
    case "arming":
      return "Arming";
    default:
      return "Next alarm";
  }
}

/** Secondary text after the alarm name. Returns null when there's
 *  nothing useful to add: keeps the banner pill single-row and
 *  avoids redundant condition echoes.
 *
 *  Time alarms get a T-minus countdown (essential live info).
 *  Contract-parameter alarms get the parameter-title → target-state
 *  short form (the user's name is usually generic like "contract").
 *  Threshold alarms get nothing, the user's name almost always
 *  encodes the condition already ("latlong v.lat >= 80", "Pe < 70km"
 *  etc.) and rendering `dataKey op value` next to it just produces
 *  visible duplicates. Full condition stays one click away in the
 *  alarms modal. */
function formatNextLine(alarm: Alarm, utNow: number | null): string | null {
  if (alarm.trigger.kind === "time") {
    return formatTMinus(alarm.trigger.ut, utNow);
  }
  if (alarm.trigger.kind === "instant" && alarm.followedUT !== undefined) {
    return formatTMinus(alarm.followedUT, utNow);
  }
  if (alarm.trigger.kind === "contract-parameter") {
    return `${alarm.trigger.parameterTitle} → ${alarm.trigger.targetState}`;
  }
  return null;
}

function formatWarp(index: number, rate: number): string {
  // `rate` is the source of truth, it arrives on every WS frame.
  // `index` may be unavailable in some KSP builds, so
  // never gate on `index === 0` (that would silently mask manual warp).
  if (!Number.isFinite(rate) || rate <= 0) {
    return Number.isFinite(index) ? `${index}×` : NULL_DISPLAY;
  }
  return formatRate(rate);
}

function formatRate(rate: number): string {
  if (rate < 1.0001) return "1×";
  if (rate >= 1000) return `${(rate / 1000).toFixed(rate >= 10_000 ? 0 : 1)}k×`;
  if (Number.isInteger(rate)) return `${rate}×`;
  return `${rate.toFixed(2)}×`;
}

/**
 * Game seconds either side of the alarm's UT, as "T−2h 15m" / "T+45s".
 *
 * The `s` token, not `irl:s`: `trigger.ut` and `snap.ut` are both KSP
 * universal time, so the gap between them is measured in six-hour days.
 *
 * `writeQuantity` rather than `<Unit>` because the sign prefix and the
 * duration are one caption that has to stay a string: the countdown is
 * built here and returned as text through `formatNextLine`. The prefix is
 * concatenated locally, the quantity formatter has no sign option.
 */
function formatTMinus(utTarget: number, utNow: number | null): string {
  if (utNow === null) return "T−?";
  const delta = utTarget - utNow;
  if (delta <= 0) {
    if (delta > -3) return "T = 0";
    return `T+${writeQuantity(value("s", -delta))}`;
  }
  return `T−${writeQuantity(value("s", delta))}`;
}

// ── Styles ────────────────────────────────────────────────────────────────────

// Solid backgrounds: the previous 0.85-0.95 alphas let widgets behind
// the BannerStack bleed through as ghost text. Operator readability
// trumps the "see-through pill" aesthetic; the surface app colour
// matches the dashboard's app background so the pill still feels
// like part of the chrome rather than a hovering modal.
const TONE_BG: Record<Tone, string> = {
  idle: "var(--color-surface-raised)",
  set: "var(--color-alarm-set)",
  arm: "var(--color-alarm-arm)",
  fire: "var(--color-alarm-fire)",
};
const TONE_BORDER: Record<Tone, string> = {
  idle: "var(--color-border-subtle)",
  set: "var(--color-go-status)",
  arm: "var(--color-warn-mark)",
  fire: "var(--color-nogo-mark)",
};
const TONE_COUNT: Record<Tone, string> = {
  idle: "var(--color-text-muted)",
  set: "var(--color-go-text)",
  arm: "var(--color-warn-mark)",
  fire: "var(--color-nogo-text)",
};

const Wrap = styled.div<{ $tone: Tone }>`
  background: ${({ $tone }) => TONE_BG[$tone]};
  border: var(--border-width-hairline) solid ${({ $tone }) => TONE_BORDER[$tone]};
  /* Half the strip's single-row height, so one row is still a pill and a wrapped line keeps square-ish corners clear of its text. */
  border-radius: min(var(--radius-banner), 1.5rem);
  color: var(--color-text-primary);
  font-size: var(--font-size-compact);
  padding: var(--inset-banner);
  box-shadow: var(--shadow-banner);
  pointer-events: auto;
  max-width: 100%;
  animation: bannerSlideIn var(--duration-entrance) var(--ease-entrance) forwards;
  transform-origin: right center;
  will-change: transform, opacity;

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }

  @keyframes bannerSlideIn {
    from {
      opacity: 0;
      transform: translateX(40px) scaleX(0.6);
    }
    60% {
      opacity: 1;
    }
    to {
      opacity: 1;
      transform: translateX(0) scaleX(1);
    }
  }
`;

const Label = styled.span`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.14em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-dim);
`;

const BannerValue = styled.span`
  font-weight: var(--font-weight-bold);
  color: var(--color-text-primary);
`;

const VerticalRule = styled.span`
  /* A hairline RULE, not --gap-line. 1px does three different jobs in this
     file (this rule, the 1px borders below, and the focus-ring offset); only
     the margin under it is spacing. */
  width: 1px;
  align-self: stretch;
  background: var(--color-border-strong);
  margin: 0 var(--gap-rule);
`;

const AlarmName = styled.span`
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
  max-width: 22em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

// `CountdownText`, not `Countdown`: ui-kit publishes a `Countdown` that
// renders a duration, and this is the tabular-numerals SPAN it would sit in.
// Two different things under one name at the call site is the whole reason
// `styleguide-shadowed-primitives` exists.
const CountdownText = styled.span<{ $tone: Tone }>`
  font-weight: var(--font-weight-bold);
  color: ${({ $tone }) => TONE_COUNT[$tone]};
  font-variant-numeric: tabular-nums;
`;

const Quiet = styled.span`
  color: var(--color-text-dim);
  font-style: italic;
`;

const AckButton = styled.button`
  background: none;
  border: var(--border-width-hairline) solid var(--color-nogo-mark);
  color: var(--color-nogo-text);
  font-size: var(--font-size-compact);
  padding: var(--inset-control);
  border-radius: var(--radius-regular);
  cursor: pointer;
  letter-spacing: calc(0.06em * var(--tracking-scale));
  text-transform: uppercase;
  @media (hover: hover) {
    &:hover {
      background: var(--color-nogo-muted);
    }
  }
`;

const WarpArrow = styled.span`
  color: var(--color-text-dim);
  display: inline-flex;
  align-items: center;
`;

const WarpToTarget = styled.span`
  font-weight: var(--font-weight-bold);
  color: var(--color-go-text);
  font-variant-numeric: tabular-nums;
`;

const WarpToButton = styled.button`
  background: var(--color-go-status);
  border: var(--border-width-hairline) solid var(--color-go-status);
  color: var(--color-go-on-status);
  font-size: var(--font-size-compact);
  padding: var(--inset-control);
  border-radius: var(--radius-regular);
  cursor: pointer;
  letter-spacing: calc(0.06em * var(--tracking-scale));
  text-transform: uppercase;
  font-weight: var(--font-weight-bold);
  display: inline-flex;
  align-items: center;
  gap: var(--gap-related);
  @media (hover: hover) {
    &:hover {
      filter: brightness(1.15);
    }
  }
  &:focus-visible {
    outline: 2px solid var(--color-accent-fg);
    outline-offset: 2px;
  }
  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    filter: none;
  }
`;

const StopWarpButton = styled.button`
  background: var(--color-warn-mark);
  border: var(--border-width-hairline) solid var(--color-warn-mark);
  color: var(--color-text-primary);
  font-size: var(--font-size-compact);
  padding: var(--inset-control);
  border-radius: var(--radius-regular);
  cursor: pointer;
  letter-spacing: calc(0.06em * var(--tracking-scale));
  text-transform: uppercase;
  font-weight: var(--font-weight-bold);
  display: inline-flex;
  align-items: center;
  gap: var(--gap-related);
  @media (hover: hover) {
    &:hover {
      filter: brightness(1.15);
    }
  }
  &:focus-visible {
    outline: 2px solid var(--color-accent-fg);
    outline-offset: 2px;
  }
`;

const SafetyInput = styled.input`
  /* 6em, not the 4em this carried on a 4px inset: the field holds three digits
     plus the number spinner, and the control inset takes 24px of a border-box
     width before any of them get a look in. */
  width: 6em;
  font-size: var(--font-size-value);
  padding: var(--inset-control);
  background: var(--color-surface-panel);
  color: var(--color-text-primary);
  border: var(--border-width-hairline) solid var(--color-border-subtle);
  border-radius: var(--radius-regular);
  font-variant-numeric: tabular-nums;
  &:focus-visible {
    /* 1px, not the 2px house value, and off the spacing ladder either way:
       this is WCAG indicator geometry, not an inconsistency to normalise. */
    outline: 2px solid var(--color-accent-fg);
    outline-offset: 1px;
  }
`;
