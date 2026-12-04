import {
  Button,
  type CommandButtonHandle,
  Stack,
  Text,
} from "@ksp-gonogo/ui-kit";
import { createContext, useContext, useEffect, useRef } from "react";
import { craftNameOf } from "../FlightPlan/planStore";

/** What the warning needs to say and send, held by the widget while it is open. */
export interface PlanMismatchAsk {
  handle: CommandButtonHandle;
  args: unknown;
  /** The craft being launched, as the operator reads it. */
  shipName: string;
  planName: string;
  /** The craft id the open plan is recorded for. */
  madeFor: string;
  /** Called as the launch is sent, with the plan choice: `"none"` or the open plan. */
  onSend: (plan: "none" | "open") => void;
}

/**
 * Opens the plan warning over the whole body of the Launch & Recovery widget,
 * or closes it with `null`. Provided by the widget; with none mounted the
 * launch control cannot ask.
 */
export const PlanMismatchAskContext = createContext<
  ((ask: PlanMismatchAsk | null) => void) | null
>(null);

/**
 * The launch control for a craft that is not the one the open plan was made
 * for: pressing it opens the plan warning over the widget's body instead of
 * sending. Used by the launch control on a pad when the craft in the editor
 * has a plan and the craft picked is another.
 */
export function PlanMismatchLaunch({
  ask,
  label,
}: {
  ask: PlanMismatchAsk;
  /** The launch control's own label, which asks the question. */
  label: string;
}) {
  const open = useContext(PlanMismatchAskContext);
  return (
    <Button
      variant="primary"
      tone="go"
      data-launch-action="ask-plan"
      onClick={() => open?.(ask)}
    >
      {label}
    </Button>
  );
}

/**
 * The warning before a launch whose craft is not the one the open plan was
 * made for: it says which plan is open and for which craft, and offers to
 * launch the craft with no plan, with that plan (recorded against the craft
 * launched), or not at all. The three choices come first so they are in reach
 * at the smallest tile, with the sentence under them. Used by the Launch &
 * Recovery widget in place of its pad and craft columns.
 */
export function PlanMismatchWarning({
  ask,
  onClose,
  dense = false,
}: {
  ask: PlanMismatchAsk;
  onClose: () => void;
  /** Draws the buttons small, for a tile too narrow for the usual size. */
  dense?: boolean;
}) {
  const size = dense ? "sm" : undefined;
  const { handle, args, shipName, planName, madeFor, onSend } = ask;
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, []);
  return (
    <div ref={top}>
      <Stack gap="related-dense" data-plan-mismatch="">
        <Button
          size={size}
          variant="primary"
          tone="go"
          command={handle.with(args, {
            label: `Launch ${shipName} without a plan`,
            before: () => {
              onSend("none");
              onClose();
            },
          })}
        >
          {`Launch ${shipName} without a plan`}
        </Button>
        <Button
          size={size}
          command={handle.with(args, {
            label: `Launch ${shipName} with ${planName}`,
            before: () => {
              onSend("open");
              onClose();
            },
          })}
        >
          {`Launch ${shipName} with ${planName}`}
        </Button>
        <Button size={size} variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Text role="status" size="sm">
          {`The plan open in the editor, ${planName}, was made for ${craftNameOf(madeFor)}. You are launching ${shipName}.`}
        </Text>
      </Stack>
    </div>
  );
}
