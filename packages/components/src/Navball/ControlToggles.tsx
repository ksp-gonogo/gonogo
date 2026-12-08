import {
  type BoundControlCommand,
  type CommandControlState,
  CommandedPaddle,
  ControlLine,
  ControlLineGroup,
  Notice,
} from "@ksp-gonogo/ui-kit";

/** One arm's switch: the control that holds its state and the commands its "ON" and "OFF" sides send. */
interface ArmSwitch {
  control: CommandControlState;
  sides: {
    // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
    on: BoundControlCommand<any, any>;
    // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
    off: BoundControlCommand<any, any>;
  };
}

interface ControlTogglesProps {
  disabled: boolean;
  /** The SAS, RCS and precision switches, from `useSasControls`. */
  sas: ArmSwitch;
  /** The SAS switch's name, carrying the active mode while SAS is on. */
  sasCaption: string;
  rcs: ArmSwitch;
  /** Absent until a precision reading lands: a switch with neither side lit would read as unknown, so there is none until then. */
  precision: ArmSwitch | null;
  /** Why SAS is likely to refuse being turned on, or null when it is not; the switch says so and still sends. */
  sasUnavailableReason: string | null;
}

/**
 * SAS, RCS and precision control switches, on every tile wide enough, not only
 * in control mode. The SAS switch's name carries the active mode, since on a
 * tile too small for the mode grid it is the only place the mode appears.
 */
export function ControlToggles({
  disabled,
  sas,
  sasCaption,
  rcs,
  precision,
  sasUnavailableReason,
}: ControlTogglesProps) {
  return (
    <>
      {disabled && <Notice>Vessel not controllable.</Notice>}
      <ControlLineGroup>
        <Arm caption={sasCaption} name="SAS" arm={sas} />
        <Arm caption="RCS" name="RCS" arm={rcs} />
        {precision && (
          <Arm caption="PRECISION" name="precision control" arm={precision} />
        )}
      </ControlLineGroup>
      {sasUnavailableReason && <Notice>{sasUnavailableReason}</Notice>}
    </>
  );
}

function Arm({
  caption,
  name,
  arm,
}: Readonly<{ caption: string; name: string; arm: ArmSwitch }>) {
  return (
    <ControlLine label={caption}>
      <CommandedPaddle
        control={arm.control}
        on={arm.sides.on}
        off={arm.sides.off}
        aria-label={`Toggle ${name}`}
      />
    </ControlLine>
  );
}
