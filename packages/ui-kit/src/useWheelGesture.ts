import { type RefObject, useEffect, useRef, useState } from "react";
import {
  createWheelGesture,
  type WheelGestureOptions,
  wheelZoomFactor,
} from "./wheelGesture";

/**
 * What a diagram does with one wheel event: the zoom ratio (above 1 zooms
 * in) and the pointer position in pixels from the element's top left. Return
 * `false` when the diagram is already at its limit in that direction, so the
 * rest of the gesture scrolls the page.
 *
 * @category Layout
 */
export type WheelZoomHandler = (
  factor: number,
  x: number,
  y: number,
) => boolean | undefined;

/**
 * Zooms a diagram from the mouse wheel only when the turn of the wheel began
 * with the pointer inside it. A scroll that began on the dashboard and carries
 * the pointer over the diagram keeps scrolling the dashboard, and so does a
 * pointer left still while the dashboard scrolls the diagram under it. Wheel
 * with the Ctrl or Cmd key held always zooms. A trackpad pinch zooms the
 * diagram while the diagram would take the wheel, and otherwise is the
 * browser's. Useful for letting an operator scroll a dashboard of diagrams
 * without the diagrams grabbing the wheel. Used by {@link usePanZoom}.
 *
 * `onZoom` must be memoised; `null` leaves the wheel unbound. The element
 * carries a non-passive wheel listener only while the diagram would take the
 * wheel or a modifier key is held, so a scroll of the dashboard is never held
 * back by one.
 *
 * @intent Published so an Uplink whose zoomable surface is not a plane of SVG, such as a canvas or a third-party viewer, follows the same wheel rule as every kit diagram.
 * @category Layout
 */
export function useWheelGesture<Zoomed extends HTMLElement>(
  ref: RefObject<Zoomed | null>,
  onZoom: WheelZoomHandler | null,
  options: WheelGestureOptions = {},
): void {
  const { quietMs } = options;
  const gesture = useRef(createWheelGesture({ quietMs }));
  useEffect(() => {
    gesture.current = createWheelGesture({ quietMs });
  }, [quietMs]);

  /*
   * The element is read back after every render, so a viewport that mounts
   * later, or is replaced by another node, is bound on the render that follows
   * instead of leaving the listener on a detached node.
   */
  const [el, setEl] = useState<Zoomed | null>(null);
  useEffect(() => {
    if (ref.current !== el) setEl(ref.current);
  });

  useEffect(() => {
    if (!el || !onZoom) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node && el.contains(target);

    // Sees every wheel, scroll and pointer move on the page, so a gesture that began elsewhere is known to have.
    let last: { x: number; y: number } | null = null;
    /*
     * With no position seen yet, the first pointer event cannot be told from the
     * browser repeating a stale position after content scrolled under it, so it
     * only records where the pointer is.
     */
    const moved = (x: number, y: number) =>
      last !== null && (Math.abs(x - last.x) >= 1 || Math.abs(y - last.y) >= 1);
    /*
     * A non-passive wheel listener makes the browser ask the main thread
     * before it scrolls anything under the pointer, so the element carries
     * one only while a wheel over it would be the diagram's: until the page
     * scrolls the diagram under a still pointer, and again once the pointer
     * really moves over it. A held Ctrl or Cmd key binds it too, since that
     * wheel always zooms.
     */
    let aimed = true;
    let modifier = false;
    let bound = false;
    const bind = () => {
      const want = aimed || modifier;
      if (want === bound) return;
      bound = want;
      if (want) el.addEventListener("wheel", handler, { passive: false });
      else el.removeEventListener("wheel", handler);
    };
    const trackWheel = (e: WheelEvent) => {
      last = { x: e.clientX, y: e.clientY };
      if (e.ctrlKey || e.metaKey) return;
      gesture.current.wheel(performance.now(), inside(e.target));
    };
    // The browser repeats the last pointer position as a move when content scrolls under it; only a change of position is the operator moving.
    const trackPointer = (e: PointerEvent) => {
      const real = moved(e.clientX, e.clientY);
      last = { x: e.clientX, y: e.clientY };
      if (!real || !inside(e.target)) return;
      gesture.current.pointerMovedInside();
      aimed = true;
      bind();
    };
    const trackScroll = (e: Event) => {
      const target = e.target;
      if (
        target === document ||
        (target instanceof Node && target.contains(el))
      ) {
        gesture.current.pageScrolled();
        aimed = false;
        bind();
      }
    };
    const trackKey = (e: KeyboardEvent) => {
      modifier = e.ctrlKey || e.metaKey;
      bind();
    };
    const keysReleased = () => {
      modifier = false;
      bind();
    };

    const handler = (e: WheelEvent) => {
      const pinch = e.ctrlKey || e.metaKey;
      if (!pinch && gesture.current.owner !== "diagram") return;
      const rect = el.getBoundingClientRect();
      const factor = wheelZoomFactor(e.deltaY, e.deltaMode, pinch);
      const moved = onZoom(factor, e.clientX - rect.left, e.clientY - rect.top);
      if (moved === false && !pinch) {
        gesture.current.yieldToPage();
        return;
      }
      e.preventDefault();
    };

    window.addEventListener("wheel", trackWheel, {
      capture: true,
      passive: true,
    });
    window.addEventListener("pointermove", trackPointer, {
      capture: true,
      passive: true,
    });
    window.addEventListener("scroll", trackScroll, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", trackKey, { capture: true });
    window.addEventListener("keyup", trackKey, { capture: true });
    window.addEventListener("blur", keysReleased);
    bind();
    return () => {
      window.removeEventListener("wheel", trackWheel, { capture: true });
      window.removeEventListener("pointermove", trackPointer, {
        capture: true,
      });
      window.removeEventListener("scroll", trackScroll, { capture: true });
      window.removeEventListener("keydown", trackKey, { capture: true });
      window.removeEventListener("keyup", trackKey, { capture: true });
      window.removeEventListener("blur", keysReleased);
      el.removeEventListener("wheel", handler);
    };
  }, [el, onZoom]);
}
