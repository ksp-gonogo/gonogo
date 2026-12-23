import {
  type CSSProperties,
  cloneElement,
  type FocusEvent,
  forwardRef,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styled, { createGlobalStyle } from "styled-components";
import { FOCUS_RESTORE_ATTRIBUTE } from "./focusRestore";

/** Where the tip sits, in viewport pixels: below its anchor, or above it where the anchor is low on the screen. */
interface Placement {
  top: number;
  left: number;
  above: boolean;
  anchorTop: number;
}

/** Anchors with less than this much viewport below them put their tip above. */
const ROOM_BELOW_PX = 120;

/** An anchor with less than this much viewport above it puts its tip below, whatever its placement asks. */
const ROOM_ABOVE_PX = 48;

/** How long the pointer rests on an anchor before its tip opens, so a pointer passing over controls on its way elsewhere opens none. */
const OPEN_DELAY_MS = 600;

/** How long the pointer may spend crossing from an anchor to its tip before the tip closes. */
const CROSSING_MS = 120;

/** The tips showing now, each with the element it describes, so a tip can give way to one on an element inside its own. */
const openTips = new Set<{ anchor: Element; close: () => void }>();

/** A name or description reduced to its words, so punctuation cannot make two phrasings of one thing differ. */
const words = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * The handlers and data attribute to spread onto the element the tip describes.
 * Useful for opening a tip when the operator points at or focuses the element.
 * Returned as `anchor` by {@link useTooltip}.
 *
 * @category Floating
 */
export interface TooltipAnchorProps {
  /** Readies the tip to open when the pointer then moves over the element; a finger touching down does not. */
  onPointerEnter?: (event: {
    currentTarget: Element;
    pointerType?: string;
  }) => void;
  /** Opens the tip once the pointer has moved onto the element and rested about 0.6 seconds. An element drawn under a pointer that does not move opens none. */
  onPointerMove?: (event: {
    currentTarget: Element;
    pointerType?: string;
  }) => void;
  /** Closes the tip shortly after the pointer leaves, unless it moves onto the tip. */
  onPointerLeave?: () => void;
  /** Closes the tip on a mouse or pen press, so it never covers what is being pressed. A finger's press leaves it as it is. */
  onPointerDown?: (event: { pointerType?: string }) => void;
  /** Ends the press, so the next keyboard focus can open the tip again. A finger lifting off the anchor opens the tip, or closes it when it is already open. */
  onPointerUp?: (event: {
    currentTarget: Element;
    pointerType?: string;
  }) => void;
  /** Opens the tip on keyboard focus; the focus a press gives does not. */
  onFocus?: (event: FocusEvent<Element>) => void;
  /** Closes the tip when focus leaves, unless the pointer still holds it open. */
  onBlur?: () => void;
  /** The tip's text, on the element itself. Absent while there is no tip. */
  "data-tooltip"?: string;
}

/**
 * What {@link useTooltip} returns: props for the anchor, and the tip to render
 * beside it. Useful for explaining a control or figure to the operator in a tip
 * drawn where the caller chooses.
 *
 * @category Floating
 */
export interface UseTooltipResult {
  /** Props to spread on the element the tip belongs to. */
  anchor: TooltipAnchorProps;
  /** The tip itself, portalled to the document body; render it anywhere beside the anchor. */
  tip: ReactNode;
}

/**
 * The kit's tip for `text`: padded, rounded, drawn over everything, and
 * placed below its anchor inside the viewport, so a clipping or scrolling
 * ancestor never cuts it off. Useful for giving the operator the words behind
 * an icon or abbreviation when the tip needs its own placement. Used by the
 * communications addressee control. It opens once the pointer has rested on the anchor for about 0.6 seconds, or at once when
 * the anchor has keyboard focus, and closes on a press of the anchor or anywhere outside the tip, on Escape (from anywhere on the page), scroll or resize. On a touch screen a tap on the anchor opens it and a second tap on the anchor, a tap anywhere else, Escape or scroll closes it. The pointer can move onto the tip, which stays open while it is hovered and while its text is held or selected, so the operator can copy it.
 *
 * The tip is hidden from the accessibility tree, so the anchor must already
 * say the same thing to a screen reader (in its text, an `aria-label` or a
 * visually hidden span); {@link Tooltip} does this for any element. The
 * anchor must be focusable for the keyboard to open the tip. `null` or empty
 * text gives an inert anchor and no tip.
 *
 * @example
 * ```tsx
 * function Figure({ caption, children }: { caption: string | null; children: ReactNode }) {
 *   const { anchor, tip } = useTooltip(caption);
 *   return (
 *     <span {...anchor}>
 *       {children}
 *       {caption && <VisuallyHidden>, {caption}</VisuallyHidden>}
 *       {tip}
 *     </span>
 *   );
 * }
 * ```
 *
 * @category Floating
 */
export function useTooltip(text: string | null | undefined): UseTooltipResult {
  return useTooltipAt(text, "below");
}

/** {@link useTooltip} with a preferred side: `"above"` stands the tip over its anchor where there is room, so it covers nothing below the anchor. */
function useTooltipAt(
  text: string | null | undefined,
  placement: "below" | "above",
): UseTooltipResult {
  const [at, setAt] = useState<Placement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tipHovered, setTipHovered] = useState(false);
  // Set while the operator holds a press inside the tip or has text of it selected, so the tip stays to be read and copied.
  const [pinned, setPinned] = useState(false);
  // Set by a finger's tap on the anchor, which holds the tip open until a tap elsewhere.
  const [tapped, setTapped] = useState(false);
  const placedOn = useRef<Element | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const holding = useRef(false);
  const pressed = useRef(false);
  // Set from the pointer's arrival until it first moves over the anchor.
  const entered = useRef(false);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const entering = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = text != null && text !== "" ? text : null;
  const open =
    at !== null && (hovered || focused || tipHovered || pinned || tapped);
  const cancelLeave = useCallback(() => {
    if (leaving.current !== null) clearTimeout(leaving.current);
    leaving.current = null;
    if (entering.current !== null) clearTimeout(entering.current);
    entering.current = null;
  }, []);
  const close = useCallback(() => {
    cancelLeave();
    setAt(null);
    setHovered(false);
    setFocused(false);
    setTipHovered(false);
    setPinned(false);
    setTapped(false);
    holding.current = false;
  }, [cancelLeave]);

  // Only the innermost tip shows: a tip on a control inside a tipped cell replaces the cell's tip rather than sitting under it.
  useEffect(() => {
    const anchor = placedOn.current;
    if (!open || anchor === null) return;
    const entry = { anchor, close };
    for (const other of openTips) {
      if (other.anchor === anchor) continue;
      if (other.anchor.contains(anchor)) other.close();
      // Both opened in one batch, and the inner one's effect ran first.
      if (anchor.contains(other.anchor)) {
        close();
        return;
      }
    }
    openTips.add(entry);
    return () => {
      openTips.delete(entry);
    };
  }, [open, close]);

  // Lets go once the press is over and no text of the tip is selected any more.
  useEffect(() => {
    if (!pinned) return;
    const settle = () => {
      const selection = document.getSelection();
      const inTip =
        selection !== null &&
        !selection.isCollapsed &&
        tipRef.current?.contains(selection.anchorNode) === true;
      if (!holding.current && !inTip) setPinned(false);
    };
    const release = () => {
      holding.current = false;
      settle();
    };
    document.addEventListener("pointerup", release);
    document.addEventListener("selectionchange", settle);
    return () => {
      document.removeEventListener("pointerup", release);
      document.removeEventListener("selectionchange", settle);
    };
  }, [pinned]);

  // A press outside both the anchor and the tip dismisses the tip, whatever opened it.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (placedOn.current?.contains(target)) return;
      if (tipRef.current?.contains(target)) return;
      close();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open, close]);

  // The pointer gets a moment to cross onto the tip before the anchor's leave closes it.
  const leaveSoon = useCallback(() => {
    cancelLeave();
    leaving.current = setTimeout(() => {
      leaving.current = null;
      setHovered(false);
      setTipHovered(false);
    }, CROSSING_MS);
  }, [cancelLeave]);

  useEffect(() => cancelLeave, [cancelLeave]);

  /*
   * An anchor with no text carries no handlers, so the pointer leaving it goes
   * unseen. Everything held is let go with the text, the running open delay
   * included, or the tip would open by itself when the text comes back.
   */
  useEffect(() => {
    if (shown !== null) return;
    pressed.current = false;
    close();
  }, [shown, close]);

  // A tip placed once goes stale when the page under it moves.
  useEffect(() => {
    if (at === null) return;
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [at, close]);

  /*
   * WCAG 1.4.13: Escape dismisses the tip wherever focus or the pointer is. It
   * listens in the capture phase on the document and stops the key there, so an
   * enclosing dialog's own Escape handler does not also close the dialog.
   */
  // Only while a tip is showing: an anchor whose text has gone has nothing to dismiss, and must not take the key from its own handler.
  useEffect(() => {
    if (!open || shown === null) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, shown, close]);

  if (shown === null) return { anchor: {}, tip: null };

  const place = (element: Element) => {
    placedOn.current = element;
    const box = element.getBoundingClientRect();
    setAt({
      top: box.bottom,
      left: box.left,
      above:
        placement === "above"
          ? box.top >= ROOM_ABOVE_PX
          : window.innerHeight - box.bottom < ROOM_BELOW_PX,
      anchorTop: box.top,
    });
  };

  return {
    anchor: {
      "data-tooltip": shown,
      onPointerEnter: (event) => {
        if (event.pointerType === "touch") return;
        cancelLeave();
        entered.current = true;
      },
      /*
       * The delay starts on the first move, never on the enter: an anchor drawn
       * under a resting pointer, such as in a dialog opened by a key, gets an
       * enter alone, and a tip nobody pointed at would take the dialog's Escape.
       */
      onPointerMove: (event) => {
        if (event.pointerType === "touch" || !entered.current) return;
        entered.current = false;
        const anchor = event.currentTarget;
        entering.current = setTimeout(() => {
          entering.current = null;
          place(anchor);
          setHovered(true);
        }, OPEN_DELAY_MS);
      },
      onPointerLeave: () => {
        entered.current = false;
        leaveSoon();
      },
      onPointerDown: (event) => {
        entered.current = false;
        pressed.current = true;
        if (event.pointerType === "touch") return;
        close();
      },
      onPointerUp: (event) => {
        pressed.current = false;
        if (event.pointerType !== "touch") return;
        if (tapped) {
          close();
          return;
        }
        place(event.currentTarget);
        setTapped(true);
      },
      onFocus: (event) => {
        // A pointer press focuses its target too; only keyboard focus opens the tip on its own.
        if (pressed.current) return;
        if (document.documentElement.hasAttribute(FOCUS_RESTORE_ATTRIBUTE))
          return;
        place(event.currentTarget);
        setFocused(true);
      },
      onBlur: () => {
        setFocused(false);
        if (!hovered && !tipHovered && !tapped) setAt(null);
      },
    },
    tip: open
      ? createPortal(
          <TipBody
            ref={tipRef}
            at={at}
            text={shown}
            onPress={() => {
              holding.current = true;
              setPinned(true);
            }}
            onPointerEnter={() => {
              cancelLeave();
              setTipHovered(true);
            }}
            onPointerLeave={leaveSoon}
          />,
          document.body,
        )
      : null,
  };
}

const TipBody = forwardRef<
  HTMLDivElement,
  {
    at: Placement;
    text: string;
    onPress: () => void;
    onPointerEnter: () => void;
    onPointerLeave: () => void;
  }
>(function TipBody({ at, text, onPress, onPointerEnter, onPointerLeave }, ref) {
  const position: CSSProperties = at.above
    ? { bottom: window.innerHeight - at.anchorTop }
    : { top: at.top };
  return (
    <Tooltip__Body
      ref={ref}
      aria-hidden="true"
      data-tooltip-tip=""
      data-above={at.above ? "" : undefined}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      // The tip is a React child of its anchor, so a press in it would otherwise reach the anchor's own handlers and close the tip, or click whatever the anchor sits in.
      onPointerDown={(event) => {
        event.stopPropagation();
        onPress();
      }}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      style={
        {
          ...position,
          left: at.left,
          "--tip-left": `${at.left}px`,
        } as CSSProperties
      }
    >
      {text}
    </Tooltip__Body>
  );
});

/**
 * The props of {@link Tooltip}: the tip's text and the one element it
 * describes. Useful for explaining a control or figure to the operator without
 * taking room on the tile. Taken by {@link Tooltip}.
 *
 * @category Floating
 */
export interface TooltipProps {
  /** What the tip says. `null` or empty leaves the child untouched. */
  text: string | null | undefined;
  /** The one element the tip describes. It must forward its props to a DOM element. */
  children: ReactElement<Record<string, unknown>>;
  /**
   * Makes the child a tab stop, so the keyboard can reach a tip on an element
   * that is not a control (a readout, a badge). Leave it off on a button,
   * link or input, which is focusable already.
   */
  focusable?: boolean;
  /**
   * Whether the text is also given to assistive technology as the child's
   * `aria-description`. Defaults to `true`. Set `false` where the child already
   * says the same words in its own text, as a tab does whose tip only shows a
   * label that truncates, or where the child is hidden from assistive
   * technology.
   */
  announce?: boolean;
  /**
   * Which side of the child the tip stands on. Defaults to `"below"`. `"above"`
   * suits a child that sits over the content the tip would otherwise cover, such
   * as a tile's drag handle over its title; it falls back to below where the
   * child is too near the top of the screen to leave room.
   */
  placement?: "below" | "above";
}

/** The child's own handler, if it has one, then the tip's. */
function joined<Args extends unknown[]>(
  own: unknown,
  ours: ((...args: Args) => void) | undefined,
): (...args: Args) => void {
  return (...args) => {
    if (typeof own === "function") own(...args);
    ours?.(...args);
  };
}

/**
 * A tip for any element, in place of the browser's `title` attribute: themed,
 * opened by pointer or keyboard focus, dismissed by Escape, and announced as
 * the element's description. Useful for explaining a control or figure to the
 * operator without taking room on the tile. Used by the settings and alarms
 * buttons. The text is also set as the child's
 * `aria-description`, so a screen reader hears it without the tip being open
 * and no hidden text is added to the page. Where the child already carries the
 * same words in its `aria-label`, nothing is added.
 *
 * It adds no wrapper: the handlers are merged onto the child itself.
 *
 * @example
 * ```tsx
 * <Tooltip text="Saves the game, then flies the vessel you pick">
 *   <Button onClick={open}>Fly vessel</Button>
 * </Tooltip>
 * ```
 *
 * @category Floating
 */
export function Tooltip({
  text,
  children,
  focusable = false,
  announce = true,
  placement = "below",
}: TooltipProps) {
  const { anchor, tip } = useTooltipAt(text, placement);
  // A fragment either way, so the child keeps its place in the tree, and its focus, when the text comes and goes.
  if (text == null || text === "") return <>{children}</>;

  const own = children.props;
  const label = own["aria-label"];
  const named =
    !announce ||
    (typeof label === "string" && words(label).includes(words(text)));

  return (
    <>
      {cloneElement(children, {
        "data-tooltip": text,
        onPointerEnter: joined(own.onPointerEnter, anchor.onPointerEnter),
        onPointerMove: joined(own.onPointerMove, anchor.onPointerMove),
        onPointerLeave: joined(own.onPointerLeave, anchor.onPointerLeave),
        onPointerDown: joined(own.onPointerDown, anchor.onPointerDown),
        onPointerUp: joined(own.onPointerUp, anchor.onPointerUp),
        onFocus: joined(own.onFocus, anchor.onFocus),
        onBlur: joined(own.onBlur, anchor.onBlur),
        "aria-description": named ? own["aria-description"] : text,
        tabIndex: focusable ? (own.tabIndex ?? 0) : own.tabIndex,
      })}
      {tip}
      {focusable && <TooltipFocusRing />}
    </>
  );
}

/** The kit focus ring for a non-control made focusable by {@link Tooltip}, in place of the browser default. */
const TooltipFocusRing = createGlobalStyle`
  [data-tooltip][tabindex]:not(button, a, input, select, textarea, summary):focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
`;

const Tooltip__Body = styled.div`
  position: fixed;
  z-index: var(--z-toast);
  margin-top: var(--offset-popover);
  max-width: min(18rem, calc(100vw - 2 * var(--offset-popover)));
  /* Pulled back inside the viewport when the anchor sits near its right edge. */
  translate: min(0px, calc(100vw - 100% - var(--offset-popover) - var(--tip-left, 0px)));
  padding: var(--inset-tooltip);
  background: var(--color-surface-raised);
  border: var(--border-width-hairline) solid var(--color-border-subtle);
  border-radius: var(--radius-floating);
  box-shadow: var(--shadow-popover);
  color: var(--color-text-primary);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-body);
  letter-spacing: calc(0.02em * var(--tracking-scale));
  white-space: pre-line;
  user-select: text;
  cursor: text;

  &[data-above] {
    margin-top: 0;
    margin-bottom: var(--offset-popover);
  }
`;
