import { ScrollArea } from "@ksp-gonogo/ui-kit";
import type { CSSProperties } from "react";
// SectionsScroll styles ScrollArea's inner element, which no prop reaches.
// biome-ignore lint/style/noRestrictedImports: a ScrollArea-internals selector, which neither an inline style nor a primitive can express
import styled from "styled-components";
import type { NetTone } from "./flow";

/**
 * The picker's style for its longest option, in characters. The font is monospaced, so the width in `ch` is the same on every machine, which keeps the header's aside from fitting beside the title on one machine and not on another, and the whole name reads.
 */
export const resourceSelectStyle = (longest: number): CSSProperties => ({
  width: `${Math.max(longest, MOST_SHORT_NAME) + SELECT_CHROME_CH}ch`,
  maxWidth: "100%",
  textOverflow: "ellipsis",
  fontSize: "var(--font-size-value)",
  padding: "var(--inset-control)",
});

/** Characters the picker is never narrower than, so a short list of short names does not shrink it to a sliver. */
const MOST_SHORT_NAME = 8;

/** Characters of room the picker's padding and arrow take beside its text. */
const SELECT_CHROME_CH = 5;

export const TOTALS: CSSProperties = {
  display: "grid",
  // 64px fits all four cells on one row at 6x8.
  gridTemplateColumns: "repeat(auto-fit, minmax(64px, 1fr))",
  gap: "var(--gap-related)",
  marginTop: "var(--gap-related-comfortable)",
  marginBottom: "var(--gap-related-comfortable)",
};

export const TOTALS_CELL: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-related)",
  padding: "var(--inset-surface)",
  background: "var(--color-surface-panel)",
  border: "var(--border-width-hairline) solid var(--color-border-subtle)",
  borderRadius: "var(--radius-regular)",
};

export const MEASURED_CELL: CSSProperties = {
  border: "var(--border-width-hairline) dashed var(--color-warn-mark)",
};

// On the NET cell's tinted background text-faint fails 4.5:1, so its label takes the tone's foreground (NET_LABEL_COLOUR).
export const CELL_LABEL: CSSProperties = {
  fontSize: "var(--font-size-caption)",
  letterSpacing: "calc(0.12em * var(--tracking-scale))",
  textTransform: "uppercase",
  color: "var(--color-text-faint)",
};

export const CELL_VALUE: CSSProperties = {
  fontWeight: "var(--font-weight-bold)",
  whiteSpace: "nowrap",
};

/** The NET figure may wrap between the number and its unit, so a narrow cell shows the unit on a second line rather than letting it run past the cell. */
export const NET_VALUE: CSSProperties = {
  fontWeight: "var(--font-weight-bold)",
  whiteSpace: "normal",
  lineHeight: "var(--line-height-tight)",
};

export const NO_BREAK: CSSProperties = { whiteSpace: "nowrap" };

// Inline-block, so two wrapped halves stack as boxes and the tight line height cannot pull one onto the other.
export const STORED_PART: CSSProperties = {
  display: "inline-block",
  whiteSpace: "nowrap",
};

// An "amount / max" pair may wrap inside its narrow cell; NO_BREAK on each half keeps the separator with the maximum.
export const STORED_VALUE: CSSProperties = {
  fontWeight: "var(--font-weight-bold)",
  whiteSpace: "normal",
  lineHeight: "var(--line-height-tight)",
};

export const SPARKLINE_ROW: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--gap-related)",
  marginBottom: "var(--gap-related-comfortable)",
  padding: "var(--inset-surface)",
  background: "var(--color-surface-panel)",
  border: "var(--border-width-hairline) solid var(--color-border-subtle)",
  borderRadius: "var(--radius-regular)",
};

export const SPARKLINE_LABEL: CSSProperties = {
  fontSize: "var(--font-size-caption)",
  letterSpacing: "calc(0.12em * var(--tracking-scale))",
  textTransform: "uppercase",
  color: "var(--color-text-faint)",
  display: "inline-flex",
  alignItems: "baseline",
  gap: "var(--gap-related)",
  flexShrink: 0,
};

export const SPARKLINE_SUB: CSSProperties = { color: "var(--color-text-dim)" };

export const SPARKLINE_SLOT: CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: "flex",
  alignItems: "center",
};

export const SectionsScroll = styled(ScrollArea)<{ $landscape?: boolean }>`
  flex: 1;
  [data-scroll-area-inner] {
    display: flex;
    /* This element stays the ScrollArea's scroller in both layouts, so nothing a short height cannot hold goes out of reach. */
    flex-direction: ${({ $landscape }) => ($landscape ? "row" : "column")};
    gap: ${({ $landscape }) => ($landscape ? "var(--gap-section-compact)" : "var(--gap-related-comfortable)")};
    ${({ $landscape }) => ($landscape ? "align-items: stretch;" : "")}
  }
`;

export const PANEL_SECTION_LANDSCAPE: CSSProperties = {
  flex: "1 1 0",
  minWidth: 0,
  minHeight: 0,
};

export const SECTION_COUNT: CSSProperties = {
  marginLeft: "var(--gap-trailing-figure)",
  color: "var(--color-text-muted)",
};

export const SECTION_EMPTY: CSSProperties = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-faint)",
  padding: "var(--inset-row)",
};

export const CONTRIB_LIST: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-line)",
  listStyle: "none",
  margin: 0,
  padding: 0,
};

export const ROW_EFF: CSSProperties = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-faint)",
  fontVariantNumeric: "tabular-nums",
};

export const HINT: CSSProperties = {
  marginTop: "var(--gap-related-compact)",
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-faint)",
  lineHeight: "var(--line-height-body)",
};

/** Text alignment for a compact resource name long enough to wrap; `Panel fitToSize` owns the centring. */
export const COMPACT_BODY: CSSProperties = {
  gap: 0,
  alignItems: "center",
  textAlign: "center",
};

export const COMPACT_RESOURCE: CSSProperties = {
  fontSize: "var(--font-size-caption)",
  letterSpacing: "calc(0.08em * var(--tracking-scale))",
  textTransform: "uppercase",
  color: "var(--color-text-faint)",
};

// A literal 16px because --font-size-lg grows to 17px on coarse pointers, which clips "+49.50/s" in a 3x3 tile.
export const COMPACT_NET: CSSProperties = {
  maxWidth: "100%",
  // Room above the figure for the held and modelled marks, which hang over it and are cut by its own clip; the body's gap is dropped to pay for it.
  paddingTop: "0.3em",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontSize: "16px",
  fontWeight: "var(--font-weight-bold)",
};

/** The NET cell's tint and edge per tone. */
export const NET_CELL_BY_TONE: Record<NetTone, CSSProperties> = {
  go: {
    background: "var(--color-go-status)",
    border: "var(--border-width-hairline) solid var(--color-go-status)",
  },
  warn: {
    background: "var(--color-warn-muted)",
    border: "var(--border-width-hairline) solid var(--color-warn-mark)",
  },
  neutral: {
    background: "var(--color-surface-panel)",
    border: "var(--border-width-hairline) solid var(--color-border-subtle)",
  },
};

/** The NET label's colour, which must hold 4.5:1 on its own cell's tint. */
export const NET_LABEL_COLOUR: Record<NetTone, string> = {
  go: "var(--color-go-text)",
  warn: "var(--color-warn-text)",
  neutral: "var(--color-text-faint)",
};

export const TREND_BOX: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--gap-related)",
  marginBottom: "var(--gap-related-comfortable)",
  padding: "var(--inset-surface)",
  background: "var(--color-surface-panel)",
  border: "var(--border-width-hairline) solid var(--color-border-subtle)",
  borderRadius: "var(--radius-regular)",
};

export const TREND_BOX_COMPACT: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "center",
  gap: "var(--gap-related)",
};

export const HELD_LINE: CSSProperties = {
  marginBottom: "var(--gap-related-comfortable)",
};
