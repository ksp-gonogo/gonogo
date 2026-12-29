import {
  Box,
  Button,
  Cluster,
  LiveRegion,
  Stack,
  Text,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styled from "styled-components";
import {
  bottomOf,
  bringIntoView,
  countOf,
  dialogIsUp,
  gapBeside,
  keptClear,
  placeCard,
  pointOf,
  type Rect,
  rectInSight,
  standClear,
} from "./target";
import { TOURS, type TourId } from "./tours";

const RING_PAD = 6;

/** Cuts these out of the shade round a ring whose corner is at `left`, `top`, so they show at full strength. */
const shadeWithout = (kept: readonly Rect[], left: number, top: number) =>
  kept.length === 0
    ? ""
    : `path(evenodd, "M-9999 -9999H9999V9999H-9999Z${kept
        .map(
          (r) =>
            `M${r.left - left} ${r.top - top}h${r.width}v${r.height}h${-r.width}Z`,
        )
        .join("")}")`;

/**
 * A guided tour: a card with one step's words beside a ring round the control
 * they are about. The page stays usable, so the operator can do what a step
 * says while it is up. The card steps aside while a dialog is open, and while
 * a screen too small for both has a banner to answer. Escape or Leave tour ends
 * it at any step.
 */
export function Tour({
  id,
  hosting,
  layouts,
  added,
  onEnd,
}: {
  id: TourId;
  /** Whether this screen hosts the game. */
  hosting: boolean;
  /** Whether this screen has any saved layout. */
  layouts: boolean;
  /** The id of the widget last added by hand, if one has been. */
  added?: string;
  onEnd: () => void;
}) {
  /* Kept for the whole tour, so a step is never added or lost part way through it. */
  const [steps] = useState(() =>
    TOURS[id].filter((s) => hosting || !s.hostOnly),
  );
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const last = index === steps.length - 1;
  const [body, setBody] = useState(() => pointOf(step).body);
  const [covered, setCovered] = useState(dialogIsUp);
  const [said, setSaid] = useState("");
  const card = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const dashboard = useRef({ layouts, added });
  dashboard.current = { layouts, added };
  const titleId = useId();
  const bodyId = useId();

  const goTo = (next: number) => {
    setIndex(next);
    setSaid("");
    card.current?.focus({ preventScroll: true });
  };

  /* Focus comes to the card as the tour opens, and goes back where it was unless the operator has moved it since. */
  useEffect(() => {
    const before = document.activeElement;
    const opened = card.current;
    opened?.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      const left = at === document.body || opened?.contains(at);
      if (left && before instanceof HTMLElement) before.focus();
    };
  }, []);

  /* A target moves as tiles slide, the pane opens and the page scrolls, so the ring is placed on every frame, by style and without drawing the card again. */
  useLayoutEffect(() => {
    const had = step.nextOnNew ? countOf(step.nextOnNew) : 0;
    const before = dashboard.current;
    const goOn = (to: number) => {
      setIndex(to);
      /* The control just pressed can go with the step that was about it, and its focus with it. */
      if (document.activeElement === document.body)
        card.current?.focus({ preventScroll: true });
      setSaid(
        `${steps[to].title}. ${pointOf(steps[to], dashboard.current.added).body}`,
      );
    };
    let shown: HTMLElement | undefined;
    /* State is set only when it changes: React can draw the card again for a value it already has. */
    let wasAside: boolean | undefined;
    let words: string | undefined;
    let frame = 0;
    const stepAside = (aside: boolean) => {
      if (aside !== wasAside) setCovered(aside);
      wasAside = aside;
    };
    const follow = () => {
      frame = requestAnimationFrame(follow);
      if (dialogIsUp()) {
        stepAside(true);
        return;
      }
      const now = dashboard.current;
      if (step.nextOnNew && countOf(step.nextOnNew) > had) {
        goOn(index + 1);
        return;
      }
      if (step.nextOnce && now.added !== before.added) {
        goOn(1 + steps.findIndex((s) => s.nextOnce === "widget"));
        return;
      }
      if (step.nextOnce === "layouts" && now.layouts && !before.layouts) {
        goOn(index + 1);
        return;
      }
      const point = pointOf(step, now.added);
      if (point.body !== words) setBody(point.body);
      words = point.body;
      if (point.element !== shown) {
        shown?.removeAttribute("data-tour-now");
        shown = point.element;
        shown?.setAttribute("data-tour-now", "");
        if (shown) bringIntoView(shown);
      }
      const rect = shown && rectInSight(shown);
      const box = card.current;
      const mark = ring.current;
      if (!box || !mark) return;
      const size = { width: box.offsetWidth, height: box.offsetHeight };
      const view = { width: window.innerWidth, height: window.innerHeight };
      const kept = keptClear();
      const at = standClear(
        placeCard(
          rect,
          size,
          view,
          gapBeside(point.target),
          bottomOf(step.under),
        ),
        size,
        view,
        kept,
        rect,
      );
      stepAside(!at);
      if (!at) return;
      box.style.left = `${at.left}px`;
      box.style.top = `${at.top}px`;
      mark.hidden = !rect;
      if (!rect) return;
      /* Kept on the page, so a target at the edge of the screen has all four sides of the ring. */
      const left = Math.max(0, rect.left - RING_PAD);
      const top = Math.max(0, rect.top - RING_PAD);
      const right = Math.min(
        window.innerWidth,
        rect.left + rect.width + RING_PAD,
      );
      const bottom = Math.min(
        window.innerHeight,
        rect.top + rect.height + RING_PAD,
      );
      mark.style.left = `${left}px`;
      mark.style.top = `${top}px`;
      mark.style.width = `${right - left}px`;
      mark.style.height = `${bottom - top}px`;
      mark.style.clipPath = shadeWithout(kept, left, top);
    };
    follow();
    return () => {
      cancelAnimationFrame(frame);
      shown?.removeAttribute("data-tour-now");
    };
  }, [step, steps, index]);

  /* A dialog, menu or field that takes Escape for itself has already answered it, and a card that has stepped aside has nothing to leave. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!dialogIsUp() && !card.current?.hidden) onEnd();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEnd]);

  return createPortal(
    <>
      <LiveRegion visuallyHidden>{said}</LiveRegion>
      <Tour__Ring ref={ring} aria-hidden hidden={covered} />
      <Tour__Card
        ref={card}
        as="section"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        hidden={covered}
        data-tour-card={id}
      >
        <Box surface="raised" pad="popover" radius="floating" bordered>
          <Stack gap="related">
            <Cluster justify="between" align="baseline" gap="related">
              <Tour__Title id={titleId}>
                <Text size="lg" weight="semibold">
                  {step.title}
                </Text>
              </Tour__Title>
              <Text size="xs" level="muted">
                {`${index + 1} of ${steps.length}`}
              </Text>
            </Cluster>
            <Tour__Body id={bodyId}>
              <Text>{body}</Text>
            </Tour__Body>
            <Cluster justify="between" gap="related">
              {last ? (
                <span />
              ) : (
                <Button variant="ghost" onClick={onEnd}>
                  Leave tour
                </Button>
              )}
              <Cluster gap="related-compact">
                {index > 0 ? (
                  <Button onClick={() => goTo(index - 1)}>Back</Button>
                ) : null}
                <Button
                  variant="primary"
                  onClick={() => (last ? onEnd() : goTo(index + 1))}
                >
                  {last ? "Done" : "Next"}
                </Button>
              </Cluster>
            </Cluster>
          </Stack>
        </Box>
      </Tour__Card>
    </>,
    document.body,
  );
}

const Tour__Title = styled.h2`
  margin: 0;
`;

const Tour__Body = styled.p`
  margin: 0;
`;

/* Above a control's tooltip, which a tap leaves open on a touch screen. */
const Tour__Card = styled.div`
  position: fixed;
  z-index: calc(var(--z-toast) + 1);
  width: min(340px, calc(100vw - 24px));
  border-radius: var(--radius-floating);
  box-shadow: var(--shadow-overlay);
  &:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
  /* Still laid out, so its size is known when deciding whether there is room for it again. */
  &[hidden] {
    display: block;
    visibility: hidden;
  }
`;

/* Above the menu button, below a dialog. It takes no presses, so the control inside it still does. */
const Tour__Ring = styled.div`
  position: fixed;
  z-index: calc(var(--z-fab) + 1);
  pointer-events: none;
  border: 2px solid var(--color-focus);
  border-radius: var(--radius-floating);
  box-shadow: 0 0 0 100vmax
    color-mix(in srgb, var(--color-scrim) 30%, transparent);
  &[hidden] {
    display: none;
  }
`;
