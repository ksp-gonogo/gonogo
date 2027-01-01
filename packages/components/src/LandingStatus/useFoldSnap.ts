import { type RefObject, useLayoutEffect, useRef } from "react";

/** How far up from a scroller's bottom edge its overflow glow dims what is drawn under it. */
const GLOW_BAND_PX = 24;

/** The boxes a stack lays out, looking through wrappers that draw no box of their own, each of which is added to `wrappers` when given. */
export function boxesOf(parent: Element, wrappers?: Element[]): HTMLElement[] {
  return Array.from(parent.children).flatMap((child) => {
    if (getComputedStyle(child).display !== "contents") {
      return [child as HTMLElement];
    }
    wrappers?.push(child);
    return boxesOf(child, wrappers);
  });
}

/** How far down an element in the scroller `within` is drawn from its place, by the `translate` styles that are moving it and what holds it, px. */
function shiftOf(el: HTMLElement, within: Element): number {
  let down = 0;
  for (
    let at: HTMLElement | null = el;
    at && at !== within;
    at = at.parentElement
  )
    down += Number.parseFloat(at.style.translate?.split(" ")[1] ?? "") || 0;
  return down;
}

/**
 * Keeps the overflow glow of the scroller around `window` off every readout in
 * the stack `wrapper` holds at rest: the first box the glow would reach is moved down to the scroller's
 * fold, so the glow sits over empty space and what lies past the fold reads as
 * a continuation. `wrapper` is a plain element around the stack's own element and `window` the element inside the scroller. A stack that fits, or whose boxes all start past the fold, is
 * left alone. The offset is a margin set on that one box and cleared each pass.
 */
export function useFoldSnap(
  wrapper: RefObject<HTMLElement>,
  window: RefObject<HTMLElement>,
  enabled: boolean,
): void {
  const watch = useRef<Watch | null>(null);

  /*
   * Runs after every commit but only compares elements: the stack is re-measured when something it
   * lays out changes size, which the observers report, rather than on every render, since measuring
   * straight after a render forces the browser to lay the whole window out again.
   */
  useLayoutEffect(() => {
    const root = wrapper.current?.firstElementChild ?? null;
    const content = window.current;
    const box = content?.parentElement ?? null;
    const current = watch.current;
    if (
      current?.root === root &&
      current.content === content &&
      current.box === box &&
      current.enabled === enabled
    ) {
      return;
    }
    current?.stop();
    watch.current =
      root && content && box ? startWatch(root, content, box, enabled) : null;
  });

  useLayoutEffect(
    () => () => {
      watch.current?.stop();
      watch.current = null;
    },
    [],
  );
}

interface Watch {
  root: Element;
  content: Element;
  box: Element;
  enabled: boolean;
  stop: () => void;
}

/**
 * Settles the stack in `root` against the fold of the scroller `box` whenever the scroller, the
 * stack, any box in the stack, or anything between the stack and the scroller changes size, and
 * whenever a box is added or removed.
 */
function startWatch(
  root: Element,
  content: Element,
  box: Element,
  enabled: boolean,
): Watch {
  let pushed: HTMLElement | undefined;
  const settle = () => {
    if (pushed) pushed.style.marginTop = "";
    pushed = undefined;
    if (!enabled) return;
    const fold = box.clientHeight;
    if (fold === 0 || box.scrollHeight <= fold) return;
    const origin = box.getBoundingClientRect().top - box.scrollTop;
    for (const el of boxesOf(root)) {
      const { top: drawnAt, height } = el.getBoundingClientRect();
      const top = drawnAt - shiftOf(el, box);
      if (height === 0) continue;
      if (top - origin + height <= fold - GLOW_BAND_PX) continue;
      if (top - origin < fold) {
        el.style.marginTop = `${fold - (top - origin)}px`;
        pushed = el;
      }
      return;
    }
  };
  settle();
  if (!enabled) return { root, content, box, enabled, stop: () => {} };

  /*
   * Settled on the next frame rather than inside the callback that reports the
   * sizes: the margin changes the height of the stack, which the scroller around
   * it watches too, and a size changed from inside that callback is an error in
   * the browser.
   */
  let frame: number | undefined;
  const settleNext = () => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      settle();
    });
  };
  const resized = new ResizeObserver(settleNext);
  /* A box newly observed is reported at once, which is what settles the stack after a box is added. */
  const changed = new MutationObserver(() => observeAll());
  const observeAll = () => {
    resized.disconnect();
    changed.disconnect();
    resized.observe(box);
    /*
     * The stack moves down the scroller when anything laid out before it grows, and overflows it
     * when anything after it does, and neither need resize a box in the stack. So everything beside
     * the stack is watched, at each level up to the scroller. The elements that hold the stack are
     * not: the margin a pass sets resizes each of them, and a size changed from inside the callback
     * that reports sizes is an error in the browser.
     */
    for (let el = root; el !== box; el = el.parentElement ?? box) {
      const parent = el.parentElement;
      if (!parent) break;
      for (const beside of parent.children) {
        if (beside !== el) resized.observe(beside);
      }
      changed.observe(parent, { childList: true });
    }
    const wrappers: Element[] = [root];
    for (const el of boxesOf(root, wrappers)) resized.observe(el);
    for (const el of wrappers) changed.observe(el, { childList: true });
  };
  observeAll();
  return {
    root,
    content,
    box,
    enabled,
    stop: () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resized.disconnect();
      changed.disconnect();
      if (pushed) pushed.style.marginTop = "";
    },
  };
}
