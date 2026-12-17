import { type ButtonHTMLAttributes, type ReactNode, useEffect } from "react";
import styled from "styled-components";
import { useFabCluster } from "./FabCluster";

interface FabProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /**
   * Distance from the bottom of the viewport in px. Inside a `FabClusterProvider`
   * it orders the FAB among the ones mounted, which stack with no gap.
   */
  bottom: number;
  children: ReactNode;
}

/** Secondary floating action button, hidden until its FabCluster is active and closing the cluster once pressed; its visible label comes from `aria-label` or `title`. */
export function Fab({
  bottom,
  children,
  onClick,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  ...rest
}: Readonly<FabProps>) {
  const cluster = useFabCluster();
  const register = cluster?.register;
  useEffect(() => register?.(bottom), [register, bottom]);
  const visible = cluster?.active ?? true;
  const placed = cluster?.place(bottom) ?? { bottom, offset: 0 };
  const label =
    (rest["aria-label"] as string | undefined) ??
    (rest.title as string | undefined);

  return (
    <FabRow
      type="button"
      $visible={visible}
      $bottom={placed.bottom}
      $offset={placed.offset}
      tabIndex={visible ? 0 : -1}
      onMouseEnter={(e) => {
        onMouseEnter?.(e);
        cluster?.onMouseEnter();
      }}
      onMouseLeave={(e) => {
        onMouseLeave?.(e);
        cluster?.onMouseLeave();
      }}
      onFocus={(e) => {
        onFocus?.(e);
        cluster?.onFocus();
      }}
      onBlur={(e) => {
        onBlur?.(e);
        cluster?.onBlur();
      }}
      onClick={(e) => {
        onClick?.(e);
        cluster?.close();
      }}
      {...rest}
    >
      {label ? (
        <FabLabel $visible={visible} aria-hidden="true">
          {label}
        </FabLabel>
      ) : null}
      <FabGlyph $visible={visible}>{children}</FabGlyph>
    </FabRow>
  );
}

/** The label and the glyph are one button, so pressing either runs the action; the glyph is the row's tallest item, so the label never moves it. */
const FabRow = styled.button<{
  $visible: boolean;
  $bottom: number;
  $offset: number;
}>`
  position: fixed;
  bottom: calc(${({ $bottom }) => $bottom}px + env(safe-area-inset-bottom, 0px));
  /* Off the spacing ladder: the FAB geometry chain in FabPrompt and BannerStack is arithmetic on this 24px. */
  right: calc(24px + ${({ $offset }) => $offset}px + env(safe-area-inset-right, 0px));
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
  gap: var(--gap-pill);
  z-index: var(--z-fab);
  pointer-events: ${({ $visible }) => ($visible ? "auto" : "none")};
  background: none;
  border: none;
  /* The glyph draws the focus ring; the row's own box would show it around a hidden FAB, away from any control. */
  outline: none;
  padding: 0;
  margin: 0;
  font: inherit;
  cursor: pointer;
`;

const FabLabel = styled.span<{ $visible: boolean }>`
  white-space: nowrap;
  background: var(--color-surface-raised);
  color: var(--color-text-primary);
  border: var(--border-width-hairline) solid var(--color-border-strong);
  border-radius: var(--radius-floating);
  padding: var(--inset-surface);
  font-family: var(--font-family-mono);
  font-size: var(--font-size-compact);
  line-height: var(--line-height-tight);
  box-shadow: var(--shadow-fab);
  opacity: ${({ $visible }) => ($visible ? 1 : 0)};
  transform: translateY(${({ $visible }) => ($visible ? "0" : "16px")});
  /* Off the duration scale: tuned against the 16px travel and FabCluster's 400ms leave delay. */
  transition:
    transform 0.18s var(--ease-standard),
    opacity 0.18s var(--ease-standard);
`;

const FabGlyph = styled.span<{ $visible: boolean }>`
  width: 40px;
  height: 40px;
  border-radius: var(--radius-circle);
  background: var(--color-surface-raised);
  border: var(--border-width-hairline) solid var(--color-border-strong);
  color: var(--color-info-text);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-fab);
  flex: none;
  opacity: ${({ $visible }) => ($visible ? 1 : 0)};
  transform: translateY(${({ $visible }) => ($visible ? "0" : "16px")});

  /* The glyph is the whole control, so it takes the standalone size; the CSS width and height beat the icon's own attributes. */
  & > svg {
    width: var(--icon-size-standalone);
    height: var(--icon-size-standalone);
  }

  /* The same 0.18s as FabLabel. */
  transition:
    background var(--duration-base) var(--ease-standard),
    transform 0.18s var(--ease-standard),
    opacity 0.18s var(--ease-standard),
    border-color var(--duration-base) var(--ease-standard);

  @media (hover: hover) {
    ${FabRow}:hover & {
      background: var(--color-border-subtle);
      border-color: var(--color-info-mark);
      transform: scale(1.05);
    }
  }

  ${FabRow}:active & {
    transform: scale(0.97);
  }

  ${FabRow}:focus-visible & {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  @media (pointer: coarse) {
    width: 48px;
    height: 48px;
  }
`;
