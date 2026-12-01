import { useSyncExternalStore } from "react";
import {
  getPathSource,
  orbitsBy,
  type PathSource,
  subscribePathSource,
} from "./path-source-state";

export * from "./path-source-state";

/**
 * The page's {@link PathSource}, re-rendering when it changes, or `undefined`
 * while none is installed. Useful for asking the propagation provider where a
 * craft goes or where a body is, from a widget.
 *
 * @category Orbits and trajectories
 */
export function usePathSource(): PathSource | undefined {
  return useSyncExternalStore(
    subscribePathSource,
    getPathSource,
    getPathSource,
  );
}

/**
 * {@link orbitsBy}, re-rendering when the name changes. Useful for a widget
 * that names what works out where a craft goes.
 *
 * @category Orbits and trajectories
 */
export function useOrbitsBy(): string {
  return useSyncExternalStore(subscribePathSource, orbitsBy, orbitsBy);
}
