import { Tooltip } from "@ksp-gonogo/ui-kit";
import type { CSSProperties, ReactNode } from "react";

// Plain elements rather than ui-kit Value: its tones have no slot for ap/pe/alert, and the sizes are off-scale on purpose.

export function OrbitLabel({
  children,
  tight,
}: {
  children: ReactNode;
  tight: boolean;
}) {
  return (
    <span
      style={{
        // Lines the figures up down the column, whichever label is longest.
        minWidth: tight ? "2.2em" : undefined,
        fontSize: "var(--font-size-caption)",
        color: "var(--color-text-faint)",
        letterSpacing: "calc(0.08em * var(--tracking-scale))",
        textTransform: "uppercase",
      }}
    >
      {children}
    </span>
  );
}

/**
 * Stands in for a quantity that does not exist in the operator's view frame.
 * Words, not the null dash: the dash means "absent on this trajectory", this is a fact about the frame they can change.
 */
export function FrameCaveat({
  children,
  title,
}: {
  children: ReactNode;
  title?: string;
}) {
  return (
    <Tooltip text={title} focusable>
      <span
        style={{
          fontSize: "var(--font-size-compact)",
          color: "var(--color-text-faint)",
          fontStyle: "italic",
        }}
      >
        {children}
      </span>
    </Tooltip>
  );
}

export type OrbitAccent = "ap" | "pe" | "alert";

const ACCENT_COLOR: Record<OrbitAccent, string> = {
  ap: "var(--color-apoapsis-mark)",
  pe: "var(--color-periapsis-mark)",
  alert: "var(--color-nogo-mark)",
};

/** The smaller tiers of the value ladder, or undefined at the base size. */
function smallerTierFontSize(
  tight: boolean,
  narrow: boolean,
): string | undefined {
  if (tight) return "var(--font-size-caption)";
  // A literal 12px for the same reason as the base 13px.
  if (narrow) return "12px";
  return undefined;
}

export function OrbitValue({
  accent,
  tight,
  narrow,
  children,
}: {
  accent?: OrbitAccent;
  tight: boolean;
  narrow: boolean;
  children: ReactNode;
}) {
  const style: CSSProperties = {
    // Off-scale on purpose: a 13/12/10 ladder, and --font-size-sm would merge the base and narrow tiers.
    fontSize: smallerTierFontSize(tight, narrow) ?? "13px",
    color: accent ? ACCENT_COLOR[accent] : "var(--color-text-primary)",
    letterSpacing: "calc(0.03em * var(--tracking-scale))",
    whiteSpace: "nowrap",
    // A tight tile stacks the pair once the figure's own width stops fitting, so that width has to count.
    minWidth: tight ? undefined : 0,
  };
  return <span style={style}>{children}</span>;
}
