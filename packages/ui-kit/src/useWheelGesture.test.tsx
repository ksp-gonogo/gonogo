import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWheelGesture } from "./useWheelGesture";

function Page({ onZoom }: { onZoom: (f: number) => boolean | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  useWheelGesture(ref, onZoom);
  return (
    <div data-testid="page">
      <div data-testid="outside" />
      <div ref={ref} data-testid="diagram" />
    </div>
  );
}

function wheel(el: Element, init: WheelEventInit = {}): WheelEvent {
  const e = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    deltaY: -100,
    ...init,
  });
  act(() => {
    el.dispatchEvent(e);
  });
  return e;
}

describe("useWheelGesture", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  function setup(onZoom = vi.fn(() => true)) {
    const r = render(<Page onZoom={onZoom} />);
    return {
      onZoom,
      diagram: r.getByTestId("diagram"),
      outside: r.getByTestId("outside"),
    };
  }

  it("zooms and swallows a wheel that starts inside", () => {
    const { diagram, onZoom } = setup();
    const e = wheel(diagram);
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("binds a viewport that mounts after the hook first ran", () => {
    const onZoom = vi.fn(() => true);
    function Late({ show }: { show: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useWheelGesture(ref, onZoom);
      return show ? <div ref={ref} data-testid="late" /> : <div />;
    }
    const { rerender, getByTestId } = render(<Late show={false} />);
    rerender(<Late show />);

    const e = wheel(getByTestId("late"));

    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("leaves a scroll that began outside alone when it reaches the diagram", () => {
    const { diagram, outside, onZoom } = setup();
    wheel(outside);
    vi.advanceTimersByTime(16);
    const e = wheel(diagram);
    expect(onZoom).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("zooms with Ctrl even in a gesture that began outside", () => {
    const { diagram, outside, onZoom } = setup();
    wheel(outside);
    const e = wheel(diagram, { ctrlKey: true });
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("lets the page scroll once a diagram at its limit has nothing to zoom", () => {
    const { diagram, onZoom } = setup(vi.fn(() => false));
    const first = wheel(diagram);
    vi.advanceTimersByTime(16);
    const second = wheel(diagram);
    expect(first.defaultPrevented).toBe(false);
    expect(second.defaultPrevented).toBe(false);
    expect(onZoom).toHaveBeenCalledTimes(1);
  });

  it("treats a scroll that moved the page under a still pointer as the page's, however slowly the next notch comes", () => {
    const { diagram, outside, onZoom } = setup();
    wheel(outside);
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    vi.advanceTimersByTime(5000);
    const e = wheel(diagram);
    expect(onZoom).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it("gives the diagram a gesture once the pointer really moves over it", () => {
    const { diagram, outside, onZoom } = setup();
    wheel(outside);
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    vi.advanceTimersByTime(5000);
    act(() => {
      diagram.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 40,
          clientY: 40,
        }),
      );
    });
    const e = wheel(diagram);
    expect(onZoom).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("does not take the browser's repeat of the pointer position after a scroll as the pointer moving", () => {
    const { diagram, outside, onZoom } = setup();
    wheel(outside, { clientX: 40, clientY: 40 });
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    act(() => {
      diagram.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          clientX: 40,
          clientY: 40,
        }),
      );
    });
    vi.advanceTimersByTime(5000);
    const e = wheel(diagram, { clientX: 40, clientY: 40 });
    expect(onZoom).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  describe("the non-passive wheel listener on the diagram", () => {
    /*
     * A non-passive wheel listener under the pointer makes the browser wait
     * for the main thread before it scrolls the page, so the diagram may carry
     * one only while a wheel over it would zoom.
     */
    function watchListeners() {
      const held = new Map<EventTarget, Set<unknown>>();
      const add = EventTarget.prototype.addEventListener;
      const remove = EventTarget.prototype.removeEventListener;
      vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(
        function (this: EventTarget, type, fn, opts) {
          if (
            type === "wheel" &&
            typeof opts === "object" &&
            opts?.passive === false
          ) {
            if (!held.has(this)) held.set(this, new Set());
            held.get(this)?.add(fn);
          }
          return add.call(this, type, fn, opts);
        },
      );
      vi.spyOn(EventTarget.prototype, "removeEventListener").mockImplementation(
        function (this: EventTarget, type, fn, opts) {
          if (type === "wheel") held.get(this)?.delete(fn);
          return remove.call(this, type, fn, opts);
        },
      );
      return (el: Element) => {
        let n = 0;
        for (let node: Node | null = el; node; node = node.parentNode) {
          n += held.get(node)?.size ?? 0;
        }
        return n + (held.get(window)?.size ?? 0);
      };
    }
    afterEach(() => vi.restoreAllMocks());

    function scrollPage() {
      act(() => {
        document.dispatchEvent(new Event("scroll"));
      });
    }
    function key(type: "keydown" | "keyup", ctrlKey: boolean) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent(type, { ctrlKey }));
      });
    }

    it("is gone once the page has scrolled, so a scroll that reaches the diagram meets none", () => {
      const blocking = watchListeners();
      const { diagram, outside } = setup();
      wheel(outside);
      scrollPage();
      expect(blocking(diagram)).toBe(0);
      wheel(diagram);
      expect(blocking(diagram)).toBe(0);
    });

    it("comes back when the pointer really moves over the diagram, and goes again on the next page scroll", () => {
      const blocking = watchListeners();
      const { diagram, onZoom } = setup();
      scrollPage();
      act(() => {
        diagram.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 10,
            clientY: 10,
          }),
        );
        diagram.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 20,
            clientY: 10,
          }),
        );
      });
      expect(blocking(diagram)).toBe(1);
      expect(wheel(diagram).defaultPrevented).toBe(true);
      expect(onZoom).toHaveBeenCalledTimes(1);
      scrollPage();
      expect(blocking(diagram)).toBe(0);
    });

    it("is bound while Ctrl is held, so Ctrl plus wheel zooms a diagram the page scrolled under the pointer", () => {
      const blocking = watchListeners();
      const { diagram, onZoom } = setup();
      scrollPage();
      key("keydown", true);
      expect(blocking(diagram)).toBe(1);
      const e = wheel(diagram, { ctrlKey: true });
      expect(onZoom).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
      key("keyup", false);
      expect(blocking(diagram)).toBe(0);
    });

    it("is never bound twice", () => {
      const blocking = watchListeners();
      const { diagram } = setup();
      key("keydown", true);
      expect(blocking(diagram)).toBe(1);
    });
  });

  describe("with no pointer position seen since the diagram mounted", () => {
    function moveOver(diagram: Element, x: number, y: number) {
      act(() => {
        diagram.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: x,
            clientY: y,
          }),
        );
      });
    }

    it("does not take the first pointer position after a scroll as the pointer moving, since the browser repeats it", () => {
      const { diagram, onZoom } = setup();
      act(() => {
        document.dispatchEvent(new Event("scroll"));
      });
      moveOver(diagram, 40, 40);
      vi.advanceTimersByTime(5000);
      const e = wheel(diagram, { clientX: 40, clientY: 40 });
      expect(onZoom).not.toHaveBeenCalled();
      expect(e.defaultPrevented).toBe(false);
    });

    it("takes the next pointer position that differs as the pointer moving", () => {
      const { diagram, onZoom } = setup();
      act(() => {
        document.dispatchEvent(new Event("scroll"));
      });
      moveOver(diagram, 40, 40);
      moveOver(diagram, 46, 40);
      vi.advanceTimersByTime(5000);
      const e = wheel(diagram, { clientX: 46, clientY: 40 });
      expect(onZoom).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    });
  });
});
