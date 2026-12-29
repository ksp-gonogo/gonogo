import type { TourTarget } from "@ksp-gonogo/core";
import type { TourStep } from "./tours";

const marked = (id: TourTarget) =>
  document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`);

/** Drawn, and not in a part of the page that is out of sight, such as a minimised pane. */
const onScreen = (el: HTMLElement) =>
  (el.checkVisibility?.() ?? true) && !el.closest('[aria-hidden="true"]');

const drawn = (id: TourTarget) => [...marked(id)].filter(onScreen);

/** Where the bottom of this target is, or undefined while it is not drawn. */
export const bottomOf = (target: TourTarget | undefined): number | undefined =>
  target && drawn(target)[0]?.getBoundingClientRect().bottom;

/** The dashboard tile an element is in, which carries the widget's id. */
const tileOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-i]");

/**
 * The element a step points at now and the words that go with it. Where every
 * tile has one, it is the one on the widget `added`, while that is on screen.
 */
export function pointOf(
  step: TourStep,
  added?: string,
): {
  element: HTMLElement | undefined;
  target?: TourTarget;
  body: string;
} {
  for (const { target, body } of step.at) {
    const shown = drawn(target);
    const element =
      shown.find((el) => added && tileOf(el)?.dataset.i === added) ?? shown[0];
    if (element) return { element, target, body };
  }
  return { element: undefined, body: step.otherwise };
}

/** How many of these are in the page, in sight or not, so showing a hidden one does not read as a new one. */
export const countOf = (ids: readonly TourTarget[]): number =>
  ids.reduce((n, id) => n + marked(id).length, 0);

/** Scrolls an element into view, with as much of the tile it is in as fits. */
export function bringIntoView(el: HTMLElement): void {
  tileOf(el)?.scrollIntoView?.({ block: "nearest" });
  el.scrollIntoView?.({ block: "nearest" });
}

/** Whether something the operator has to answer first is up: a dialog, a fired alarm or an abort. */
export const mustWait = (): boolean =>
  dialogIsUp() ||
  [
    ...document.querySelectorAll('[role="alert"], [aria-live="assertive"]'),
  ].some((el) => el.textContent !== "");

/** Whether a dialog is open over the dashboard. */
export const dialogIsUp = (): boolean =>
  document.querySelector('[role="dialog"], [aria-modal="true"]') !== null;

/**
 * Where everything a tour must never cover is drawn now: each banner that is a
 * warning or holds a control, an `ABORT` in the poll and the button that sends one.
 * A banner the open menu hides is left out.
 */
export const keptClear = (): Rect[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[data-banner-stack] > *, [data-tour="poll"] [aria-live="assertive"], [data-abort]',
    ),
  ]
    .filter(
      (el) =>
        el.matches('button, [role="alert"], [aria-live="assertive"]') ||
        el.querySelector("button, a[href], input") !== null,
    )
    .filter(
      (el) => onScreen(el) && getComputedStyle(el).visibility !== "hidden",
    )
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The part of an element that is in sight, cut to every scrolling box it sits in. */
export function rectInSight(el: HTMLElement): Rect {
  const own = el.getBoundingClientRect();
  let { left, top, right, bottom } = own;
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === "visible") continue;
    const box = p.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  /* Scrolled out of sight altogether, it is pointed at where it would be. */
  if (right <= left || bottom <= top) return own;
  return { left, top, width: right - left, height: bottom - top };
}

const EDGE = 12;
const GAP = 14;
/** Room beside the menu button for the names of the buttons it opens over itself, which hang to its left. */
const MENU_GAP = 160;

/** How far from this target the card stays. */
export const gapBeside = (target: TourTarget | undefined): number =>
  target === "menu" ? MENU_GAP : GAP;

const clamp = (n: number, low: number, high: number) =>
  Math.max(low, Math.min(n, high));

/**
 * Where the card goes: beside the target where there is room, else under or
 * over it. On a narrow screen it keeps to the top or the bottom, whichever is
 * further from the target, so a menu or list the target opens has room. With
 * no target it is in the middle of the screen, or lower where that would cover
 * what ends at `below`.
 */
export function placeCard(
  target: Rect | undefined,
  card: { width: number; height: number },
  view: { width: number; height: number },
  gap = GAP,
  below = -GAP,
): { left: number; top: number } {
  const maxLeft = view.width - card.width - EDGE;
  const maxTop = view.height - card.height - EDGE;
  const centre = (view.width - card.width) / 2;
  if (!target) {
    const top = Math.max((view.height - card.height) / 2, below + GAP);
    return { left: centre, top: clamp(top, EDGE, maxTop) };
  }
  const middle = target.top + target.height / 2;
  if (view.width < 641)
    return { left: centre, top: middle > view.height / 2 ? EDGE : maxTop };
  const beside = clamp(middle - card.height / 2, EDGE, maxTop);
  const right = target.left + target.width + gap;
  if (right <= maxLeft) return { left: right, top: beside };
  const left = target.left - gap - card.width;
  if (left >= EDGE) return { left, top: beside };
  const along = clamp(
    target.left + target.width / 2 - card.width / 2,
    EDGE,
    maxLeft,
  );
  const under = target.top + target.height + GAP;
  return {
    left: along,
    top: clamp(
      under <= maxTop ? under : target.top - GAP - card.height,
      EDGE,
      maxTop,
    ),
  };
}

/** Whether a card with its corner at `at` comes within `room` of this. */
const meets = (
  at: { left: number; top: number },
  card: { width: number; height: number },
  rect: Rect,
  room = 0,
) =>
  at.left < rect.left + rect.width + room &&
  at.left + card.width > rect.left - room &&
  at.top < rect.top + rect.height + room &&
  at.top + card.height > rect.top - room;

/**
 * The nearest place to `at` where the card covers nothing in `kept`, off the
 * target as well where there is room for that. Undefined when no place on the
 * screen is clear of `kept`.
 */
export function standClear(
  at: { left: number; top: number },
  card: { width: number; height: number },
  view: { width: number; height: number },
  kept: readonly Rect[],
  target?: Rect,
): { left: number; top: number } | undefined {
  const isClear = (place: { left: number; top: number }) =>
    !kept.some((rect) => meets(place, card, rect));
  if (isClear(at)) return at;
  const maxLeft = view.width - card.width - EDGE;
  const maxTop = view.height - card.height - EDGE;
  const around = target ? [...kept, target] : kept;
  const lefts = [
    at.left,
    EDGE,
    maxLeft,
    ...around.flatMap((r) => [
      r.left - GAP - card.width,
      r.left + r.width + GAP,
    ]),
  ].filter((left) => left >= EDGE && left <= Math.max(maxLeft, at.left));
  const tops = [
    at.top,
    EDGE,
    maxTop,
    ...around.flatMap((r) => [
      r.top - GAP - card.height,
      r.top + r.height + GAP,
    ]),
  ].filter((top) => top >= EDGE && top <= maxTop);
  const far = (place: { left: number; top: number }) =>
    Math.hypot(place.left - at.left, place.top - at.top);
  const places = lefts
    .flatMap((left) => tops.map((top) => ({ left, top })))
    .filter(isClear)
    .sort((a, b) => far(a) - far(b));
  return (
    places.find((place) => !target || !meets(place, card, target, GAP / 2)) ??
    places[0]
  );
}
