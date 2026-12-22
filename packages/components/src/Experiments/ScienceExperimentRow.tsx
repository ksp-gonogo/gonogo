import { AugmentSlot } from "@ksp-gonogo/core";
import type { HeldGrade } from "@ksp-gonogo/sitrep-client";
import type { CommandReply, ScienceTransmission } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  Card,
  type CommandButtonHandle,
  CommandedPaddle,
  HeldFigure,
  heldMarking,
  heldWord,
  Inline,
  Stack,
  Tag,
  Text,
  Tooltip,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useState } from "react";
import type { TitledInstrument } from "./instrument";

/** What each badge and tag on an instrument row means, shown on hover and focus. */
const BADGE_MEANING = {
  data: "Holds science data that has not been transmitted or recovered",
  deployed: "The experiment has been run on this instrument",
  oneShot: "Can run once only",
  oneShotResettable: "Can run once only until it is reset",
  oneShotFinal: "Can run once only, and cannot be reset",
  inoperable: "Cannot be run in its current state, so it offers no controls",
  running: "Switched on and generating science",
  waiting: "Switched on, but not generating science right now",
  stopped: "Switched off",
} as const;

function runMeaning(instrument: TitledInstrument): string | undefined {
  if (instrument.running === undefined) return undefined;
  if (!instrument.running) return BADGE_MEANING.stopped;
  return instrument.producing === false
    ? BADGE_MEANING.waiting
    : BADGE_MEANING.running;
}

export interface ScienceExperimentRowProps {
  /** The instrument this row renders. */
  instrument: TitledInstrument;
  /** The deploy command. Omit for a read-only listing: the control is then not rendered at all, never rendered inert. */
  deployCmd?: CommandButtonHandle;
  /** The start command for a continuous instrument. Omit for a read-only listing. */
  startCmd?: CommandButtonHandle<CommandReply<"science.experiment.start">>;
  /** The stop command for a continuous instrument. Omit for a read-only listing. */
  stopCmd?: CommandButtonHandle<CommandReply<"science.experiment.stop">>;
  /** The transmit command. Omit for a read-only listing. */
  transmitCmd?: CommandButtonHandle<
    CommandReply<"science.experiment.transmit">
  >;
  /** Receives the transmission a confirmed Transmit started, when the backend said what it sent. */
  onTransmitted?: (transmission: ScienceTransmission) => void;
  /**
   * The grade of the instrument list when it is held, undefined while it is
   * current. It marks the row; the controls stay live, because each command
   * refuses an instrument no longer in the state it needs.
   */
  heldGrade?: HeldGrade;
  /** True where the row sits under its part's heading: the card is then titled by its experiment and does not repeat the part. */
  underPart?: boolean;
  /** Draws the `experiments.instrument` augment slot inside the card, after the facts line. */
  augmented?: boolean;
}

/** The experiment a card is for, by its title where the wire has one. */
function experimentName(instrument: TitledInstrument): string {
  return instrument.expTitle || instrument.expId || "Unknown experiment";
}

/** The experiment and the part it is on, so two experiments of one part read apart on the delay rail. */
function experimentOnPart(instrument: TitledInstrument): string {
  return `${experimentName(instrument)} on ${instrument.partTitle}`;
}

/** Holds a badge's height, so a row of badges never sits tighter than one control. */
const BADGE_SLOT = {
  minHeight: "var(--control-height)",
  alignItems: "center",
} as const;

/**
 * Holds the controls' height whether or not this instrument offers any, so every
 * row is the same height and Start becoming Stop (or Deploy becoming Transmit)
 * moves nothing. Right-aligned, and free to wrap inside the row on a narrow tile.
 */
const ACTION_SLOT = {
  minHeight: "var(--control-height)",
  justifyContent: "flex-end",
  maxWidth: "100%",
  minWidth: 0,
} as const;

const PAIRED_ACTION = { flexGrow: 1 } as const;

/**
 * A single science-instrument card: the part's name, its state badges when it
 * has any, a data line (the experiment and whether it holds data) and the
 * Deploy/Transmit controls, or Start/Stop for a continuous instrument. Reads no telemetry, so the same row draws a stock
 * instrument and a contributed one.
 */
export function ScienceExperimentRow({
  instrument,
  deployCmd,
  startCmd,
  stopCmd,
  transmitCmd,
  onTransmitted,
  heldGrade,
  underPart,
  augmented,
}: Readonly<ScienceExperimentRowProps>) {
  const continuous = instrument.continuous === true;
  // The reply to one press that found the instrument already where it was sent; it holds only while the reading agrees.
  const [unchanged, setUnchanged] = useState<{
    text: string;
    whileRunning: boolean;
  } | null>(null);
  // The game's reason for the last Deploy it refused, which the button's own wording ("Refused") leaves out.
  const [deployRefusal, setDeployRefusal] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the instrument's state moving on is the trigger
  useEffect(
    () => setDeployRefusal(null),
    [instrument.hasData, instrument.deployed],
  );
  const noteIfUnchanged =
    (started: boolean) => (reply: CommandReply<"science.experiment.start">) => {
      if (reply?.payload?.changed === false)
        setUnchanged({
          text: started ? "Already running" : "Already stopped",
          whileRunning: started,
        });
    };
  const showsSwitch =
    continuous && !instrument.inoperable && startCmd && stopCmd;
  const showsDeploy =
    !continuous &&
    !instrument.inoperable &&
    (!instrument.deployed || instrument.rerunnable) &&
    Boolean(deployCmd);
  const showsTransmit =
    !continuous &&
    !instrument.inoperable &&
    instrument.hasData &&
    Boolean(transmitCmd);
  /* Deploy and Transmit grow to share the slot, so when the row is too narrow for both on one line they stack as two equal bars rather than two different widths offset from each other. */
  const pairStyle = showsDeploy && showsTransmit ? PAIRED_ACTION : undefined;
  const actions = (
    <Inline wrap style={ACTION_SLOT}>
      {showsSwitch && (
        <CommandedPaddle
          on={startCmd.with(
            { partId: instrument.partId, experimentId: instrument.expId },
            {
              label: `Start ${experimentName(instrument)}`,
              onConfirmed: noteIfUnchanged(true),
            },
          )}
          off={stopCmd.with(
            { partId: instrument.partId, experimentId: instrument.expId },
            {
              label: `Stop ${experimentName(instrument)}`,
              onConfirmed: noteIfUnchanged(false),
            },
          )}
          state={instrument.running}
          name={experimentOnPart(instrument)}
          onWord="Running"
          offWord="Stopped"
          marking={heldMarking(heldGrade)}
          tone={instrument.producing === false ? "warn" : "go"}
          tip={runMeaning(instrument)}
          aria-label={`Run ${experimentOnPart(instrument)}`}
        />
      )}
      {!continuous &&
        !instrument.inoperable &&
        (!instrument.deployed || instrument.rerunnable) &&
        deployCmd && (
          <Button
            command={deployCmd.with(
              { partId: instrument.partId, experimentId: instrument.expId },
              {
                label: `Deploy ${experimentOnPart(instrument)}`,
                before: () => setDeployRefusal(null),
                onRefused: setDeployRefusal,
              },
            )}
            variant="ghost"
            size="sm"
            style={pairStyle}
          >
            Deploy
          </Button>
        )}
      {!continuous &&
        !instrument.inoperable &&
        instrument.hasData &&
        transmitCmd && (
          <Button
            command={transmitCmd.with(
              { partId: instrument.partId, experimentId: instrument.expId },
              {
                label: `Transmit ${experimentOnPart(instrument)}`,
                onConfirmed: (reply) => {
                  if (reply?.payload) onTransmitted?.(reply.payload);
                },
              },
            )}
            variant="ghost"
            size="sm"
            style={pairStyle}
            confirmLabel="Confirm transmit"
          >
            Transmit
          </Button>
        )}
    </Inline>
  );
  // A held badge's hover names the grade, beside what the badge means.
  const said = (meaning: string): string =>
    heldGrade === undefined ? meaning : `${meaning}. ${heldWord(heldGrade)}`;
  // Running or stopped is the switch's own lit side; waiting is more than the switch says.
  const showsRunBadge =
    continuous &&
    typeof instrument.running === "boolean" &&
    (!showsSwitch || (instrument.running && instrument.producing === false));
  // The row's badges carry its held state; a row that draws none carries it on its data line instead.
  const hasBadge =
    instrument.hasData ||
    showsRunBadge ||
    (!continuous && instrument.deployed) ||
    instrument.inoperable;
  const badges = hasBadge ? (
    <Inline wrap style={BADGE_SLOT} data-badges="">
      {instrument.hasData && (
        <Tooltip text={said(BADGE_MEANING.data)}>
          <Badge held={heldGrade} tone="go">
            DATA
          </Badge>
        </Tooltip>
      )}
      {showsRunBadge && instrument.running === true && (
        <Tooltip text={said(runMeaning(instrument) ?? BADGE_MEANING.running)}>
          <Badge
            held={heldGrade}
            tone={instrument.producing === false ? "caution" : "go"}
          >
            {instrument.producing === false ? "WAITING" : "RUNNING"}
          </Badge>
        </Tooltip>
      )}
      {showsRunBadge && instrument.running === false && (
        <Tooltip text={said(BADGE_MEANING.stopped)}>
          <Badge held={heldGrade}>STOPPED</Badge>
        </Tooltip>
      )}
      {!continuous && instrument.deployed && (
        <Tooltip text={said(BADGE_MEANING.deployed)}>
          <Badge held={heldGrade}>DEPLOYED</Badge>
        </Tooltip>
      )}
      {/* An experiment whose reusability is unknown is not one-shot, and a continuous one is not run once. */}
      {!continuous &&
        !instrument.rerunnable &&
        instrument.rerunnableKnown !== false && (
          <Tooltip
            text={
              instrument.resettable === true
                ? BADGE_MEANING.oneShotResettable
                : instrument.resettable === false
                  ? BADGE_MEANING.oneShotFinal
                  : BADGE_MEANING.oneShot
            }
          >
            <Tag label="ONE-SHOT" />
          </Tooltip>
        )}
      {instrument.inoperable && (
        <Tooltip text={said(BADGE_MEANING.inoperable)}>
          <Badge held={heldGrade} tone="nogo">
            INOPERABLE
          </Badge>
        </Tooltip>
      )}
    </Inline>
  ) : undefined;
  return (
    <Card
      as="li"
      title={underPart ? experimentName(instrument) : instrument.partTitle}
      titleRight={actions}
      tone={
        instrument.inoperable ? "nogo" : instrument.hasData ? "go" : undefined
      }
    >
      <Stack gap="related-dense">
        {badges}
        <Text level="muted" size="xs">
          {!underPart && experimentName(instrument)}
          {instrument.dataKnown !== false && (
            <DataState
              text={`${underPart ? "" : " · "}${dataText(instrument)}`}
              held={hasBadge ? undefined : heldGrade}
            />
          )}
          {instrument.collected !== undefined && (
            <>
              {instrument.dataKnown !== false || !underPart ? " · " : ""}
              <Unit value={instrument.collected} decimals={0} /> collected
            </>
          )}
        </Text>
        {augmented && (
          <AugmentSlot name="experiments.instrument" props={{ instrument }} />
        )}
        {continuous && instrument.running === true && instrument.runIssue && (
          <Text level="muted" size="xs">
            {instrument.runIssue}
          </Text>
        )}
        {/* The button's own live region announces the refusal, so this line is for sight only. */}
        {deployRefusal !== null && (
          <Text level="muted" size="xs">
            {deployRefusal}
          </Text>
        )}
        <Text level="muted" size="xs" role="status" aria-live="polite">
          {unchanged !== null && unchanged.whileRunning === instrument.running
            ? unchanged.text
            : null}
        </Text>
      </Stack>
    </Card>
  );
}

/** What the row says about stored data; an instrument holding data also says whether a kerbal on EVA can collect it. */
function dataText(instrument: TitledInstrument): string {
  if (!instrument.hasData) return "No data";
  return instrument.evaCollectable === true
    ? "Holds data · EVA collectable"
    : "Holds data";
}

/** The row's data line, marked as a held figure where the row has no badge to carry its held state. */
function DataState({
  text,
  held,
}: Readonly<{ text: string; held: HeldGrade | undefined }>) {
  if (held === undefined) return <>{text}</>;
  return <HeldFigure caption={heldWord(held)}>{text}</HeldFigure>;
}
