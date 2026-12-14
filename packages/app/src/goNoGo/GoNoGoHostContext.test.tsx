import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { GoNoGoHostProvider, useGoNoGoSnapshot } from "./GoNoGoHostContext";
import type { GoNoGoHostService, GoNoGoSnapshot } from "./GoNoGoHostService";

type Hook = {
  memoizedState: unknown;
  queue?: { pending: { next: unknown } | null } | null;
  next: Hook | null;
};
type Fiber = { return: Fiber | null; memoizedState: Hook | null };

/** How many state updates are queued on the component's hooks, waiting for a render to drain them. */
function queuedUpdates(host: HTMLElement): number {
  const key = Object.keys(host).find((k) => k.startsWith("__reactFiber$"));
  if (!key) throw new Error("no fiber on the probe element");
  let total = 0;
  let hook = ((host as unknown as Record<string, Fiber>)[key]?.return ?? null)
    ?.memoizedState;
  while (hook) {
    const first = hook.queue?.pending;
    if (first) {
      let update = first;
      do {
        total += 1;
        update = update.next as typeof first;
      } while (update !== first);
    }
    hook = hook.next;
  }
  return total;
}

function snapshot(): GoNoGoSnapshot {
  return {
    centre: "main",
    launched: true,
    reopened: false,
    abort: null,
    notice: null,
    countdown: null,
    config: { countdownLengthMs: 10_000, onGo: "stage", onGoLabel: "Stage" },
    stations: [],
  } as unknown as GoNoGoSnapshot;
}

function Probe() {
  useGoNoGoSnapshot();
  return <div data-testid="probe" />;
}

let tickOther: () => void = () => {};
/* Any render elsewhere in the tree is what moves a bailed-out update onto its hook's queue, and the probe, which never renders again, never drains it. */
function Other() {
  const [n, setN] = useState(0);
  tickOther = () => setN((v) => v + 1);
  return <span>{n}</span>;
}

describe("useGoNoGoSnapshot", () => {
  it("does not queue an update for a notification that says what the last one said", () => {
    const listeners = new Set<() => void>();
    const service = {
      // A fresh object each call that says the same thing, as the service builds it
      getSnapshot: snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as GoNoGoHostService;

    const { getByTestId } = render(
      <GoNoGoHostProvider service={service}>
        <Probe />
        <Other />
      </GoNoGoHostProvider>,
    );

    for (let i = 0; i < 300; i++) {
      act(() => {
        for (const l of listeners) l();
      });
    }

    act(() => tickOther());
    expect(queuedUpdates(getByTestId("probe"))).toBeLessThan(5);
  });
});
