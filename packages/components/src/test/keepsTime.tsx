import { act, render } from "@ksp-gonogo/test-utils";
import { type ReactElement, useState } from "react";
import type { StreamFixture } from "./setupStreamFixture";

/** The markup without the ids React numbers by mount. */
function markup(host: Element | null): string {
  return (host?.innerHTML ?? "").replace(/(:r\w+:|«r\w+»)/g, "id");
}

/**
 * Mounts `element` once for good, beside a copy that can be mounted anew, so a
 * test can move the time on and hold what has been on screen all along against
 * what a screen opened on that frame shows. `at` moves the view time to `ut`
 * and answers with both. The standing copy is read before the other is
 * mounted, so nothing that mounting does can bring it up to date.
 */
export function mountBesideFresh(
  fixture: StreamFixture,
  element: ReactElement,
): {
  container: HTMLElement;
  at: (ut: number) => { standing: string; fresh: string };
} {
  let mountAnew = () => {};
  function Fresh() {
    const [mounts, setMounts] = useState(0);
    mountAnew = () => setMounts((n) => n + 1);
    return (
      <div data-fresh key={mounts}>
        {element}
      </div>
    );
  }
  const { container } = render(
    <fixture.Provider>
      <div data-standing>{element}</div>
      <Fresh />
    </fixture.Provider>,
  );
  return {
    container,
    at: (ut) => {
      act(() => fixture.scrubTo(ut));
      const standing = markup(container.querySelector("[data-standing]"));
      act(() => mountAnew());
      act(() => fixture.emitFrame());
      return {
        standing,
        fresh: markup(container.querySelector("[data-fresh]")),
      };
    },
  };
}

/** Real time at a sixteenth of a second a frame, then warp at many seconds a frame, as view times after `from`. */
export function framesAtBothRates(
  from: number,
  warp: { step: number; frames: number },
): { rate: "1x" | "warp"; ut: number }[] {
  const slow = Array.from({ length: 96 }, (_, i) => ({
    rate: "1x" as const,
    ut: from + (i + 1) / 16,
  }));
  return [
    ...slow,
    ...Array.from({ length: warp.frames }, (_, i) => ({
      rate: "warp" as const,
      ut: from + 6 + (i + 1) * warp.step,
    })),
  ];
}
