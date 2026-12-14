import {
  type BodyPlaces,
  loadBodyPlaces,
  type PathSource,
  type PredictionInput,
} from "@ksp-gonogo/prediction";
import {
  isDeterministicValue,
  isValue,
  type SystemBodies,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "../planning/editorAdapter";

/** Spans of a flight the bodies are asked over, so the flights that follow start and end inside what was answered. */
const SPANS_ASKED = 2;

type System = NonNullable<PredictionInput["system"]>;

/**
 * The least stretch the bodies are asked over for the spans a chart draws, in
 * seconds. A span is often a few seconds long and each opens later than the
 * last, so asking over its own length would ask for every body again for
 * nearly every span.
 */
export const SPAN_PLACES_AT_LEAST = 14_400;

/**
 * What the provider's places of the bodies depend on. A body on rails is
 * placed from its fixed elements, so other elements are another system. A body
 * whose elements are the conic fitted to where a model has it now gets other
 * elements with every reading while the provider's places of it stay where
 * they are, so only which body it is and what it orbits count.
 */
export function bodyPlacesKey(bodies: SystemBodies): string {
  return JSON.stringify(
    bodies.bodies.map((b) => {
      const elements = Object.values(b.orbit ?? {}).filter(isValue);
      const fixed = elements.length > 0 && elements.every(isDeterministicValue);
      return [
        b.index,
        b.parentIndex ?? null,
        b.horizon?.kind ?? null,
        fixed ? elements.map((e) => num(e)) : null,
      ];
    }),
  );
}

/**
 * What the provider's places of the bodies depend on, from the bodies as a
 * flight flies among them: which body each is, what it orbits and its
 * elements. A system whose elements move with every reading is another
 * system each time.
 */
export function systemPlacesKey(system: System): string {
  return JSON.stringify(
    system.bodies.map((b) => [
      b.index ?? null,
      b.parent ?? null,
      b.orbit ?? null,
    ]),
  );
}

/**
 * The provider's places of the bodies, asked once and kept for the flights
 * that follow while each starts and ends inside what was answered and `key`
 * stays the same. Flights that ask while an ask is on its way share its
 * answer. A refusal is kept for no one. An ask covers at least `atLeast`
 * seconds, however short the flight that made it.
 */
export function heldBodyPlaces(
  atLeast = 0,
): (
  key: string,
  system: System,
  source: PathSource,
  span: number,
) => Promise<BodyPlaces> {
  let held:
    | {
        key: string;
        source: PathSource;
        fromUt: number;
        /** The last instant every body is placed at, known once the answer is in. */
        toUt: number | undefined;
        /** The furthest instant a flight sharing the ask on its way may need. */
        askedTo: number;
        places: Promise<BodyPlaces>;
      }
    | undefined;
  return (key, system, source, span) => {
    const endUt = system.ut + span;
    if (
      held &&
      held.key === key &&
      held.source === source &&
      system.ut >= held.fromUt &&
      endUt <= (held.toUt ?? held.askedTo)
    )
      return held.places;
    const asked = Math.max(span, atLeast);
    const places = loadBodyPlaces(system, source, asked, asked * SPANS_ASKED);
    const mine = {
      key,
      source,
      fromUt: system.ut,
      toUt: undefined as number | undefined,
      askedTo: system.ut + asked * SPANS_ASKED,
      places,
    };
    held = mine;
    places.then(
      (answer) => {
        const ends = [
          ...Object.values(answer.bodies),
          ...Object.values(answer.analyticBodies),
        ].map((states) => states.at(-1)?.ut ?? Number.NEGATIVE_INFINITY);
        mine.toUt = Math.min(mine.askedTo, ...ends);
      },
      () => {
        if (held === mine) held = undefined;
      },
    );
    return places;
  };
}
