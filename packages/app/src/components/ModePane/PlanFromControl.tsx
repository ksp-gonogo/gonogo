import { setPlanningFrom, usePlanningFrom } from "@ksp-gonogo/core";
import { useModeTimeline } from "@ksp-gonogo/sitrep-sdk/spine";
import { Button } from "@ksp-gonogo/ui-kit";

/**
 * Sets where a plan in flight starts: at the moment the Timeline shows, so
 * the craft coasts on its path until then and the Flight Plan is flown from
 * there, or back to now. The craft's manoeuvre nodes keep their own times.
 */
export function PlanFromControl() {
  const timeline = useModeTimeline();
  const from = usePlanningFrom();
  if (from !== undefined)
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setPlanningFrom(undefined)}
      >
        Plan from now
      </Button>
    );
  const at = timeline?.at;
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={at === undefined || at <= (timeline?.start ?? 0)}
      disabledReason="Move the Timeline to the moment to plan from"
      onClick={() => {
        if (at !== undefined) setPlanningFrom(at);
      }}
    >
      Plan from here
    </Button>
  );
}
