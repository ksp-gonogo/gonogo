import { useTimeContexts } from "@ksp-gonogo/core";
import { type ParsedManeuverNode, useManeuverNodes } from "@ksp-gonogo/data";
import { useViewUt } from "@ksp-gonogo/sitrep-client";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { ToggleButton } from "@ksp-gonogo/ui";
import {
  Button,
  Cluster,
  Countdown,
  Disclosure,
  MissionDateField,
  ReadoutCaption,
  Stack,
  Tooltip,
  Unit,
  UnitInput,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useRef, useState } from "react";
import {
  type AlarmCreator,
  usePendingAlarms,
  useWarpToAlarm,
} from "../shared/AlarmsLauncher";
import type { TimeTrigger } from "../TransferWindow/config";
import {
  STEP_DOWN_SECONDS,
  type WarpEventTarget,
  warpToEvent,
} from "./warpEvents";

type Target = "for" | "node" | "ut";

const LEAD_CHOICES_SECONDS = [30, 60, 300, 600] as const;

/** What the pending alarms say of the one a choice armed: in the list, gone after being in it, or not seen in it yet. */
function armedFate(
  armed: { name: string; listed: boolean },
  pending: readonly { name: string }[],
): "listed" | "gone" | "unseen" {
  if (pending.some((alarm) => alarm.name === armed.name)) return "listed";
  if (armed.listed) return "gone";
  return "unseen";
}

/** The soonest node still ahead of the clock, which is the one an operator warps toward. */
function nextNode(
  nodes: readonly ParsedManeuverNode[],
  viewUt: ReturnType<typeof useViewUt>,
): ParsedManeuverNode | null {
  if (viewUt === undefined) return null;
  let best: ParsedManeuverNode | null = null;
  for (const node of nodes) {
    if (!value("ut", node.UT).greaterThan(viewUt)) continue;
    if (best === null || node.UT < best.UT) best = node;
  }
  return best;
}

/** What a press on an event would warp to: the body or caveat it carries, and how far off it is. */
function eventTip(
  event: WarpEventTarget,
  viewUt: ReturnType<typeof useViewUt>,
): string | null {
  if (event.instant === null) return null;
  const away =
    viewUt === undefined
      ? null
      : `in ${writeQuantity(value("ut", event.instant).minus(viewUt))}`;
  return [event.detail, away].filter(Boolean).join(", ") || null;
}

/**
 * The game instant a wait of `wait` ends at, for an operator watching a view clock that runs `owltSeconds` behind the game: the game is a one-way delay ahead of what is shown, so the wait is counted from where the game is.
 */
export function instantAfterWait(
  viewUt: Value<"ut">,
  owltSeconds: number,
  wait: Value<"s">,
): number {
  return viewUt.plus(value("s", owltSeconds)).plus(wait).valueOf();
}

/**
 * The warp-to targets. Each becomes an ordinary time alarm, and the alarm
 * pipeline's own warp-kill drops the warp when it nears. A duration, a node
 * lead or a UT is chosen and then set; an event needs nothing from the operator,
 * so its one press sets the alarm and starts the warp.
 */
export function WarpToRow({
  createAlarm,
  events,
}: Readonly<{
  createAlarm: AlarmCreator<TimeTrigger>;
  events: readonly WarpEventTarget[];
}>) {
  const viewUt = useViewUt();
  const { owltSeconds } = useTimeContexts();
  const nodes = useManeuverNodes();
  const [target, setTarget] = useState<Target>("for");
  const [forDuration, setForDuration] = useState<Value<"s"> | null>(null);
  const [utTarget, setUtTarget] = useState<number | null>(null);
  const [leadSeconds, setLeadSeconds] = useState<number>(
    LEAD_CHOICES_SECONDS[1],
  );

  // A choice whose alarm has come and gone is let go, so it does not read as still in force.
  const pending = usePendingAlarms();
  const warpTo = useWarpToAlarm();
  const armedRef = useRef<{ name: string; listed: boolean } | null>(null);
  useEffect(() => {
    const armed = armedRef.current;
    if (armed === null || pending === null) return;
    const fate = armedFate(armed, pending);
    if (fate === "unseen") return;
    if (fate === "listed") {
      armed.listed = true;
      return;
    }
    armedRef.current = null;
    setTarget("for");
    setForDuration(null);
    setUtTarget(null);
  }, [pending]);
  const node = nextNode(nodes, viewUt);
  // A duration counts from the UT the widget is showing when it is confirmed, so the instant is read at the press and not fixed while the operator types.
  const instant =
    target === "for"
      ? viewUt === undefined ||
        forDuration === null ||
        !forDuration.greaterThan(value("s", 0))
        ? null
        : instantAfterWait(viewUt, owltSeconds, forDuration)
      : target === "ut"
        ? utTarget
        : node === null
          ? null
          : node.UT - leadSeconds;
  // A wait is counted on the game's clock, which runs ahead of the view clock the instant is measured against.
  const timeTo =
    instant === null || viewUt === undefined
      ? null
      : value("ut", instant).minus(
          target === "for" ? viewUt.plus(value("s", owltSeconds)) : viewUt,
        );
  const armable = timeTo?.greaterThan(value("s", 0)) === true;

  const arm = () => {
    if (instant === null || !armable) return;
    const name =
      target === "for"
        ? `Warp for ${forDuration === null ? "" : writeQuantity(forDuration)}`
        : target === "ut"
          ? "Warp to UT"
          : `${writeQuantity(value("s", leadSeconds))} before node`;
    armedRef.current = { name, listed: false };
    createAlarm({
      name,
      trigger: {
        kind: "time",
        ut: instant,
        leadSeconds: STEP_DOWN_SECONDS,
        ...(target === "node" && node !== null
          ? { node: { id: node.id, beforeSeconds: leadSeconds } }
          : {}),
      },
    });
  };

  return (
    <Disclosure
      variant="inline"
      asButton
      chevron={false}
      buttonSize="sm"
      panelHeight="auto"
      label={(open) => (open ? "Hide warp to" : "Warp to")}
    >
      <Stack gap="related-dense">
        <Cluster
          gap="related-packed"
          wrap
          role="group"
          aria-label="Warp target"
        >
          <ToggleButton
            size="sm"
            pressed={target === "for"}
            onClick={() => setTarget("for")}
          >
            For
          </ToggleButton>
          <ToggleButton
            size="sm"
            pressed={target === "node"}
            onClick={() => setTarget("node")}
          >
            Before node
          </ToggleButton>
          <ToggleButton
            size="sm"
            pressed={target === "ut"}
            onClick={() => setTarget("ut")}
          >
            UT
          </ToggleButton>
          {events.map((e) => (
            <Tooltip key={e.id} text={eventTip(e, viewUt)}>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={e.instant === null}
                disabledReason={e.absent ?? "No prediction"}
                onClick={() => warpToEvent(e, { createAlarm, pending, warpTo })}
              >
                {e.label}
              </Button>
            </Tooltip>
          ))}
        </Cluster>

        {target === "for" ? (
          <UnitInput
            label="Warp for"
            unit="s"
            rungs={["d", "h", "min", "s"]}
            value={forDuration}
            onChange={setForDuration}
          />
        ) : target === "ut" ? (
          <MissionDateField
            label="Target instant"
            value={utTarget}
            onChange={setUtTarget}
          />
        ) : node === null ? (
          <ReadoutCaption>No maneuver node ahead</ReadoutCaption>
        ) : (
          <Cluster gap="related-packed" role="group" aria-label="Lead time">
            <ReadoutCaption>Lead</ReadoutCaption>
            {LEAD_CHOICES_SECONDS.map((seconds) => (
              <ToggleButton
                key={seconds}
                size="sm"
                pressed={leadSeconds === seconds}
                onClick={() => setLeadSeconds(seconds)}
              >
                <Unit value={value("s", seconds)} />
              </ToggleButton>
            ))}
          </Cluster>
        )}

        <Cluster gap="related-dense" wrap>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={!armable}
            disabledReason={
              timeTo === null
                ? "There is no target instant to warp to"
                : "The target instant has already passed"
            }
            onClick={arm}
          >
            Set alarm
          </Button>
          {timeTo !== null && (
            <ReadoutCaption>
              {armable ? (
                <>
                  in <Countdown value={timeTo} />
                </>
              ) : (
                "Already past"
              )}
            </ReadoutCaption>
          )}
        </Cluster>
      </Stack>
    </Disclosure>
  );
}
