import { useSyncExternalStore } from "react";
import type { PathSpacing } from "../__generated__/contract";
import type { Vec3Tuple } from "./kepler";

/**
 * One state on a path from the propagation provider: game time `ut`, place in
 * metres and velocity in m/s, relative to the body the answer names, on the
 * game's non-rotating axes with +Z along that body's pole.
 *
 * @category Orbits and trajectories
 */
export interface PathState {
  /** The game time the state is at, in UT seconds. */
  ut: number;
  /** Where the craft or body is, in metres. */
  pos: Vec3Tuple;
  /** How fast it moves, in m/s. */
  vel: Vec3Tuple;
}

/**
 * One window of a burn in a {@link CoastAsk}: from game time `ut`, the engines'
 * force in kN on the ask's axes, the craft's mass in tonnes at the window's
 * start and the mass it loses in kg/s.
 *
 * @category Orbits and trajectories
 */
export interface CoastBurnWindow {
  /** The game time the window starts, in UT seconds. */
  ut: number;
  /** The engines' force through the window, in kN. */
  force: Vec3Tuple;
  /** The craft's mass at the window's start, in tonnes. */
  mass: number;
  /** The mass the craft loses each second through the window, in kg/s. */
  massFlow: number;
}

/**
 * A path to ask of the propagation provider: a craft's place and velocity
 * relative to the body it orbits, on the game's non-rotating axes with +Z along
 * the body's pole, at game time `ut`, and the game time `toUt` to run to.
 *
 * @category Orbits and trajectories
 */
export interface CoastAsk {
  /** The body, by its index in the game's list of bodies. */
  bodyIndex: number;
  /** The body's gravitational parameter, in m³/s². */
  mu: number;
  /** The game time the state is at, in UT seconds. */
  ut: number;
  /** The game time the path runs to, in UT seconds. */
  toUt: number;
  /** In metres. */
  pos: Vec3Tuple;
  /** In m/s. */
  vel: Vec3Tuple;
  /** The most points to return. */
  maxPoints: number;
  /** The body the returned points are relative to, by its index. Absent is the state's own body. */
  centreBodyIndex?: number;
  /** True when the asker wants the provider's analytic answer. */
  analytic?: boolean;
  /** The engines' force over the path, one window after another. Absent is a coast. */
  burn?: readonly CoastBurnWindow[];
  /** The instant the returned points have to cover from, at or after `ut` and before `toUt`. The first point is at this instant, or is the provider's last point at or before it. Absent starts them at `ut`. Ignored on a burn. */
  fromUt?: number;
  /** How the returned points are spread along the path. Absent leaves it to the provider. Ignored on a burn. */
  spacing?: PathSpacing;
}

/**
 * The answer to a {@link CoastAsk}: the path, with whether it was integrated or
 * is analytic, or the provider's words for why there is none and whether asking
 * again shortly will find one.
 *
 * @category Orbits and trajectories
 */
export type CoastAnswer =
  | {
      /** Whether the provider integrated the path or answered with its conic. */
      kind: "integrated" | "analytic";
      /** The body the points are relative to, by its index. */
      centreBodyIndex: number;
      /** The path's states in rising time, the first at the points' start. */
      states: readonly PathState[];
    }
  | {
      /** There is no path. */
      kind: "refused";
      /** The provider's own words for why, as a sentence. */
      refusal: string;
      /** True when asking again shortly will find a path. */
      stillWorking: boolean;
      /**
       * The earliest game time the provider holds, in UT seconds, when the path
       * was refused for starting before it. Absent on any other refusal. The
       * path cannot be asked again from that time without the craft's state at
       * it, so a reader holds this as a refusal.
       */
      knownFromUt?: number;
    };

/**
 * A body's places to ask of the provider, about `centreBodyIndex`, at each game
 * time of `uts`, by the provider's analytic answer or its accurate one.
 *
 * @category Orbits and trajectories
 */
export interface BodyAsk {
  /** The body to place, by its index in the game's list of bodies. */
  bodyIndex: number;
  /** The body the places are relative to, by its index. */
  centreBodyIndex: number;
  /** The game times to place it at, in UT seconds, rising. */
  uts: readonly number[];
  /** Whether the provider's analytic answer will do, or its accurate one is asked for. */
  answer: "analytic" | "accurate";
}

/**
 * A body's place and velocity at a game time, as a {@link PathState} is, with
 * how the provider turns the body then: the unit quaternion `[x, y, z, w]`
 * carrying a direction fixed to the body into the game's axes. Absent or null
 * where the provider does not model the body's turning.
 *
 * @category Orbits and trajectories
 */
export interface BodyPlace extends PathState {
  /** How the body is turned at `ut`, or null where the provider does not say. */
  orientation?: readonly [number, number, number, number] | null;
}

/**
 * The answer to a {@link BodyAsk}: one state for each time asked, in the order
 * asked, or the provider's words for why not.
 *
 * @category Orbits and trajectories
 */
export type BodyAnswer =
  | {
      /** The body was placed. */
      kind: "states";
      /** One state for each time asked, in the order asked. */
      states: readonly BodyPlace[];
    }
  | {
      /** The body was not placed. */
      kind: "refused";
      /** The provider's own words for why, as a sentence. */
      refusal: string;
      /** True when asking again shortly will place it. */
      stillWorking?: boolean;
      /** The earliest game time the provider holds for the body, in UT seconds, when a time asked was before it. Absent on any other refusal. */
      knownFromUt?: number;
    };

/**
 * The body as the game lists it, for a source that holds no list of its own:
 * its orbit's elements (lengths in metres, angles in degrees, mean anomaly in
 * radians at `epoch`) and its parent's gravitational parameter in m³/s², and
 * how it turns. A body the game lists with no orbit, such as the star, has
 * neither its orbit nor its parent's parameter here, and a source places it
 * only about itself.
 *
 * @category Orbits and trajectories
 */
export interface ListedBody {
  /** The body's orbit about its parent. Absent when the game lists none. */
  orbit?: {
    sma: number;
    ecc: number;
    inc: number;
    lan: number;
    argPe: number;
    meanAnomalyAtEpoch: number;
    epoch: number;
  };
  /** The gravitational parameter of the body it orbits, in m³/s². Absent when the orbit is. */
  parentMu?: number;
  /** How the game lists the body's turning: seconds per turn, and its turn at UT 0 in degrees. Absent where it lists none. */
  turning?: { period: number; initialRotation: number };
}

/**
 * The propagation provider in use on the install, as the page asks it: where a
 * craft goes from a state, and where a body is at chosen times. Useful for
 * drawing a path or placing a body from the provider's answer rather than
 * moving an orbit in the browser. Read it with {@link usePathSource}.
 *
 * Each caller owns how often it asks, and a caller that asks on a timer records
 * its own `PerfBudget`.
 *
 * @category Orbits and trajectories
 */
export interface PathSource {
  /**
   * The path from each state, in the order asked, with `undefined` for one it
   * has no answer for. Answers `undefined`, or rejects, when it cannot be asked
   * at all.
   */
  paths(
    asks: readonly CoastAsk[],
  ): Promise<readonly (CoastAnswer | undefined)[] | undefined>;
  /** Where a body is about another at each game time asked, or the provider's words for why not. */
  bodies(ask: BodyAsk, listed?: ListedBody): Promise<BodyAnswer>;
}

let current: PathSource | undefined;
const listeners = new Set<() => void>();

/**
 * Installs the page's {@link PathSource}, or removes it with `undefined`, and
 * tells every reader. The app installs the elected propagation provider; a
 * test installs a stand-in.
 *
 * @category Orbits and trajectories
 */
export function setPathSource(source: PathSource | undefined): void {
  if (current === source) return;
  current = source;
  for (const listener of listeners) listener();
}

/**
 * The page's {@link PathSource}, or `undefined` while none is installed, in
 * which case nothing can say where a craft or body goes.
 *
 * @category Orbits and trajectories
 */
export function getPathSource(): PathSource | undefined {
  return current;
}

/**
 * Calls `listener` whenever the page's {@link PathSource} changes, and returns
 * the call that stops it.
 *
 * @category Orbits and trajectories
 */
export function subscribePathSource(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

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

let orbitsByName: string | undefined;

/**
 * Sets what a sentence calls whatever works out where a craft or body goes: an
 * Uplink's display name, or "the game" when the stock
 * orbits are in use. Removes it with `undefined`. The app sets it from the mod's
 * Uplink roster.
 *
 * @category Orbits and trajectories
 */
export function setOrbitsBy(name: string | undefined): void {
  if (orbitsByName === name) return;
  orbitsByName = name;
  for (const listener of listeners) listener();
}

/**
 * What a sentence calls whatever works out where a craft or body goes, in the
 * middle of a sentence: an Uplink's name, or "the game" when the stock orbits are in
 * use or the name is not yet known. Useful for naming the author of a path in
 * a line shown to the operator. Used by the lines Orbit View and Ground Track
 * show while a path is not yet drawn.
 *
 * @category Orbits and trajectories
 */
export function orbitsBy(): string {
  return orbitsByName ?? "the game";
}

/**
 * {@link orbitsBy} opening a sentence: an Uplink's name, or "The game".
 *
 * @category Orbits and trajectories
 */
export function orbitsBySentence(): string {
  const name = orbitsBy();
  return name.charAt(0).toUpperCase() + name.slice(1);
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
