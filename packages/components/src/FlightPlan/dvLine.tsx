import { tourTarget } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Band,
  Box,
  Cluster,
  Inline,
  Text,
  Tooltip,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";

/** The spread of a Δv figure over the predicted runs that reached a step. */
interface DvSpread {
  median: number;
  min: number;
  max: number;
}

/** The predicted Δv of one step: what the runs used since the step before, and what they had left when it began. */
export interface StepDv {
  dvUsed?: DvSpread;
  dvLeftAtStart?: DvSpread;
}

/**
 * Whether a step's card shows a Δv line: some predicted run spent Δv on it.
 * A step with no figure (no run reached it) and a step every run passed
 * through at zero both show none; a figure left at the start on its own does not qualify, since
 * a step that spends nothing leaves the total where the step before did.
 */
export const stepUsesDv = (runs: StepDv | undefined): runs is StepDv =>
  runs?.dvUsed !== undefined && runs.dvUsed.max > 0;

const dv = (m: number) => value("m/s", Math.max(0, m));

function DvPair({ name, children }: { name: string; children: ReactNode }) {
  return (
    <Tooltip text={name}>
      <Inline gap="related-compact" tabIndex={0} role="group" aria-label={name}>
        <Text size="xs">{children}</Text>
      </Inline>
    </Tooltip>
  );
}

/**
 * One row for a step's predicted Δv: the range the predicted runs used on the
 * step, then a slash and the Δv they had left when it began, right-aligned so the
 * remaining figures read down a column. Useful for showing the operator what
 * the step costs against what the craft has to spend. Used by the Flight Plan step
 * cards while planning. Each figure names itself in a tooltip, and a figure
 * with no value is left out.
 */
export function DvLine({ runs }: { runs: StepDv }) {
  const { dvUsed, dvLeftAtStart } = runs;
  return (
    <Box
      surface="raised"
      pad="chip-roomy"
      radius="regular"
      {...tourTarget("step-dv")}
    >
      <Cluster justify="end" gap="related">
        {dvUsed ? (
          <DvPair name="Expected Δv for this step">
            <span aria-hidden="true">Δ </span>
            <Band min={dv(dvUsed.min)} max={dv(dvUsed.max)} decimals={0} />
          </DvPair>
        ) : null}
        {dvLeftAtStart ? (
          <>
            <Text size="xs" level="faint" aria-hidden="true">
              /
            </Text>
            <DvPair name="Δv left at the start of this step">
              <Unit value={dv(dvLeftAtStart.median)} decimals={0} />
            </DvPair>
          </>
        ) : null}
      </Cluster>
    </Box>
  );
}
