import { Button, Stack } from "@ksp-gonogo/ui-kit";
import { useCallback, useRef, useState } from "react";
import styled from "styled-components";
import { type StartSeat, setStartSeat } from "../screens/seatChoice";
import { type CopyKey, say } from "./copy";
import { LeaveGuardContext, type LeaveSave } from "./leaveGuard";
import { useHasSetupSettings } from "./setupSettings";
import { ConnectStep } from "./steps/ConnectStep";
import { ContainerStep } from "./steps/ContainerStep";
import { DelayStep } from "./steps/DelayStep";
import { DoneStep } from "./steps/DoneStep";
import { FriendsStep } from "./steps/FriendsStep";
import { HealthStep } from "./steps/HealthStep";
import { RecommendedStep } from "./steps/RecommendedStep";
import { UplinkReadinessStep } from "./steps/UplinkReadinessStep";
import { WelcomeStep } from "./steps/WelcomeStep";

export type SetupStep =
  | "welcome"
  | "container"
  | "friends"
  | "connect"
  | "delay"
  | "uplinks"
  | "recommended"
  | "health"
  | "done";

const ORDER: readonly SetupStep[] = [
  "welcome",
  "container",
  "friends",
  "connect",
  "delay",
  "uplinks",
  "recommended",
  "health",
  "done",
];

const HEADING = {
  welcome: "welcome.heading",
  container: "container.heading",
  friends: "friends.heading",
  connect: "connect.heading",
  delay: "delay.heading",
  uplinks: "uplinks.heading",
  recommended: "recommended.heading",
  health: "health.heading",
  done: "done.heading",
} as const satisfies Record<SetupStep, CopyKey>;

/**
 * The label on the button that leaves each step. The last step leaves by the
 * seat the screen starts at instead, so it has none.
 */
const ADVANCE_LABEL = {
  welcome: "welcome.advance",
  container: "container.advance",
  friends: "friends.advance",
  connect: "connect.advance",
  delay: "delay.advance",
  uplinks: "uplinks.advance",
  recommended: "recommended.advance",
  health: "health.advance",
} as const satisfies Record<Exclude<SetupStep, "done">, CopyKey>;

/** The steps the setup walks, in order. The one list every step's number and total are read from. */
export function setupOrder(withRecommended: boolean): readonly SetupStep[] {
  return withRecommended ? ORDER : ORDER.filter((s) => s !== "recommended");
}

export interface FirstRunSetupProps {
  /**
   * Called from the last step's Close button, so the host can close the modal
   * it mounted this in.
   */
  onFinish?: () => void;
  /** The step the flow opens on, for a story that shows one step. The app always opens on the first. */
  initialStep?: SetupStep;
}

/**
 * The setup an operator walks through the first time they open Gonogo. Between
 * a welcome and a close, each step is one instruction, the command that carries
 * it out, and a check the app runs by itself: the container, the connection to
 * the mod, the save's signal delay, each installed Uplink, then the
 * container, the mod and the Uplinks together.
 *
 * Composed for embedding inside an existing modal rather than opening a dialog
 * of its own, so there is no dialog chrome here: a step heading, the step body,
 * and a nav footer.
 */
export function FirstRunSetup({
  onFinish,
  initialStep = "welcome",
}: Readonly<FirstRunSetupProps> = {}) {
  const [step, setStep] = useState<SetupStep>(initialStep);
  const hasRecommended = useHasSetupSettings();
  /*
   * Once the recommended settings step has been offered it stays, so a lapse
   * in the mod's settings report cannot take a step out from under the count
   * or move the operator's place in it.
   */
  const [recommendedOffered, setRecommendedOffered] = useState(false);
  if (hasRecommended && !recommendedOffered) setRecommendedOffered(true);
  const order = setupOrder(
    hasRecommended || recommendedOffered || step === "recommended",
  );
  const index = order.indexOf(step);
  const saves = useRef(new Set<LeaveSave>());
  const [leaving, setLeaving] = useState(false);
  const registerLeaveSave = useCallback((save: LeaveSave) => {
    saves.current.add(save);
    return () => {
      saves.current.delete(save);
    };
  }, []);

  /** Saves what the step holds unsaved, then moves, or stays where a save was refused. */
  async function leaveTo(next: SetupStep | undefined) {
    setLeaving(true);
    const saved = await Promise.all([...saves.current].map((save) => save()));
    setLeaving(false);
    if (!saved.every(Boolean)) return;
    if (next === undefined) onFinish?.();
    else setStep(next);
  }

  function advance() {
    if (step !== "done") void leaveTo(order[index + 1]);
  }

  /** Leaves the setup at `seat`, which this browser's screen then opens in. */
  async function start(seat: StartSeat) {
    setStartSeat(seat);
    await leaveTo(undefined);
  }

  return (
    <LeaveGuardContext.Provider value={registerLeaveSave}>
      <Stack gap="related-comfortable">
        <StepHeading aria-live="polite">
          {say("shell.stepHeading", {
            index: index + 1,
            total: order.length,
            heading: say(HEADING[step]),
          })}
        </StepHeading>
        {step === "welcome" && <WelcomeStep />}
        {step === "container" && <ContainerStep />}
        {step === "friends" && <FriendsStep />}
        {step === "connect" && <ConnectStep />}
        {step === "delay" && <DelayStep />}
        {step === "uplinks" && <UplinkReadinessStep />}
        {step === "recommended" && <RecommendedStep />}
        {step === "health" && <HealthStep />}
        {step === "done" && (
          <DoneStep onStart={(seat) => void start(seat)} disabled={leaving} />
        )}
        <Nav>
          {index > 0 && (
            <Button
              variant="ghost"
              type="button"
              onClick={() => void leaveTo(order[index - 1])}
              disabled={leaving}
            >
              {say("shell.back")}
            </Button>
          )}
          {step !== "done" && (
            <Button
              variant="primary"
              type="button"
              onClick={advance}
              disabled={leaving}
            >
              {say(
                step === "uplinks" && hasRecommended
                  ? "uplinks.advanceToRecommended"
                  : ADVANCE_LABEL[step],
              )}
            </Button>
          )}
        </Nav>
      </Stack>
    </LeaveGuardContext.Provider>
  );
}

const StepHeading = styled.h3`
  margin: 0;
  font-size: var(--font-size-value);
  font-weight: var(--font-weight-bold);
  letter-spacing: calc(0.12em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-muted);
  border-bottom: var(--border-width-hairline) solid var(--color-border-subtle);
  padding-bottom: var(--gap-title-rule);
`;

const Nav = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: var(--gap-related);
`;
