/**
 * The controls a guided tour can point at. A component that draws one of them
 * marks it with {@link tourTarget}, so the control names itself and a tour
 * never looks for it by its label, class or place in the page.
 */
export const TOUR_TARGETS = [
  "empty-notice",
  "empty-analytics",
  "empty-default-layouts",
  "empty-add-widget",
  "menu",
  "widget-bar",
  "widget-gear",
  "widget-options",
  "poll",
  "poll-settings",
  "plan-flight",
  "pane",
  "pane-raise",
  "new-plan",
  "add-step",
  "plan-step",
  "step-dv",
  "timeline",
] as const;

export type TourTarget = (typeof TOUR_TARGETS)[number];

/** The attribute that marks an element as one a guided tour can point at, to spread on that element. */
export function tourTarget(id: TourTarget): { "data-tour": TourTarget } {
  return { "data-tour": id };
}
