import { useViewClockOptional } from "@ksp-gonogo/sitrep-client";
import { useEffect, useRef, useState } from "react";

/** One name for each whole and each half second left, and for every stretch between two of them. */
function stepOf(left: number): string {
  return `${Math.floor(left * 2)}:${Math.ceil(left * 2)}`;
}

/**
 * The view time in game seconds, for a countdown to `targetUt` drawn in whole
 * seconds. It moves on the frame the time left passes a whole or a half
 * second, so a figure rounded either way changes on the frame it would with
 * the time read every frame, and is not drawn again in between. With no target
 * it stays as it was first read. `undefined` before there is a view time.
 */
export function useViewUtToward(targetUt: number | null): number | undefined {
  const clock = useViewClockOptional();
  const [, setStep] = useState("");
  const drawn = useRef<{
    clock: typeof clock;
    target: number | null;
    ut?: number;
  }>();
  if (drawn.current?.clock !== clock || drawn.current?.target !== targetUt) {
    const ut = clock?.viewUt();
    drawn.current = {
      clock,
      target: targetUt,
      ut: ut !== undefined && Number.isFinite(ut) ? ut : undefined,
    };
  }
  useEffect(
    () =>
      clock?.onFrame((viewUt) => {
        const held = drawn.current;
        if (!held) return;
        const ut = Number.isFinite(viewUt) ? viewUt : undefined;
        const step = (at: number | undefined) =>
          at === undefined ? "none" : stepOf((held.target ?? at) - at);
        if (step(ut) === step(held.ut)) return;
        held.ut = ut;
        setStep(`${ut}`);
      }),
    [clock],
  );
  return drawn.current?.ut;
}
