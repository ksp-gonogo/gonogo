import {
  type ModeDefinition,
  registerMode,
  type Seat,
  stillTrue,
} from "@ksp-gonogo/sitrep-sdk";
import { useModeState, useSeat } from "@ksp-gonogo/sitrep-sdk/spine";
import { useTelemetry } from "./hooks/useTelemetry";

export {
  getModes,
  type ModeDefinition,
  type ModeId,
  type ModePlayback,
  type ModeRegistry,
  type ModeSectionProps,
  type ModeTimeline,
  type PlanStepInput,
  type PlanStepKind,
  registerMode,
  type SectionStatus,
  useModes,
} from "@ksp-gonogo/sitrep-sdk";

function useScene(): string | undefined {
  return (
    stillTrue(useTelemetry("spaceCenter.scene"), undefined)?.scene ?? undefined
  );
}

/** Whether a recorded flight is playing back: the mode the mod says the dashboard is in. */
export function useReplayActive(): boolean {
  return useModeState()?.mode === "replay";
}

/**
 * Whether a screen at `seat` may use `mode`: every seat may, unless the mode
 * lists it in `screenEntry.notOnSeats`. A mode with no screen entry is not
 * restricted by seat.
 */
export function modeOnSeat(
  mode: Pick<ModeDefinition, "screenEntry"> | undefined,
  seat: Seat,
): boolean {
  return !mode?.screenEntry?.notOnSeats?.includes(seat);
}

/**
 * Whether planning mode is on: in the vehicle editor or in
 * flight, once this screen has entered it, with Plan or by its layout, on a
 * seat the mode is offered on.
 */
export function usePlanningActive(): boolean {
  const seat = useSeat();
  const scene = useScene();
  const entered = useModeState()?.mode === "planning";
  if (!modeOnSeat(PLANNING, seat)) return false;
  return (scene === "Editor" || scene === "Flight") && entered;
}

const PLANNING: ModeDefinition = {
  id: "planning",
  name: "Planning",
  order: 10,
  useActive: usePlanningActive,
  noTimeline: "No simulated run",
  tone: "info",
  clock: "game",
  screenEntry: {
    answers: "craft",
    modelled: true,
    scenes: ["Editor", "Flight"],
    layout: true,
    shortcutKey: "p",
    notOnSeats: ["pilot"],
  },
};
registerMode(PLANNING);

/*
 * The mod says when a replay is on and holds its timeline. What is registered
 * here is how this screen presents it.
 */
registerMode({
  id: "replay",
  name: "Replay",
  order: 20,
  useActive: useReplayActive,
  tone: "go",
});

/* Live is on whenever no other mode is, so it is last in order and always active. */
registerMode({
  id: "live",
  name: "Live",
  order: 1000,
  useActive: () => true,
  tone: "go",
});
