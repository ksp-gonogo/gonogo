import { type ValueCommand, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Cluster,
  CommandedPaddle,
  ControlLine,
  ControlLineGroup,
  Panel,
  type ReckoningMarking,
  Section,
  SelectableRow,
  Stack,
  Stepper,
  Text,
  Unit,
  type UnitValue,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import {
  positionDecimals,
  type ServoInfo,
  TARGET_STEP,
  unitFor,
} from "./servos";

type PositionReading = UnitValue<"°" | "m">;

export interface PositionReadings {
  current: PositionReading;
  target: PositionReading;
}

export interface RoboticsConsoleViewProps {
  servos: ServoInfo[];
  selected: ServoInfo;
  /** The selected joint's target as commanded, expected at the craft now, and last seen while the readings are held. */
  targetCommand: {
    commanded: number | null;
    expected: number | null;
    lastSeen: number | null;
    lastSeenCaption?: string;
  };
  /** The field readings a servo's drawn positions come from. */
  positionReadings: (s: ServoInfo) => PositionReadings;
  /** The held marking of the servo list while it has stopped arriving; the flags are the toggles' words, so the toggles carry it. */
  flagsMarked: ReckoningMarking | null;
  /** Grid rows; below six only the readout and target stepper fit. */
  rows: number;
  /** Grid columns; a wide, short tile puts the controls beside the readout and joint list. */
  cols: number;
  onSelect: (partId: string) => void;
  /** The command the stepper sends, given the position stepped to. */
  stepCommand: ValueCommand<number, unknown, unknown>;
  /** The command the motor control sends, given true to engage the motor. */
  motorCommand: ValueCommand<boolean, unknown, unknown>;
  /** The command the lock control sends, given true to lock the joint. */
  lockCommand: ValueCommand<boolean, unknown, unknown>;
}

/** One of a joint's positions for the list; a withheld figure is "unknown" rather than a drawn zero. */
function ServoPosition({
  servo,
  of,
  readings,
}: {
  servo: ServoInfo;
  of: "current" | "target";
  readings: PositionReadings;
}) {
  if (servo[of] === null) return "unknown";
  return <Unit value={readings[of]} decimals={positionDecimals(servo.type)} />;
}

function ListSuffix({ servo }: { servo: ServoInfo }) {
  if (servo.locked === true) return " · locked";
  if (servo.atTarget === true) {
    return (
      <>
        {" · "}
        <span role="img" aria-label="at target">
          ✓
        </span>
      </>
    );
  }
  return null;
}

export function RoboticsConsoleView({
  servos,
  selected,
  positionReadings,
  flagsMarked,
  targetCommand,
  rows,
  cols,
  onSelect,
  stepCommand,
  motorCommand,
  lockCommand,
}: RoboticsConsoleViewProps) {
  const decimals = positionDecimals(selected.type);
  const readings = positionReadings(selected);
  const showToggles = rows >= 6;
  const showServoList = servos.length > 1 && rows >= 6;
  // Stacked, a wide tile this short puts the lock control under the scroll fade and the joint list below it.
  const sideBySide = cols >= 8 && showToggles && rows < 8;

  const readout = (
    <Cluster justify="start" align="baseline" wrap>
      {selected.current === null ? (
        <Text size="lg" weight="semibold" level="muted" role="status">
          Position unknown
        </Text>
      ) : (
        <Text size="lg" weight="semibold">
          <Unit value={readings.current} decimals={decimals} />
        </Text>
      )}
      <Text level="muted" aria-hidden="true">
        →
      </Text>
      {selected.target === null ? (
        <Text level="muted" size="lg" role="status">
          Target unknown
        </Text>
      ) : (
        <Text level="muted" size="lg">
          <Unit value={readings.target} decimals={decimals} />
        </Text>
      )}
      {showToggles && selected.atTarget !== null && (
        <Badge tone={selected.atTarget ? "go" : undefined} role="status">
          {selected.atTarget ? "AT TARGET" : "MOVING"}
        </Badge>
      )}
    </Cluster>
  );
  const controls = (
    <ControlLineGroup>
      {/* Relative to the target, so an unread target disables it. */}
      <ControlLine label="Target">
        <Stepper
          label="target"
          unknown="unknown"
          value={targetCommand.commanded}
          expected={targetCommand.expected}
          lastSeen={targetCommand.lastSeen}
          lastSeenCaption={targetCommand.lastSeenCaption}
          step={TARGET_STEP[selected.type]}
          format={(v) =>
            writeQuantity(value(unitFor(selected.type), v), { decimals })
          }
          command={stepCommand}
          unavailable={
            targetCommand.commanded === null
              ? "The target is not reported"
              : null
          }
        />
      </ControlLine>

      {/* An unread flag lights neither side rather than defaulting to off or unlocked. */}
      {showToggles && (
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
            advise={
              selected.motorized === false ? "this part has no motor" : null
            }
            marking={flagsMarked}
            aria-label="Toggle Motor"
          />
        </ControlLine>
      )}
      {showToggles && (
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
      )}
    </ControlLineGroup>
  );
  const joints = servos.map((s) => (
    <SelectableRow
      key={s.partId}
      selected={s.partId === selected.partId}
      onClick={() => onSelect(s.partId)}
    >
      <span>{s.name}</span>
      <span>
        {s.type} ·{" "}
        <ServoPosition servo={s} of="current" readings={positionReadings(s)} />
        /
        <ServoPosition servo={s} of="target" readings={positionReadings(s)} />
        <ListSuffix servo={s} />
      </span>
    </SelectableRow>
  ));

  return (
    <Panel
      panelTitle="ROBOTICS"
      sections={
        sideBySide
          ? [
              /* One row by hand: the section grid stacks two sections at this width. */
              <Section key="wide" full>
                <Cluster
                  justify="start"
                  align="start"
                  gap="related-comfortable"
                >
                  {/* A set width: the control lines size to their container, so would otherwise have none. */}
                  <div style={{ flex: "0 0 12rem" }}>{controls}</div>
                  {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would draw a border round the joint list */}
                  <Stack
                    style={{ flex: "1 1 0", minWidth: 0 }}
                    gap="related-dense"
                    role="group"
                    aria-label="Robotic joints"
                  >
                    {readout}
                    {showServoList && joints}
                  </Stack>
                </Cluster>
              </Section>,
            ]
          : [
              <Section key="readout" full>
                {readout}
              </Section>,
              <Section key="target" gap="related-dense">
                {controls}
              </Section>,
              showServoList && (
                <Section
                  key="joints"
                  gap="related-dense"
                  aria-label="Robotic joints"
                >
                  {joints}
                </Section>
              ),
            ]
      }
    />
  );
}
