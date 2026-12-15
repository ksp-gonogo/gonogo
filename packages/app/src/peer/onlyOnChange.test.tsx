import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { useEffect, useState } from "react";
import { describe, expect, it } from "vitest";
import { queuedUpdates } from "../test/queuedUpdates";
import { onlyOnChange } from "./onlyOnChange";

let report: (value: boolean) => void = () => {};
let tickOther: () => void = () => {};

function Probe({ guarded }: { guarded: boolean }) {
  const [, setNotFound] = useState(false);
  useEffect(() => {
    const show = guarded ? onlyOnChange(setNotFound) : setNotFound;
    report = show;
  }, [guarded]);
  return <div data-testid="probe" />;
}

/* Any render elsewhere in the tree is what moves a bailed-out update onto its hook's queue, and the probe, which never renders again, never drains it. */
function Other() {
  const [n, setN] = useState(0);
  tickOther = () => setN((v) => v + 1);
  return <span>{n}</span>;
}

function repeat(guarded: boolean): number {
  const { getByTestId } = render(
    <>
      <Probe guarded={guarded} />
      <Other />
    </>,
  );
  act(() => report(true));
  for (let i = 0; i < 300; i++) act(() => report(true));
  act(() => tickOther());
  return queuedUpdates(getByTestId("probe"));
}

describe("onlyOnChange", () => {
  it("queues nothing for a value it has already passed on", () => {
    expect(repeat(true)).toBeLessThan(5);
  });

  it("is needed: the bare setter queues every repeat", () => {
    expect(repeat(false)).toBeGreaterThan(100);
  });

  it("passes every change through, including the first value", () => {
    const seen: number[] = [];
    const show = onlyOnChange((v: number) => seen.push(v));
    for (const v of [0, 0, 1, 1, 0, 2, 2]) show(v);
    expect(seen).toEqual([0, 1, 0, 2]);
  });
});
