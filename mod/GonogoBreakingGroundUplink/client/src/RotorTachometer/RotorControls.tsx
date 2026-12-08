import {
  type AnyBoundCommand,
  type ValueCommand,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  CommandedPaddle,
  ControlLine,
  ControlLineGroup,
  type ReckoningMarking,
  Section,
  Stepper,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { ROTOR_MAX_RPM, type RotorInfo, RPM_STEP, TORQUE_STEP } from "./rotors";

/** The reverse button's text: the heading it spins, or the bare verb when the heading is unread. */
function directionText(counterClockwise: boolean | null): string {
  if (counterClockwise === null) return "Reverse";
  return counterClockwise ? "CCW" : "CW";
}

/** The reverse button's accessible name: the printed heading is the current one, not the one the press sets. */
function reverseLabel(counterClockwise: boolean | null): string | undefined {
  if (counterClockwise === null) return undefined;
  return `Reverse (now ${counterClockwise ? "CCW" : "CW"})`;
}

export interface RotorControlsProps {
  selected: RotorInfo;
  /** The RPM cap as commanded, expected at the craft now, and last seen while the readings are held. */
  rpmCommand: {
    commanded: number | null;
    expected: number | null;
    lastSeen: number | null;
    lastSeenCaption?: string;
  };
  /** The torque limit as commanded, expected at the craft now, and last seen while the readings are held. */
  torqueCommand: {
    commanded: number | null;
    expected: number | null;
    lastSeen: number | null;
    lastSeenCaption?: string;
  };
  /** The command the RPM cap stepper sends, given the cap stepped to. */
  rpmStepCommand: ValueCommand<number, unknown, unknown>;
  /** The command the torque stepper sends, given the limit stepped to. */
  torqueStepCommand: ValueCommand<number, unknown, unknown>;
  /** The command the brake control sends, given true to apply the brake. */
  brakeCommand: ValueCommand<boolean, unknown, unknown>;
  /** The command the motor control sends, given true to engage the motor. */
  motorCommand: ValueCommand<boolean, unknown, unknown>;
  /** The command the lock control sends, given true to lock the rotor. */
  lockCommand: ValueCommand<boolean, unknown, unknown>;
  /** The command the reverse button sends. */
  reverseCommand: AnyBoundCommand;
  /** The held marking of the read behind the toggles' flags and the heading, while it is held. */
  flagsMarked?: ReckoningMarking | null;
}

/** The selected rotor's steppers and toggles; each is relative to or inverted from a figure read back, so an unread one disables it. */
export function RotorControls({
  selected,
  rpmCommand,
  torqueCommand,
  rpmStepCommand,
  torqueStepCommand,
  brakeCommand,
  motorCommand,
  lockCommand,
  reverseCommand,
  flagsMarked = null,
}: RotorControlsProps) {
  return (
    <Section gap="related-dense">
      <ControlLineGroup>
        {/* Relative to the value beside them, so an unread figure disables them. */}
        <ControlLine label="RPM cap">
          <Stepper
            label="RPM cap"
            unknown="RPM cap unknown"
            value={rpmCommand.commanded}
            expected={rpmCommand.expected}
            lastSeen={rpmCommand.lastSeen}
            lastSeenCaption={rpmCommand.lastSeenCaption}
            min={0}
            max={ROTOR_MAX_RPM}
            step={RPM_STEP}
            format={(v) => writeQuantity(value("rpm", v), { decimals: 0 })}
            command={rpmStepCommand}
            unavailable={
              rpmCommand.commanded === null
                ? "The RPM cap is not reported"
                : null
            }
          />
        </ControlLine>
        <ControlLine label="Torque">
          <Stepper
            label="Torque limit"
            unknown="Torque unknown"
            value={torqueCommand.commanded}
            expected={torqueCommand.expected}
            lastSeen={torqueCommand.lastSeen}
            lastSeenCaption={torqueCommand.lastSeenCaption}
            min={0}
            max={100}
            step={TORQUE_STEP}
            format={(v) => writeQuantity(value("%", v), { decimals: 0 })}
            command={torqueStepCommand}
            unavailable={
              torqueCommand.commanded === null
                ? "The torque limit is not reported"
                : null
            }
          />
        </ControlLine>
        {/* An unread flag lights neither side rather than defaulting to off or unlocked. */}
        <ControlLine label="Motor">
          <CommandedPaddle
            command={motorCommand}
            state={selected.motorEngaged}
            name="Motor"
            unavailable={
              selected.motorEngaged === null
                ? "The motor state is not reported"
                : null
            }
            marking={flagsMarked}
            aria-label="Toggle Motor"
          />
        </ControlLine>
        <ControlLine label="Lock">
          <CommandedPaddle
            command={lockCommand}
            state={selected.locked}
            name="Lock"
            tone="warn"
            unavailable={
              selected.locked === null ? "The lock state is not reported" : null
            }
            marking={flagsMarked}
            aria-label="Toggle Lock"
          />
        </ControlLine>
        {/* The brake sends an absolute percentage set by the side pressed, so an unread brake lights neither side. */}
        <ControlLine label="Brake">
          <CommandedPaddle
            command={brakeCommand}
            state={
              selected.brakePercentage === null
                ? null
                : selected.brakePercentage > 0
            }
            name="Brake"
            tone="warn"
            unavailable={
              selected.brakePercentage === null
                ? "The brake is not reported"
                : null
            }
            marking={flagsMarked}
            aria-label="Toggle Brake"
          />
        </ControlLine>
        {/* Reverse stays available on an unread heading; only the heading it prints is withheld. */}
        <Button
          size="sm"
          aria-label={reverseLabel(selected.counterClockwise)}
          command={reverseCommand}
        >
          {directionText(selected.counterClockwise)}
        </Button>
      </ControlLineGroup>
    </Section>
  );
}
