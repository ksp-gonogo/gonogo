import type { PilotState } from "../providers";

/** The figures a pilot may read of a look that are worked out only when read. */
export interface LookFigures {
  orbit: () => PilotState["orbit"];
  wetMass: () => PilotState["wetMass"];
  stageDeltaV: () => PilotState["stageDeltaV"];
  parts: () => PilotState["parts"];
}

type FigureName = keyof LookFigures;

interface Bag {
  open: boolean;
  work: LookFigures;
  kept: Partial<Record<FigureName, unknown>>;
}

const BAG = Symbol("look figures");

type Carrying = { [BAG]?: Bag };

const NAMES: readonly FigureName[] = [
  "orbit",
  "wetMass",
  "stageDeltaV",
  "parts",
];

/*
 * The getters live on one prototype every look shares, and each look's
 * figures ride on the state under a symbol. A getter on the state itself is
 * read by every spread of it, and copying its descriptors instead costs more
 * than the flight, so a copy carries the symbol and keeps the prototype.
 */
const WITH_FIGURES: object = Object.create(
  Object.prototype,
  Object.fromEntries(
    NAMES.map((name) => [
      name,
      {
        get(this: Carrying) {
          const bag = this[BAG];
          if (!bag) return undefined;
          if (!(name in bag.kept)) {
            if (!bag.open) return undefined;
            bag.kept[name] = bag.work[name]();
          }
          return bag.kept[name];
        },
      },
    ]),
  ),
);

/** The figures {@link withFigures} gives a state, each absent until worked out. */
export type Figured = Partial<Pick<PilotState, FigureName>>;

function carries<S extends object>(state: S): state is S & Figured & Carrying {
  return Object.getPrototypeOf(state) === WITH_FIGURES;
}

/**
 * Gives `state` the `figures`, each worked out on its first read, and returns
 * it with the call that ends the look: a figure not yet read by then stays
 * absent, since the craft has moved on from the one it was of.
 */
export function withFigures<S extends object>(
  state: S,
  figures: LookFigures,
): { state: S & Figured; endLook: () => void } {
  const bag: Bag = { open: true, work: figures, kept: {} };
  Object.setPrototypeOf(state, WITH_FIGURES);
  if (!carries(state))
    throw new Error("the look's state did not take its figures");
  state[BAG] = bag;
  return {
    state,
    endLook: () => {
      bag.open = false;
    },
  };
}

/** `state` with `extra` on it, keeping each of the state's figures unworked until a pilot reads it. */
export function withFields<S extends object, T extends object>(
  state: S,
  extra: T,
): S & T {
  /* A spread alone would drop the figures, which are not the state's own properties. */
  const copy = { ...state, ...extra };
  Object.setPrototypeOf(copy, Object.getPrototypeOf(state));
  return copy;
}
