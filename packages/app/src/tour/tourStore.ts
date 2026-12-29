import type { Screen } from "@ksp-gonogo/core";
import type { TourId } from "./tours";

const seenKey = (tour: TourId, screen: Screen) =>
  `gonogo.tour.${tour}.seen.${screen}`;

/** Whether the tour has been shown on this screen. Storage that cannot be read counts as seen, so the tour does not start on every load. */
export function hasSeenTour(tour: TourId, screen: Screen): boolean {
  try {
    return window.localStorage.getItem(seenKey(tour, screen)) === "1";
  } catch {
    return true;
  }
}

/** Keeps the tour from starting by itself on this screen again. */
export function markTourSeen(tour: TourId, screen: Screen): void {
  try {
    window.localStorage.setItem(seenKey(tour, screen), "1");
  } catch {
    /* Without storage `hasSeenTour` already answers true. */
  }
}

const listeners = new Set<(tour: TourId) => void>();

/** Asks the mounted `TourHost` to start a tour now, whether or not it has been seen. */
export function requestTour(tour: TourId): void {
  for (const listener of [...listeners]) listener(tour);
}

/** Subscribes the host to {@link requestTour}; returns the unsubscribe. */
export function onTourRequested(listener: (tour: TourId) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
