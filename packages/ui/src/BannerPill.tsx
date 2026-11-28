import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import styled, { css } from "styled-components";
import { BannerRow } from "./BannerRow";
import { useBannerStackTarget } from "./BannerStack";

export interface BannerPillProps {
  /** CSS color (or var) driving border, text, and dot color. */
  accent: string;
  /** "top" pins the pill top-center of the viewport; "inline" (the default) flows inside a BannerStack; "stack" draws it in the screen's BannerStackScope stack, and pins it top-center where there is none. */
  anchor?: "top" | "inline" | "stack";
  /** Top offset in px when anchor === "top". Default: 12. */
  top?: number;
  /** Stack order, applied only when anchor is "top". Default: 999. */
  zIndex?: number;
  /** Optional box-shadow glow override. */
  glow?: string;
  /** Whether the dot pulses (animated). Default: false. */
  pulse?: boolean;
  /** ARIA role. Default: "status". */
  role?: "status" | "alert";
  /** aria-live override; if omitted, derived from role. */
  ariaLive?: "polite" | "assertive";
  /** Optional click handler. When set the pill becomes button-like. */
  onClick?: () => void;
  /** The pill holds its own controls (a link, a dismiss button), so it takes the pointer without being one button itself. */
  interactive?: boolean;
  /** Controls that act on what the pill says, held at its far right edge while the text beside them wraps on its own. */
  actions?: ReactNode;
  children: ReactNode;
}

/** Shared chrome for status banners: a coloured dot and caller-supplied text, with the accent driving border and text colour. */
export function BannerPill({
  accent,
  anchor = "inline",
  top = 12,
  zIndex = 999,
  glow,
  pulse = false,
  role = "status",
  ariaLive,
  onClick,
  interactive = false,
  actions,
  children,
}: BannerPillProps) {
  const body =
    actions === undefined ? (
      children
    ) : (
      <BannerRow actions={actions}>{children}</BannerRow>
    );
  const liveValue = ariaLive ?? (role === "alert" ? "assertive" : "polite");
  const stack = useBannerStackTarget();
  if (anchor === "top" || (anchor === "stack" && !stack)) {
    return (
      <FixedPill
        $accent={accent}
        $top={top}
        $zIndex={zIndex}
        $glow={glow}
        $interactive={interactive}
        role={role}
        aria-live={liveValue}
      >
        <Dot $accent={accent} $pulse={pulse} />
        {body}
      </FixedPill>
    );
  }
  const pill = (
    <InlinePill
      as={onClick ? "button" : "div"}
      type={onClick ? "button" : undefined}
      $accent={accent}
      $glow={glow}
      $clickable={Boolean(onClick)}
      $interactive={interactive}
      role={role}
      aria-live={liveValue}
      onClick={onClick}
    >
      <Dot $accent={accent} $pulse={pulse} />
      {body}
    </InlinePill>
  );
  return anchor === "stack" && stack ? createPortal(pill, stack) : pill;
}

const FixedPill = styled.div<{
  $accent: string;
  $top: number;
  $zIndex: number;
  $glow: string | undefined;
  $interactive: boolean;
}>`
  position: fixed;
  top: ${(p) => p.$top}px;
  left: 50%;
  transform: translateX(-50%);
  /* Without these a pill at left: 50% can grow to half the viewport only, so on a phone its text wraps into a tall narrow capsule. */
  width: max-content;
  max-width: calc(100vw - 24px);
  z-index: ${(p) => p.$zIndex};
  display: inline-flex;
  align-items: center;
  /* --inset-pill, not --inset-control: this pill is never pressable, so it must not follow the touch-target token. */
  gap: var(--gap-pill);
  padding: var(--inset-pill);
  background: color-mix(in srgb, var(--color-scrim) 82%, transparent);
  border: var(--border-width-hairline) solid ${(p) => p.$accent};
  border-radius: var(--radius-banner);
  color: ${(p) => p.$accent};
  font-size: var(--font-size-compact);
  letter-spacing: calc(0.12em * var(--tracking-scale));
  pointer-events: ${(p) => (p.$interactive ? "auto" : "none")};
  ${(p) => (p.$glow ? css`box-shadow: ${p.$glow};` : "")}
`;

const InlinePill = styled.div<{
  $accent: string;
  $glow: string | undefined;
  $clickable: boolean;
  $interactive: boolean;
}>`
  display: inline-flex;
  align-items: center;
  /* Pressable when given onClick, and a tier above --inset-control so a dismissable banner is a bigger target. */
  gap: var(--gap-pill);
  padding: var(--inset-control-prominent);
  background: color-mix(in srgb, var(--color-scrim) 88%, transparent);
  border: var(--border-width-hairline) solid ${(p) => p.$accent};
  border-radius: var(--radius-banner);
  color: ${(p) => p.$accent};
  font-size: var(--font-size-compact);
  letter-spacing: calc(0.08em * var(--tracking-scale));
  font-family: inherit;
  max-width: 100%;
  cursor: ${(p) => (p.$clickable ? "pointer" : "default")};
  pointer-events: ${(p) => (p.$clickable || p.$interactive ? "auto" : "none")};
  animation: bannerSlideIn var(--duration-entrance) var(--ease-entrance) forwards;
  transform-origin: right center;
  will-change: transform, opacity;
  ${(p) => (p.$glow ? css`box-shadow: ${p.$glow};` : "")}

  &:focus-visible {
    outline: 2px solid ${(p) => p.$accent};
    outline-offset: 2px;
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }

  @keyframes bannerSlideIn {
    from {
      opacity: 0;
      transform: translateX(40px) scaleX(0.6);
    }
    60% {
      opacity: 1;
    }
    to {
      opacity: 1;
      transform: translateX(0) scaleX(1);
    }
  }
`;

const Dot = styled.span<{ $accent: string; $pulse: boolean }>`
  width: 8px;
  height: 8px;
  border-radius: var(--radius-circle);
  background: ${(p) => p.$accent};
  flex-shrink: 0;

  ${(p) =>
    p.$pulse &&
    css`
      @media (prefers-reduced-motion: no-preference) {
        animation: status-pill-pulse 1.2s var(--ease-emphasis) infinite;
      }
      @keyframes status-pill-pulse {
        0%,
        100% {
          opacity: 1;
        }
        50% {
          opacity: 0.35;
        }
      }
    `}
`;
