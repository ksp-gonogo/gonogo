import type { HeldGrade } from "@ksp-gonogo/sitrep-sdk";
import type { CSSProperties, ReactNode } from "react";
import { HeldFigure } from "./HeldMark";
import {
  ObjectiveGlyph,
  type ObjectiveGlyphState,
  objectiveGlyphWords,
} from "./ObjectiveGlyph";
import { heldWord } from "./status/streamStatusWord";
import { VisuallyHidden } from "./VisuallyHidden";

/**
 * Props for {@link ObjectiveRow}. Useful for listing one objective the way the
 * Objectives widget does. Taken by {@link ObjectiveRow}.
 *
 * @category Display
 */
export interface ObjectiveRowProps {
  /** Where the objective stands, drawn as its {@link ObjectiveGlyph} and given to a screen reader in words. */
  state: ObjectiveGlyphState;
  /** Marks an objective that is still open as expected to fail, drawn as the mark's solid no-go circle and worded for a screen reader as "expected to fail". Not expected to fail when omitted. */
  expectedToFail?: boolean;
  /** What the objective asks for. It is dimmed while the objective is pending. */
  title: string;
  /** Marks the objective as one that need not be met, with "(optional)" after its title. */
  optional?: boolean;
  /** How deeply the objective is nested under another, in steps of an indent. None when omitted. */
  depth?: number;
  /** A caption under the title, such as the contract or mission the objective belongs to. */
  source?: ReactNode;
  /** The author's longer words for the objective, under the caption. */
  description?: string;
  /** The grade the objective's reading is held at, drawn as the held square over the mark. Not held when omitted. */
  held?: HeldGrade;
  /** What sits before the mark, such as a {@link Tag}. */
  lead?: ReactNode;
  /** What sits at the end of the row, after the title: a value, or a control. */
  trailing?: ReactNode;
  /** The element drawn. `li` inside a list, which is the default, or `div` for a row on its own. */
  as?: "li" | "div";
}

/**
 * One objective as a row: the round mark of its state, its title with an
 * optional caption and description beneath, and whatever the caller puts at
 * either end. Useful for listing objectives from any source in one look.
 * Used by the Objectives widget, and by the Flight Plan's step card for the
 * objective a step was added for.
 *
 * @category Display
 */
export function ObjectiveRow({
  state,
  expectedToFail,
  title,
  optional,
  depth,
  source,
  description,
  held,
  lead,
  trailing,
  as: Element = "li",
}: ObjectiveRowProps) {
  const mark = <ObjectiveGlyph state={state} expectedToFail={expectedToFail} />;
  return (
    <Element style={depth ? { ...ITEM, marginLeft: `${depth * 1.5}ch` } : ITEM}>
      {lead}
      {held === undefined ? (
        mark
      ) : (
        <HeldFigure caption={heldWord(held)}>{mark}</HeldFigure>
      )}
      <div style={TEXT}>
        <span
          style={
            state === "pending"
              ? { ...TITLE, color: "var(--color-text-muted)" }
              : TITLE
          }
        >
          {title}
          {optional && <span style={OPTIONAL}> (optional)</span>}
        </span>
        {source !== undefined && <span style={SOURCED}>{source}</span>}
        {description && <span style={DESC}>{description}</span>}
      </div>
      <VisuallyHidden>
        {objectiveGlyphWords(state, expectedToFail)}
      </VisuallyHidden>
      {trailing}
    </Element>
  );
}

const ITEM: CSSProperties = {
  display: "flex",
  gap: "var(--gap-related)",
  alignItems: "baseline",
};

const TEXT: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-line)",
  minWidth: 0,
  flex: "1 1 auto",
};

const TITLE: CSSProperties = { fontSize: "var(--font-size-value)" };

const OPTIONAL: CSSProperties = {
  color: "var(--color-text-muted)",
  fontStyle: "italic",
};

const SOURCED: CSSProperties = {
  fontSize: "var(--font-size-caption)",
  color: "var(--color-text-muted)",
  letterSpacing: "calc(0.03em * var(--tracking-scale))",
};

const DESC: CSSProperties = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-muted)",
};
