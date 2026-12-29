import { useTelemetry } from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { HELD_SOLVE_MS, useHeldOrbitSolve } from "./useHeldOrbitSolve";

/**
 * The provider answers each ask only when the test releases it, so the figures
 * can be read while an ask is out.
 */
const ORBIT = {
  referenceBodyIndex: 1,
  sma: 920_000,
  ecc: 0.01,
  inc: 6,
  lan: 40,
  argPe: 0,
  meanAnomalyAtEpoch: 1,
  epoch: 1_000,
  mu: 3.5316e12,
} as never;

type Props = { subject: string; body: number; ut: number };
const FIRST: Props = { subject: "station", body: 1, ut: 1_010 };

let held: Array<() => void> = [];
let refuse = false;

afterEach(() => {
  held = [];
  refuse = false;
  vi.useRealTimers();
});

async function release() {
  await act(async () => {
    for (const go of held.splice(0)) go();
  });
}

function mount() {
  const fixture = setupStreamFixture({
    /* An emit publishes its frame there and then, inside the caller's act. */
    suspendFrames: true,
    pathsThrough: (source) => ({
      ...source,
      paths: (asks) => {
        const refused = refuse;
        return new Promise((resolve) => {
          held.push(() =>
            resolve(
              refused
                ? asks.map(() => ({
                    kind: "refused" as const,
                    refusal: "No.",
                    stillWorking: false,
                  }))
                : keplerSource.paths(asks),
            ),
          );
        });
      },
    }),
  });
  const view = renderHook(
    ({ subject, body, ut }: Props) => {
      /* A subscription, so the frames that name a command centre and a timeline arrive. */
      useTelemetry("vessel.target");
      return useHeldOrbitSolve(
        subject,
        { ...(ORBIT as object), referenceBodyIndex: body } as never,
        value("ut", ut),
        600_000,
      );
    },
    { wrapper: fixture.Provider, initialProps: FIRST },
  );
  return { fixture, ...view };
}

async function answeredOnce() {
  const view = mount();
  await release();
  expect(view.result.current).toBeDefined();
  return view;
}

describe("useHeldOrbitSolve", () => {
  it("is never absent once answered, with every answer a sample late", async () => {
    const { result, rerender } = await answeredOnce();
    let late: Array<() => void> = [];
    for (let i = 1; i <= 5; i++) {
      rerender({ ...FIRST, ut: FIRST.ut + i });
      expect(result.current).toBeDefined();
      await act(async () => {
        for (const go of late) go();
      });
      expect(result.current).toBeDefined();
      late = held.splice(0);
    }
  });

  it("takes a late answer although a newer ask is out", async () => {
    const view = mount();
    const first = held.splice(0);
    view.rerender({ ...FIRST, ut: FIRST.ut + 1 });
    await act(async () => {
      for (const go of first) go();
    });
    expect(view.result.current).toBeDefined();
  });

  it("clears at once for another target", async () => {
    const { result, rerender } = await answeredOnce();
    rerender({ ...FIRST, subject: "other" });
    expect(result.current).toBeUndefined();
  });

  it("clears at once when the target is round another body", async () => {
    const { result, rerender } = await answeredOnce();
    rerender({ ...FIRST, body: 2 });
    expect(result.current).toBeUndefined();
  });

  it.each([
    ["the command centre changes", { vantage: "ground:elsewhere" }],
    ["a load starts a new timeline", { timelineEpoch: 7 }],
  ])("clears at once when %s", async (_, meta) => {
    const { fixture, result, rerender } = await answeredOnce();
    await act(async () => {
      fixture.emit("vessel.target", { name: "station" }, meta);
    });
    rerender({ ...FIRST, ut: FIRST.ut + 1 });
    expect(result.current).toBeUndefined();
  });

  it("gives the refusal in place of the figures", async () => {
    const { result, rerender } = await answeredOnce();
    refuse = true;
    rerender({ ...FIRST, ut: FIRST.ut + 1 });
    await release();
    expect(result.current).toEqual({ notKnown: "No." });
  });

  it("drops a held answer that nothing newer replaces", async () => {
    vi.useFakeTimers();
    const { result, rerender } = await answeredOnce();
    rerender({ ...FIRST, ut: FIRST.ut + 1 });
    await act(async () => {
      vi.advanceTimersByTime(HELD_SOLVE_MS - 1);
    });
    expect(result.current).toBeDefined();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBeUndefined();
  });
});
