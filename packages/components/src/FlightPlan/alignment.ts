import type { Balance } from "@ksp-gonogo/core";
import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

/** Metres under which a centre sits at another, and a thrust line runs through the mass. */
const AT = 0.05;

/** One line of the alignment state: what it is about, how it reads, and a badge word for whether it is right. */
export interface AlignmentLine {
  id: "lift" | "thrust";
  label: string;
  reading: string;
  badge?: { label: string; tone: Tone };
}

const metres = (m: number) =>
  writeQuantity(value("m", Math.abs(m)), { decimals: 1 });

/**
 * How the craft's centres of lift and thrust sit against its centre of mass:
 * the lift behind the mass is stable and ahead of it is not, and the thrust
 * either runs through the mass or turns the craft by the figure given.
 */
export function alignmentOf(balance: Balance): AlignmentLine[] {
  const lines: AlignmentLine[] = [];
  const behind = balance.liftBehind;
  if (behind !== undefined) {
    lines.push(
      Math.abs(behind) < AT
        ? {
            id: "lift",
            label: "Lift",
            reading: "at mass",
            badge: { label: "Neutral", tone: "caution" },
          }
        : behind > 0
          ? {
              id: "lift",
              label: "Lift",
              reading: `${metres(behind)} behind mass`,
              badge: { label: "Stable", tone: "go" },
            }
          : {
              id: "lift",
              label: "Lift",
              reading: `${metres(behind)} ahead of mass`,
              badge: { label: "Unstable", tone: "nogo" },
            },
    );
  }
  const off = balance.thrustOffset;
  if (off !== undefined) {
    const turn = balance.thrustMoment;
    lines.push(
      off < AT
        ? {
            id: "thrust",
            label: "Thrust",
            reading: "through mass",
            badge: { label: "Level", tone: "go" },
          }
        : {
            id: "thrust",
            label: "Thrust",
            reading:
              turn === undefined
                ? `${metres(off)} off mass`
                : `${metres(off)} off mass, ${turn > 0 ? "nose up" : "nose down"} ${writeQuantity(value("N·m", Math.abs(turn) * 1_000), { decimals: 0 })}`,
            badge: { label: "Off line", tone: "caution" },
          },
    );
  }
  return lines;
}
