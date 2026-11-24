import type { CSSProperties } from "react";

/**
 * Where an objective stands, as {@link ObjectiveGlyph} draws it: not yet
 * reached, being worked on, reached, or failed. Taken by
 * {@link ObjectiveGlyph}.
 *
 * @category Display
 */
export type ObjectiveGlyphState = "pending" | "active" | "reached" | "failed";

const GLYPH: Record<ObjectiveGlyphState, string> = {
  pending: "○",
  active: "◐",
  reached: "●",
  failed: "✕",
};

const COLOR: Record<ObjectiveGlyphState, string> = {
  pending: "var(--color-text-muted)",
  active: "var(--color-go-text)",
  reached: "var(--color-go-text)",
  failed: "var(--color-nogo-text)",
};

const STYLE: CSSProperties = { fontSize: "var(--font-size-xs)" };

/** The words that stand in for the mark, for a screen reader: the state, or what the mark says of an objective expected to fail. */
export function objectiveGlyphWords(
  state: ObjectiveGlyphState,
  expectedToFail?: boolean,
): string {
  return expectedToFail && (state === "pending" || state === "active")
    ? "expected to fail"
    : state;
}

/**
 * The small round mark that says where an objective stands: an empty circle
 * for one not yet reached, a half circle for one under way, a filled circle for
 * one reached and a cross for one failed. It is decorative, so the objective's
 * state is also given to a screen reader in words beside it. For an objective
 * that is still open but is expected to fail, `expectedToFail` draws a solid
 * circle in the strong no-go colour in place of the open mark; it changes nothing for
 * an objective already reached or failed. Useful for showing
 * the operator, at a glance down a list, which objectives are done. Used by the
 * Objectives widget and by the Flight Plan's tick box for a manual step.
 *
 * @category Display
 */
export function ObjectiveGlyph({
  state,
  expectedToFail,
}: {
  state: ObjectiveGlyphState;
  expectedToFail?: boolean;
}) {
  const failing = expectedToFail && (state === "pending" || state === "active");
  return (
    <span
      style={{
        ...STYLE,
        color: failing ? "var(--color-nogo-mark)" : COLOR[state],
      }}
      aria-hidden="true"
    >
      {failing ? "●" : GLYPH[state]}
    </span>
  );
}
