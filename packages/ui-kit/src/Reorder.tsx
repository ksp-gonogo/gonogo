import {
  type ComponentPropsWithoutRef,
  forwardRef,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import styled, { createGlobalStyle } from "styled-components";
import { GAP_VAR, type GapToken } from "./scales";

/** How long, in milliseconds, a press is held still before it picks an entry up. */
const HOLD_MS = 400;

/** How far, in CSS pixels, a press may stray and still count as held still. */
const HOLD_TOLERANCE = 8;

/** What takes a press for itself, so a press on it never picks the entry up. */
const CONTROLS = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "audio",
  "video",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='button']",
  "[role='link']",
  "[role='slider']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='tab']",
].join(",");

/** Whether the press is on a control inside the entry. Words that only take focus to show a tooltip are not one. */
function onControl(entry: Element, target: Element): boolean {
  const control = target.closest(CONTROLS);
  return control !== null && entry.contains(control);
}

/** Whether the point is over words written directly in `target`. */
function overText(target: Element, x: number, y: number): boolean {
  const range = document.createRange();
  for (const node of target.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects?.() ?? []) {
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Watches an entry for the press that picks it up, and marks the entry while
 * the pointer is over words, so that they keep the cursor for text. Returns the
 * function that stops watching.
 */
function watchPress(
  entry: HTMLElement,
  pickUp: (clientY: number) => void,
): () => void {
  let release: (() => void) | undefined;
  let pointer: string | undefined;
  let held = false;
  /* Set by a press on an entry that was not focused, until that press is over. */
  let pressFocus = false;

  /* A press leaves the arrow keys to scrolling: only a keyboard leaves the entry focused. */
  const unfocus = () => {
    if (pressFocus && document.activeElement === entry) entry.blur();
  };
  /* A tap focuses the entry only after the finger has lifted, so the click is where that focus is given back. */
  const click = () => {
    unfocus();
    pressFocus = false;
  };

  const pick = (clientY: number) => {
    held = true;
    window.getSelection()?.removeAllRanges();
    pickUp(clientY);
  };

  const down = (e: PointerEvent) => {
    release?.();
    const target = e.target;
    if (e.button !== 0 || e.isPrimary === false) return;
    if (!(target instanceof Element) || !entry.contains(target)) return;
    if (onControl(entry, target)) return;
    pointer = e.pointerType || "mouse";
    const startX = e.clientX;
    const startY = e.clientY;
    /* A mouse on the entry's blank ground drags at once. On words it selects them unless held still, and a finger or pen scrolls unless held still. */
    const grabs = pointer === "mouse" && !overText(target, startX, startY);
    /* Stops a drag from blank ground selecting the words it passes over. */
    if (grabs) e.preventDefault();
    pressFocus = document.activeElement !== entry;
    let y = startY;
    /* Set once a press has moved to select or scroll, and can no longer pick the entry up. */
    let passedOver = false;
    const timer = window.setTimeout(() => pick(y), HOLD_MS);
    const move = (m: PointerEvent) => {
      y = m.clientY;
      if (held) {
        window.getSelection()?.removeAllRanges();
        return;
      }
      if (passedOver) return;
      if (Math.hypot(m.clientX - startX, y - startY) <= HOLD_TOLERANCE) return;
      window.clearTimeout(timer);
      if (grabs) pick(y);
      else passedOver = true;
    };
    const up = () => {
      unfocus();
      release?.();
    };
    /* While held, nothing the pointer passes over is selected. */
    const select = (s: Event) => {
      if (held) s.preventDefault();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    document.addEventListener("selectstart", select);
    release = () => {
      release = undefined;
      held = false;
      pointer = undefined;
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      document.removeEventListener("selectstart", select);
    };
  };

  const hover = (e: PointerEvent) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    entry.toggleAttribute(
      "data-over-text",
      overText(target, e.clientX, e.clientY),
    );
  };
  /* A page may only stop a touch from scrolling it through a listener that is not passive. */
  const touchMove = (e: TouchEvent) => {
    if (held && e.cancelable) e.preventDefault();
  };
  /* A long touch would otherwise open the browser's own menu over the entry. */
  const menu = (e: Event) => {
    if (pointer && pointer !== "mouse") e.preventDefault();
  };

  entry.addEventListener("pointerdown", down);
  entry.addEventListener("pointermove", hover);
  entry.addEventListener("touchmove", touchMove, { passive: false });
  entry.addEventListener("contextmenu", menu);
  entry.addEventListener("click", click);
  return () => {
    release?.();
    entry.removeAttribute("data-over-text");
    entry.removeEventListener("pointerdown", down);
    entry.removeEventListener("pointermove", hover);
    entry.removeEventListener("touchmove", touchMove);
    entry.removeEventListener("contextmenu", menu);
    entry.removeEventListener("click", click);
  };
}

/**
 * Props for {@link ReorderItem}: the entry, and its part in a drag. Any other
 * `div` attribute passes through. Useful for showing the operator which entry
 * is being dragged and where it would be dropped. Used by {@link ReorderItem}.
 *
 * @category Layout
 */
export interface ReorderItemProps extends ComponentPropsWithoutRef<"div"> {
  /** Draws the drop marker above or below this entry. Absent draws none. */
  drop?: "before" | "after";
  /** Raises the entry while it is the one being dragged. */
  lifted?: boolean;
  /** How far, in CSS pixels down the page, a lifted entry is drawn from its place, so that it follows the pointer. */
  offset?: number;
  /**
   * Lets the entry be picked up, and is called when it is, with the pointer's
   * `clientY`. The caller then follows the pointer until it is released.
   * Absent leaves the entry where it is.
   */
  onPickUp?: (clientY: number) => void;
  /** The gap of the list the entry sits in, so the marker is drawn midway between two entries. */
  gap: GapToken;
  /** The entry. */
  children?: ReactNode;
}

/**
 * One entry of a list the operator can rearrange, with the line that marks
 * where a dragged entry would be dropped. Useful for showing the operator the
 * new place before the entry is moved there. Used by the Flight Plan's steps.
 *
 * With `onPickUp` the whole entry is picked up, apart from the controls inside
 * it. A mouse drags it from anywhere but its words, where it shows a grab
 * cursor; holding a mouse or a finger still for 400 ms picks it up from
 * anywhere. A mouse dragged across words selects them, and a finger that moves
 * before then scrolls. Words in the entry cannot be selected by touch.
 *
 * It moves nothing itself, and it has no keyboard path of its own: give the
 * entry a `tabIndex`, an accessible name and keys that move it, and offer
 * buttons that do the same.
 *
 * @example
 * ```tsx
 * import { ReorderItem, Stack } from "@ksp-gonogo/ui-kit";
 *
 * <Stack gap="related-compact">
 *   <ReorderItem gap="related-compact" lifted offset={24}>
 *     Launch
 *   </ReorderItem>
 *   <ReorderItem gap="related-compact" drop="after">
 *     Reach orbit
 *   </ReorderItem>
 * </Stack>
 * ```
 *
 * @category Layout
 */
export const ReorderItem = forwardRef<HTMLDivElement, ReorderItemProps>(
  function ReorderItem(
    { drop, lifted = false, offset = 0, onPickUp, gap, children, ...rest },
    ref,
  ) {
    const entry = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => entry.current as HTMLDivElement, []);
    const pickUp = useRef(onPickUp);
    pickUp.current = onPickUp;
    const grabbable = onPickUp !== undefined;
    useEffect(() => {
      if (!grabbable || !entry.current) return;
      return watchPress(entry.current, (y) => pickUp.current?.(y));
    }, [grabbable]);
    return (
      <Entry
        ref={entry}
        data-drop={drop}
        data-grabbable={grabbable || undefined}
        $gap={gap}
        {...rest}
      >
        {lifted ? <Dragging /> : null}
        <Body
          data-lifted={lifted || undefined}
          style={lifted ? { transform: `translateY(${offset}px)` } : undefined}
        >
          {children}
        </Body>
      </Entry>
    );
  },
);

/* The pointer leaves the entry's own ground as it drags, so the cursor is set for the whole page. */
const Dragging = createGlobalStyle`
  * {
    cursor: grabbing !important;
    user-select: none !important;
  }
`;

const Body = styled.div`
  &[data-lifted] {
    position: relative;
    z-index: var(--z-sticky);
    background: var(--color-surface-panel);
    border-radius: var(--radius-regular);
    outline: var(--border-width-hairline) solid var(--color-focus);
    pointer-events: none;
  }
`;

const Entry = styled.div<{ $gap: GapToken }>`
  position: relative;
  &[data-grabbable] {
    cursor: grab;
  }
  &[data-grabbable][data-over-text] {
    cursor: auto;
  }
  @media (pointer: coarse) {
    &[data-grabbable] {
      user-select: none;
      -webkit-touch-callout: none;
    }
  }
  &:focus-visible {
    outline: var(--border-width-strong) solid var(--color-focus);
    outline-offset: var(--border-width-strong);
    border-radius: var(--radius-regular);
  }
  &[data-drop]::after {
    content: "";
    position: absolute;
    left: 0;
    right: 0;
    z-index: calc(var(--z-sticky) + 1);
    height: var(--border-width-strong);
    background: var(--color-focus);
    pointer-events: none;
  }
  &[data-drop="before"]::after {
    top: calc(${({ $gap }) => GAP_VAR[$gap]} / -2 - var(--border-width-hairline));
  }
  &[data-drop="after"]::after {
    bottom: calc(
      ${({ $gap }) => GAP_VAR[$gap]} / -2 - var(--border-width-hairline)
    );
  }
`;
