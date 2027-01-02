import { useControlStream } from "@ksp-gonogo/sitrep-client";
import { act, render } from "@ksp-gonogo/test-utils";
import { ControlDelayStream } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";

/**
 * The delay strip flown through a nudge: the real control stream and the real
 * strip, with the vessel's side written out as what it reports and when. Two
 * seconds each way, so an input's own reading is due four seconds after it.
 */
const ONE_WAY = 2;
const TICK = 0.1;
/** A reading comes home this long after the round trip, as the telemetry's own cadence makes it. */
const LATE = 0.9;
const NUDGE = -0.4;
const NUDGE_FROM = 8;
const NUDGE_TO = 9;

const nudgeAt = (ut: number) => (ut >= NUDGE_FROM && ut < NUDGE_TO ? NUDGE : 0);
/** What the vessel is reported doing when it obeys `command`. */
const obeyed = (command: (ut: number) => number) => (ut: number) =>
  command(ut - 2 * ONE_WAY - LATE);

function AxisStrip({ axis, value }: { axis: string; value: number }) {
  const stream = useControlStream(`vessel.control.${axis}`, value, {
    label: axis,
    range: "signed",
  });
  return <ControlDelayStream streams={[stream]} variant="expanded" />;
}

/** Flies `command` and returns the UTs at which the strip drew anything off-command. */
async function offCommandTimes(
  command: (ut: number) => number,
  reported: (ut: number) => number,
  sas: boolean,
  axis = "pitch",
): Promise<number[]> {
  const fixture = setupStreamFixture({ suspendFrames: true });
  const strip = (ut: number) => (
    <fixture.Provider>
      <AxisStrip axis={axis} value={command(ut)} />
    </fixture.Provider>
  );
  const { container, rerender } = render(strip(0));
  act(() => fixture.emit("comms.delay", { oneWaySeconds: ONE_WAY }));
  const off: number[] = [];
  for (let step = 1; step * TICK <= 24; step++) {
    const ut = step * TICK;
    fixture.wall.advanceBy(TICK);
    rerender(strip(ut));
    await act(async () => {
      fixture.emit(
        "vessel.control",
        { [axis]: reported(ut), sas, flyByWire: true },
        { validAt: ut, deliveredAt: ut },
      );
      fixture.emitFrame();
      await vi.advanceTimersByTimeAsync(TICK * 1000);
    });
    if (container.querySelector('[data-role="deviation-actual"]')) off.push(ut);
  }
  expect(
    container.querySelector(
      '[data-role="echo"], [data-role="deviation-actual"]',
    ),
  ).not.toBeNull();
  await act(async () => {});
  return off;
}

describe("the delay strip's off-command line", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never draws a nudge the craft obeyed as off-command, up to the strip's far end", async () => {
    expect(await offCommandTimes(nudgeAt, obeyed(nudgeAt), false)).toEqual([]);
  });

  it("never draws SAS braking after a nudge as off-command", async () => {
    const reading = obeyed(nudgeAt);
    const brakedFrom = NUDGE_TO + 2 * ONE_WAY + LATE;
    const braked = (ut: number) =>
      ut >= brakedFrom && ut < brakedFrom + 2.5 ? 1 : reading(ut);
    expect(await offCommandTimes(nudgeAt, braked, true)).toEqual([]);
  });

  it("draws the same reading as off-command with SAS off", async () => {
    const reading = obeyed(nudgeAt);
    const moved = (ut: number) => (ut >= 16 && ut < 18 ? 1 : reading(ut));
    expect(
      (await offCommandTimes(nudgeAt, moved, false)).length,
    ).toBeGreaterThan(0);
  });

  it("draws a held input the craft does not follow as off-command with SAS on", async () => {
    const held = (ut: number) => (ut >= 4 ? NUDGE : 0);
    expect((await offCommandTimes(held, () => 1, true)).length).toBeGreaterThan(
      0,
    );
  });

  it("draws a translation axis that moves on its own as off-command with SAS on", async () => {
    const moved = (ut: number) => (ut >= 16 && ut < 18 ? 1 : 0);
    expect(
      (await offCommandTimes(() => 0, moved, true, "translationX")).length,
    ).toBeGreaterThan(0);
  });
});
