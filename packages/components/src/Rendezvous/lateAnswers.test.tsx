import { setPathSource } from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { TargetKind, type VesselTarget } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import recorded from "./__replays__/circular-orbit-samples.json";
import {
  type RendezvousGeometry,
  useRendezvousGeometry,
} from "./useRendezvousGeometry";

/*
 * Forty seconds of the real thing, a sample about once a second: a craft
 * coasting on a circular, equatorial 100 km orbit, whose node and periapsis
 * angles wander by degrees from one sample to the next because such an orbit
 * has neither, and a target on a 250 by 300 km one.
 */
type RecordedOrbit = typeof recorded.targetOrbit;
const { samples } = recorded;
const START = samples[0].at;

/** Milliseconds between two moves of the clock, near enough the app's sixty a second for a wait to be cut by one. */
const TICK_MS = 50;

const targetOf = (
  sample: (typeof samples)[number],
  over: Partial<{ vesselId: string; orbit: RecordedOrbit }> = {},
) =>
  ({
    name: "Station",
    kind: TargetKind.Vessel,
    vesselId: over.vesselId ?? "target",
    bodyIndex: null,
    orbit: (over.orbit ?? recorded.targetOrbit) as never,
    closestApproach: { ...sample.approach, trajectoryKind: 1 } as never,
    meta: {} as never,
  }) as VesselTarget;

let target: VesselTarget;
let geometry: RendezvousGeometry | undefined;

function Probe() {
  geometry = useRendezvousGeometry(target, true, 5000);
  return null;
}

/** A provider that answers `ms` after it is asked, and how often it was asked. */
function slowly(ms: number) {
  let count = 0;
  const source: PathSource = {
    ...keplerSource,
    paths: (asks) => {
      count += 1;
      return new Promise((resolve) =>
        setTimeout(() => resolve(keplerSource.paths(asks)), ms),
      );
    },
  };
  return { source, asked: () => count };
}

type Change = (sample: (typeof samples)[number], i: number) => RecordedOrbit;

/** The circles over `source`, playing the recording with the clock moving between its samples. */
function scene(source: PathSource, orbitOf: Change = (s) => s.orbit) {
  target = targetOf(samples[0]);
  const fixture = setupStreamFixture({
    pinnedUt: START,
    suspendFrames: true,
    paths: source,
  });
  fixture.client.subscribe("vessel.orbit", () => {});
  render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  let meta = {};
  const drawn: { at: number; drawn: boolean }[] = [];
  const play = async (seconds: number, from: number) => {
    let next = samples.findIndex((s) => s.at >= from);
    for (let ms = 0; ms < seconds * 1000; ms += TICK_MS) {
      const ut = from + ms / 1000;
      await act(async () => {
        while (next < samples.length && samples[next].at <= ut) {
          const sample = samples[next];
          fixture.emit("vessel.orbit", orbitOf(sample, next), {
            validAt: sample.at,
            ...meta,
          });
          next += 1;
        }
        fixture.scrubTo(ut);
        await vi.advanceTimersByTimeAsync(TICK_MS);
      });
      drawn.push({ at: ut, drawn: geometry?.craft != null });
    }
  };
  return {
    fixture,
    play,
    drawn,
    onTimeline: (epoch: number) => {
      meta = { timelineEpoch: epoch };
    },
    /** The share of the ticks from `after` on with the circles drawn. */
    share: (after: number) => {
      const since = drawn.filter((d) => d.at >= after);
      return since.filter((d) => d.drawn).length / since.length;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  act(() => setPathSource(undefined));
  geometry = undefined;
});

describe("the rendezvous circles while the provider takes its time", () => {
  it.each([
    0, 20, 100, 500, 1_500, 4_000,
  ])("stay drawn once the first answer is in, each ask taking %i ms", async (ms) => {
    const { source, asked } = slowly(ms);
    const { play, share } = scene(source);
    await play(35, START);
    /* The first answer takes two asks: the target is carried from its own epoch to now, then both paths. */
    expect(share(START + (2 * ms) / 1000 + 0.2)).toBe(1);
    expect(asked()).toBe(2);
  });

  it("stay drawn under thrust, from an ask that ends while the orbit moves on", async () => {
    const { source, asked } = slowly(400);
    const { play, share } = scene(source, (s, i) => ({
      ...s.orbit,
      sma: s.orbit.sma * (1 + 0.005 * i),
    }));
    await play(30, START);
    expect(share(START + 1)).toBe(1);
    /* Two asks for each answer, a second after the one before. */
    expect(asked()).toBeLessThan(40);
    expect(asked()).toBeGreaterThan(25);
  });

  it("are not drawn from an answer about the target there was before", async () => {
    const { source } = slowly(1_000);
    const { play, share } = scene(source);
    await play(1.5, START);
    target = targetOf(samples[1], {
      vesselId: "another",
      orbit: { ...recorded.targetOrbit, sma: 1_200_000 },
    });
    await play(1.8, START + 1.5);
    expect(share(START)).toBe(0);
    await play(3, START + 3.3);
    expect(share(START + 4)).toBe(1);
    const farthest = Math.max(
      ...(geometry?.craft?.plane.targetOrbit ?? []).map((p) =>
        Math.hypot(...p),
      ),
    );
    expect(farthest).toBeGreaterThan(1_100_000);
  });

  it("are drawn after a quickload while the provider was being asked, and not from the flight before it", async () => {
    const { source } = slowly(1_000);
    const { fixture, play, share, drawn, onTimeline } = scene(source);
    await play(1.5, START + 20);
    /* After the moment the paths were being asked from, so only the timeline tells them apart. */
    const loadedTo = START + 20.5;
    act(() => {
      fixture.transport.emitRaw({
        type: "event",
        topic: "vessel.orbit",
        name: "timeline-reset",
        keptThroughUt: loadedTo,
        meta: makeMeta({ timelineEpoch: 1, validAt: loadedTo }),
      } as never);
      fixture.emitFrame();
      /* The loaded flight states its orbit at once, so there is no gap in it to end the ask. */
      fixture.emit("vessel.orbit", samples[20].orbit, {
        timelineEpoch: 1,
        validAt: loadedTo,
      });
      fixture.scrubTo(loadedTo);
    });
    onTimeline(1);
    drawn.length = 0;
    await play(1.8, loadedTo);
    expect(share(loadedTo)).toBe(0);
    await play(3, loadedTo + 1.8);
    expect(share(loadedTo + 2.5)).toBe(1);
  });

  it("are asked for again while the provider says it is still working", async () => {
    let left = 3;
    const source: PathSource = {
      ...keplerSource,
      paths: async (asks) => {
        left -= 1;
        return left < 0
          ? keplerSource.paths(asks)
          : asks.map(() => ({
              kind: "refused" as const,
              refusal: "Working.",
              stillWorking: true,
            }));
      },
    };
    const { play, share } = scene(source);
    await play(5, START);
    expect(share(START + 2.5)).toBe(1);
  });

  /** A provider that answers the first paths at once, and every ask after them only as `later` does. */
  function firstAtOnce(later: () => Promise<void>) {
    let count = 0;
    const source: PathSource = {
      ...keplerSource,
      paths: async (asks) => {
        count += 1;
        /* The first paths take two asks: the target carried to now, then both paths. */
        if (count > 2) await later();
        return keplerSource.paths(asks);
      },
    };
    return { source, asked: () => count };
  }

  it("stay drawn on a coast while no ask after the first is ever answered", async () => {
    const { source } = firstAtOnce(() => new Promise(() => {}));
    const { play, share } = scene(source);
    await play(35, START);
    expect(share(START + 0.5)).toBe(1);
  });

  it("are drawn again after a short burn, from asks answered four seconds late", async () => {
    const { source, asked } = firstAtOnce(
      () => new Promise((resolve) => setTimeout(resolve, 4_000)),
    );
    /* Five readings of thrust, ten seconds in, and a coast on the orbit it leaves. */
    const { play, share } = scene(source, (s, i) => ({
      ...s.orbit,
      sma: s.orbit.sma * (1 + 0.005 * Math.min(5, Math.max(0, i - 10))),
    }));
    await play(38, START);
    expect(share(START + 30)).toBe(1);
    expect(asked()).toBeGreaterThan(2);
  });
});
