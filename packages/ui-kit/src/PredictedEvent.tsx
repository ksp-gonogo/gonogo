import type { Tone, Value } from "@ksp-gonogo/sitrep-sdk";
import styled from "styled-components";
import { HeldFigure } from "./HeldMark";
import { TONE_TEXT } from "./tone";
import { Unit } from "./Unit";

/** The words the modelled mark on a predicted figure carries, spoken after it and shown on hover. */
export const PREDICTED = "predicted";

const PredictedEvent__Box = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--gap-tiny-content);
  min-width: 0;
`;

const PredictedEvent__Label = styled.div`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.1em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

/* The subject gives way first, so the time and the mark stay whole however narrow the row. */
const PredictedEvent__Value = styled.div<{ $tone: Tone }>`
  color: ${({ $tone }) => TONE_TEXT[$tone]};
  & > [data-held-host] {
    display: inline-flex;
    align-items: baseline;
    max-width: 100%;
  }
`;

const PredictedEvent__Subject = styled.span`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
`;

const PredictedEvent__When = styled.span`
  flex: none;
  white-space: pre;
`;

/**
 * The props of {@link PredictedEvent}.
 * Useful for showing the operator something the prediction says will happen
 * and when. Taken by {@link PredictedEvent}.
 *
 * @category Unit
 */
export interface PredictedEventProps {
  /** What is at risk, as the row's name ("Overheating risk"). */
  label: string;
  /** What the prediction is about, written first in the value ("Heat shield"). */
  subject: string;
  /** How long from now until the prediction has it happen. */
  in: Value<"s">;
  /** Colours the value by the state the event would put the craft in. Defaults to `neutral`. */
  tone?: Tone;
}

/**
 * Something the prediction says will happen to the craft, and how long until
 * it does: a label naming what is at risk, and a value of the subject and the
 * time ("Heat shield · 38s"), with the modelled triangle across the whole
 * value. Useful for telling the operator what the prediction expects next,
 * marked as the model's figure whether the craft is in contact or not. Used by
 * the thermal status widget for the next part predicted to overheat.
 *
 * A figure taken from a prediction's events or outcome is drawn with this, so
 * every such figure carries the same mark.
 *
 * @category Unit
 */
export function PredictedEvent({
  label,
  subject,
  in: until,
  tone = "neutral",
}: PredictedEventProps) {
  return (
    <PredictedEvent__Box>
      <PredictedEvent__Label>{label}</PredictedEvent__Label>
      <PredictedEvent__Value $tone={tone}>
        <HeldFigure kind="modelled" caption={PREDICTED} data-held-host="">
          <PredictedEvent__Subject>{subject}</PredictedEvent__Subject>
          <PredictedEvent__When>
            {" · "}
            <Unit value={until} />
          </PredictedEvent__When>
        </HeldFigure>
      </PredictedEvent__Value>
    </PredictedEvent__Box>
  );
}
