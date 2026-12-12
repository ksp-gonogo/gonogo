import { createContext } from "react";

/**
 * The element under the planning pane's scrolling lead where a control stays in
 * view however long the plan grows, or null where the plan is not shown in that
 * pane. Provided by the planning pane and read by the plan editor to place Add
 * step.
 */
export const PlanPinnedSlotContext = createContext<HTMLElement | null>(null);
