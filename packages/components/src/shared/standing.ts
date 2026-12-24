import type { TopicReading } from "@ksp-gonogo/sitrep-client";
import {
  type Reading,
  readingOf,
  type TopicCurrency,
} from "@ksp-gonogo/sitrep-sdk";
import { heldMarking, type ReckoningMarking } from "@ksp-gonogo/ui-kit";

/** Whether a reading is held only because the game loaded a scene, which is no silence of the craft's. */
export function heldByLoad(reading: {
  state: string;
  grade?: string;
}): boolean {
  return reading.state === "held" && reading.grade === "loading";
}

/** Whether a reading is held for a cause that puts the link in doubt. */
export function isSilent(reading: { state: string; grade?: string }): boolean {
  return reading.state === "held" && !heldByLoad(reading);
}

/** The value of a reading that is current, or that stands through a scene load. */
export function standingValue<Payload>(
  reading: TopicCurrency<Payload>,
): Payload | undefined {
  return reading.state === "observed" ||
    (reading.state === "held" && reading.grade === "loading")
    ? reading.value
    : undefined;
}

/** The held mark for a figure of a reading that stands through a scene load, or null while the reading is current. */
export function loadMarking(
  reading: Reading<unknown>,
): ReckoningMarking | null {
  return reading.state === "held" && heldByLoad(reading)
    ? heldMarking("loading")
    : null;
}

/** A figure as drawn, marked with the currency of the reading it stands on through a scene load. */
export function loadMarked<Figure>(
  from: TopicReading<unknown> | undefined,
  figure: Figure,
) {
  return from ? readingOf(from, () => figure) : figure;
}
