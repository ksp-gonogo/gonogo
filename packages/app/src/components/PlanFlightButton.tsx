import { useGameContext } from "@ksp-gonogo/core";
import { useModeControls, useModeState } from "@ksp-gonogo/sitrep-sdk/spine";
import { ToggleButton, Tooltip } from "@ksp-gonogo/ui-kit";

/**
 * The switch into planning mode in flight, at mission control: pressed, the
 * dashboard shows the craft's predicted flight through its manoeuvre nodes
 * and the Flight Plan, from where it flies now; pressed again, the live game.
 * Every mission-control screen follows it. Draws nothing outside flight and
 * at the pilot seat.
 */
export function PlanFlightButton() {
  const { inFlight, seat } = useGameContext();
  const planning = useModeState()?.mode === "planning";
  const { enter, exit } = useModeControls();
  if (!inFlight || seat !== "mission-control") return null;
  return (
    <Tooltip
      text={
        planning
          ? "Leave planning and show the live flight"
          : "Plan from where the craft flies now"
      }
    >
      <ToggleButton
        size="sm"
        pressed={planning}
        onClick={() => (planning ? exit("planning") : enter("planning"))}
      >
        Plan
      </ToggleButton>
    </Tooltip>
  );
}
