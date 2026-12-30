import type {
  BodyDefinition,
  ManeuverPlan,
  ManeuverSequence,
} from "@ksp-gonogo/core";
import {
  type CarriedCurrency,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Countdown,
  type ReckoningMarking,
  SectionTitle,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { Fragment } from "react";
import { AvailableRow } from "./AvailableRow";
import { ProjectedRows } from "./ProjectedRows";
import { Label, PreviewGrid, PreviewValue } from "./styles";
import { untilBurn } from "./untilBurn";

interface SequencePreviewProps {
  seq: ManeuverSequence;
  body: BodyDefinition | undefined;
  /** Vessel-total ΔV in m/s off the shared budget, `null` when there is no usable figure. */
  availableDeltaV: number | null;
  availableMarking?: ReckoningMarking | null;
  feasible: boolean | null;
  currentUT: Value<"ut"> | undefined;
  /** The mark the plan inherits from the orbit it was computed from. */
  marking: ReckoningMarking | null;
  /** The currency of the orbit the plan was computed from, dating the burn countdowns. */
  from?: readonly CarriedCurrency[];
}

export function SequencePreview({
  seq,
  body,
  availableDeltaV,
  availableMarking,
  feasible,
  currentUT,
  marking,
  from,
}: SequencePreviewProps) {
  return (
    <>
      <PreviewGrid>
        <Label>Total ΔV</Label>
        <PreviewValue>
          <Unit
            value={value("m/s", seq.totalDeltaV)}
            marked={marking}
            decimals={1}
          />
        </PreviewValue>

        <AvailableRow
          availableDeltaV={availableDeltaV}
          availableMarking={availableMarking}
          feasible={feasible}
        />
      </PreviewGrid>

      {seq.burns.map((burn, index) => {
        const orbit = orbitAfter(seq, index);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a burn's place in the sequence is what it is
          <Fragment key={index}>
            <SectionTitle as="h4">Burn {index + 1}</SectionTitle>
            <PreviewGrid>
              <Label>ΔV</Label>
              <PreviewValue>
                <Unit
                  value={value("m/s", burn.requiredDeltaV)}
                  marked={marking}
                  decimals={1}
                />{" "}
                {directionOf(burn)}
              </PreviewValue>
              <Label>Burn in</Label>
              <PreviewValue>
                <Countdown value={untilBurn(burn.ut, currentUT, from)} />
              </PreviewValue>
              <ProjectedRows
                projected={orbit.projected}
                body={body}
                marking={marking}
                prefix={orbit.prefix}
              />
            </PreviewGrid>
          </Fragment>
        );
      })}
    </>
  );
}

/** The orbit shown beside a burn: the sequence ends with the raise onto its transfer orbit and the burn onto its final one, and any burn before those only turns the plane. */
function orbitAfter(seq: ManeuverSequence, index: number) {
  if (index === seq.burns.length - 1) {
    return { prefix: "Final", projected: seq.finalProjected };
  }
  if (index === seq.burns.length - 2) {
    return { prefix: "Transfer", projected: seq.transferEllipse };
  }
  return { prefix: "New", projected: seq.burns[index].projected };
}

/** Which way a burn pushes: its ΔV is shown as a size, so the direction is the word. */
function directionOf({ prograde, normal }: ManeuverPlan): string {
  if (Math.abs(normal) > Math.abs(prograde)) {
    return normal < 0 ? "antinormal" : "normal";
  }
  return prograde < 0 ? "retrograde" : "prograde";
}
