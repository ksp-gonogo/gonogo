import { tourTarget } from "@ksp-gonogo/core";
import { Tooltip } from "@ksp-gonogo/ui-kit";
import styled from "styled-components";
import { useFabCluster } from "./FabCluster";
import { MenuIcon } from "./Icons";

/**
 * The primary button of a FabCluster: a menu control that opens the
 * cluster's buttons on click, Enter or Space and closes it the same way.
 * Hover and focus still reveal the cluster, so the toggle is the way to keep it
 * open without holding the pointer over it. Renders nothing outside a
 * FabClusterProvider, where every button is already visible.
 */
export function FabClusterToggle() {
  const cluster = useFabCluster();
  if (!cluster) return null;

  return (
    <>
      <style data-fab-tokens>{FAB_TOKEN_DEFAULTS}</style>
      <Tooltip text="Menu">
        <Toggle
          type="button"
          ref={cluster.toggleRef}
          aria-label="Menu"
          {...tourTarget("menu")}
          aria-expanded={cluster.expanded}
          aria-controls={cluster.regionId}
          onClick={cluster.toggle}
          onMouseEnter={cluster.onMouseEnter}
          onMouseLeave={cluster.onMouseLeave}
          onFocus={cluster.onFocus}
          onBlur={cluster.onBlur}
        >
          <MenuIcon size={22} />
        </Toggle>
      </Tooltip>
    </>
  );
}

/*
 * Registers the two tokens the button is placed and sized from with the value tokens.css gives them as their
 * initial value, so that on a page where the theme's variables are not on the root they still resolve and the
 * button stays at the bottom right at its size. A variable that is set, by tokens.css or a theme, still wins.
 * The values are held equal to tokens.css by a test.
 */
const FAB_TOKEN_DEFAULTS = `
  @property --fab-size {
    syntax: "<length>";
    inherits: true;
    initial-value: 48px;
  }

  @property --fab-edge {
    syntax: "<length>";
    inherits: true;
    initial-value: 24px;
  }
`;

const Toggle = styled.button`
  position: fixed;
  pointer-events: auto;
  /* BannerStack's 88px, FabPrompt's 72px and Fab's own right: 24px are still
     literal arithmetic on this size and edge, and the dashboard screens reserve
     room beneath their tiles from the same two tokens. */
  bottom: calc(var(--fab-edge) + env(safe-area-inset-bottom, 0px));
  right: calc(var(--fab-edge) + env(safe-area-inset-right, 0px));
  width: var(--fab-size);
  height: var(--fab-size);
  border-radius: var(--radius-circle);
  background: var(--color-accent-fg);
  border: none;
  color: var(--color-text-inverse);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 16px color-mix(in srgb, var(--color-diagram-power) 30%, transparent);
  z-index: var(--z-fab);
  transition:
    background var(--duration-base) var(--ease-standard),
    transform var(--duration-fast) var(--ease-standard);

  &:hover {
    background: var(--color-accent-bg);
    transform: scale(1.05);
  }
  &:active {
    transform: scale(0.97);
  }
  &:focus-visible {
    outline: 2px solid var(--color-accent-fg);
    outline-offset: 2px;
  }
`;
