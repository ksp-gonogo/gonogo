import {
  Button,
  Inline,
  LiveRegion,
  ReorderItem,
  Stack,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { stepName } from "./format";
import type { FlightPlan, PlanStep } from "./plan";
import {
  readFlightPlanSet,
  subscribeFlightPlanSet,
  updatePlan,
  useFlightPlanChangeBlock,
} from "./planStore";

/**
 * The plan with one step moved to `to`, its index among the plan's saved steps
 * once moved. `to` is held within the list, and the plan comes back unchanged
 * when it has no such step.
 */
export function moveStep(
  plan: FlightPlan,
  stepId: string,
  to: number,
): FlightPlan {
  const from = plan.steps.findIndex((s) => s.id === stepId);
  if (from < 0) return plan;
  const target = Math.max(0, Math.min(plan.steps.length - 1, to));
  if (target === from) return plan;
  const steps = [...plan.steps];
  const [moved] = steps.splice(from, 1);
  steps.splice(target, 0, moved);
  return { ...plan, steps };
}

/** How close to the edge of its scroller, in CSS pixels, a drag starts scrolling it, and how far each frame. */
const SCROLL_EDGE = 40;
const SCROLL_STEP = 10;

function scrollerOf(el: Element | null | undefined): Element | undefined {
  for (let at = el?.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      at.scrollHeight > at.clientHeight
    ) {
      return at;
    }
  }
  return undefined;
}

/** What is announced when a step moves, by the numbers the list shows. */
const movedText = (from: number, to: number) => `Step ${from} moved to ${to}`;

/** A polite announcement, made again each time even when its words repeat. */
function useAnnouncement(): [ReactNode, (text: string) => void] {
  const [said, setSaid] = useState({ text: "", count: 0 });
  return [
    /* The trailing space alternates, so the same words said twice running are announced twice. */
    <LiveRegion key="said" visuallyHidden>
      {said.count % 2 === 0 ? said.text : `${said.text} `}
    </LiveRegion>,
    (text) => setSaid(({ count }) => ({ text, count: count + 1 })),
  ];
}

/** A drag under way: the step, how far it is drawn from its place, and the gap it would drop into, before the movable step at `slot` or after the last. */
interface Drag {
  id: string;
  startY: number;
  offset: number;
  slot: number;
}

/**
 * A plan's steps as a list the operator can rearrange: by picking a step up
 * with a mouse or a finger, or with the up and down arrow keys on a focused
 * step. Each move is announced. A pinned step stays at the head of the list and
 * cannot be moved.
 */
export function StepList({
  steps,
  onMove,
  gap,
  locked = false,
  children,
}: {
  /** The steps as shown, pinned ones first. */
  steps: readonly PlanStep[];
  /** Moves a step to `to`, its index among the steps that are not pinned. */
  onMove: (stepId: string, to: number) => void;
  gap: "related-compact" | "related-dense";
  /** Leaves every step where it is, such as on a screen that cannot change plans. */
  locked?: boolean;
  /** Draws one step, at its place in `steps`. */
  children: (index: number) => ReactNode;
}) {
  const movable = steps.filter((s) => s.pinned === undefined).map((s) => s.id);
  const pinned = steps.length - movable.length;
  const hintId = useId();
  const items = useRef(new Map<string, HTMLDivElement>());
  const refocus = useRef<string>(undefined);
  const [announcement, announce] = useAnnouncement();
  const [drag, setDrag] = useState<Drag>();
  const pointerY = useRef(0);

  const order = movable.join("\n");
  /* A moved step is lifted out of the document and put back, which drops its focus. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the order changes, which on a joined screen is after the main screen answers.
  useLayoutEffect(() => {
    const wanted = refocus.current;
    if (wanted === undefined) return;
    refocus.current = undefined;
    items.current.get(wanted)?.focus();
  }, [order]);

  const move = (id: string, to: number) => {
    const from = movable.indexOf(id);
    if (locked || from < 0 || to < 0 || to >= movable.length || to === from)
      return;
    announce(movedText(pinned + from + 1, pinned + to + 1));
    onMove(id, to);
  };

  const slotAt = (y: number) =>
    movable.filter((id) => {
      const box = items.current.get(id)?.getBoundingClientRect();
      return box !== undefined && y > box.top + box.height / 2;
    }).length;

  const latest = useRef({ movable, move, slotAt });
  latest.current = { movable, move, slotAt };

  const dragged = drag?.id;
  useEffect(() => {
    if (dragged === undefined) return;
    const scroller = scrollerOf(items.current.get(dragged));
    const scrolledAtStart = scroller?.scrollTop ?? 0;
    /* The step follows the pointer as far as the ends of the list. */
    const offsetAt = (y: number, startY: number) => {
      const box = (id: string | undefined) =>
        items.current.get(id ?? "")?.getBoundingClientRect();
      const own = box(dragged);
      const first = box(latest.current.movable[0]);
      const last = box(latest.current.movable.at(-1));
      if (!own || !first || !last) return 0;
      const by = y - startY + (scroller?.scrollTop ?? 0) - scrolledAtStart;
      return Math.max(
        first.top - own.top,
        Math.min(last.bottom - own.bottom, by),
      );
    };
    const follow = () => {
      const slot = latest.current.slotAt(pointerY.current);
      setDrag((d) => {
        if (!d) return d;
        const offset = offsetAt(pointerY.current, d.startY);
        return d.slot === slot && d.offset === offset
          ? d
          : { ...d, slot, offset };
      });
    };
    const onPointerMove = (e: PointerEvent) => {
      pointerY.current = e.clientY;
      follow();
    };
    const onPointerUp = (e: PointerEvent) => {
      const slot = latest.current.slotAt(e.clientY);
      const from = latest.current.movable.indexOf(dragged);
      setDrag(undefined);
      latest.current.move(dragged, slot > from ? slot - 1 : slot);
    };
    const cancel = () => setDrag(undefined);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /* Escape ends the drag alone, and does not also close what holds the list. */
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };
    let frame = 0;
    const scroll = () => {
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        const by =
          pointerY.current < box.top + SCROLL_EDGE
            ? -SCROLL_STEP
            : pointerY.current > box.bottom - SCROLL_EDGE
              ? SCROLL_STEP
              : 0;
        if (by !== 0) scroller.scrollTop += by;
      }
      follow();
      frame = requestAnimationFrame(scroll);
    };
    frame = requestAnimationFrame(scroll);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [dragged]);

  const from = drag ? movable.indexOf(drag.id) : -1;
  /* A gap on either side of the dragged step would leave it where it is, so no marker is drawn there. */
  const slot =
    drag && drag.slot !== from && drag.slot !== from + 1
      ? drag.slot
      : undefined;
  return (
    <Stack gap={gap}>
      {steps.map((step, i) => {
        const at = movable.indexOf(step.id);
        const canMove = !locked && at >= 0 && movable.length > 1;
        const marker =
          slot === undefined || at < 0
            ? undefined
            : slot === at
              ? "before"
              : slot === movable.length && at === movable.length - 1
                ? "after"
                : undefined;
        return (
          <ReorderItem
            key={step.id}
            ref={(el) => {
              if (el) items.current.set(step.id, el);
              else items.current.delete(step.id);
            }}
            gap={gap}
            lifted={drag?.id === step.id}
            offset={drag?.id === step.id ? drag.offset : undefined}
            drop={marker}
            {...(canMove
              ? {
                  onPickUp: (y: number) => {
                    pointerY.current = y;
                    setDrag({ id: step.id, startY: y, offset: 0, slot: at });
                  },
                  role: "group",
                  tabIndex: 0,
                  "aria-label": `Step ${i + 1}: ${stepName(step)}`,
                  "aria-describedby": hintId,
                  "aria-keyshortcuts": "ArrowUp ArrowDown",
                  onKeyDown: (e) => {
                    /* A control inside the step keeps its own arrow keys. */
                    if (e.target !== e.currentTarget) return;
                    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
                      return;
                    const by =
                      e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                    if (by === 0) return;
                    /* At an end of the list the key still must not scroll what holds it. */
                    e.preventDefault();
                    if (at + by < 0 || at + by >= movable.length) return;
                    refocus.current = step.id;
                    move(step.id, at + by);
                  },
                }
              : {})}
          >
            {children(i)}
          </ReorderItem>
        );
      })}
      <VisuallyHidden id={hintId} hidden>
        Press the up or down arrow key to move this step
      </VisuallyHidden>
      {announcement}
    </Stack>
  );
}

/**
 * Move up and Move down for one step, in the step's own dialog, each disabled
 * where the step cannot go further. Draws nothing for a pinned step, for the
 * only step that can move, or while this screen cannot change plans.
 */
export function MoveStep({
  planId,
  stepId,
  pinned,
}: {
  planId: string;
  stepId: string;
  /** How many pinned steps the list shows above the plan's own, which its step numbers count. */
  pinned: number;
}) {
  /* Read straight from the store, since a dialog may be drawn outside the telemetry provider. */
  const { plans } = useSyncExternalStore(
    subscribeFlightPlanSet,
    readFlightPlanSet,
    readFlightPlanSet,
  );
  const steps = plans.find((p) => p.id === planId)?.steps ?? [];
  const [announcement, announce] = useAnnouncement();
  const blocked = useFlightPlanChangeBlock() !== undefined;
  const at = steps.findIndex((s) => s.id === stepId);
  if (blocked || at < 0 || steps.length < 2) return null;
  const move = (to: number) => {
    announce(movedText(pinned + at + 1, pinned + to + 1));
    updatePlan(planId, (p) => moveStep(p, stepId, to));
  };
  return (
    <Inline gap="related-compact">
      <Button
        variant="ghost"
        disabled={at === 0}
        disabledReason={
          pinned > 0 ? "The steps above it are fixed" : "Already the first step"
        }
        onClick={() => move(at - 1)}
      >
        Move up
      </Button>
      <Button
        variant="ghost"
        disabled={at === steps.length - 1}
        disabledReason="Already the last step"
        onClick={() => move(at + 1)}
      >
        Move down
      </Button>
      {announcement}
    </Inline>
  );
}
