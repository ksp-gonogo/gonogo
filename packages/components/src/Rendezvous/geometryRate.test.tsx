import { PerfBudget, setPathSource } from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { TargetKind, type VesselTarget } from "@ksp-gonogo/sitrep-sdk";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  type RendezvousGeometry,
  useRendezvousGeometry,
} from "./useRendezvousGeometry";

const NOW = 1_000_000;

const chaserOrbit = {
  referenceBodyIndex: 1,
  sma: 700_000,
  ecc: 0.01,
  inc: 0.1,
  lan: 0.2,
  argPe: 0.3,
  meanAnomalyAtEpoch: 0.4,
  epoch: NOW,
  mu: 3.5316e12,
};
const targetOrbit = {
  ...chaserOrbit,
  sma: 720_000,
  ecc: 0.02,
  inc: 0.12,
  meanAnomalyAtEpoch: 0.5,
};

const target = {
  name: "Station",
  kind: TargetKind.Vessel,
  vesselId: "target",
  bodyIndex: null,
  orbit: targetOrbit as never,
  meta: {} as never,
} as VesselTarget;

let geometry: RendezvousGeometry | undefined;

function Probe() {
  geometry = useRendezvousGeometry(target, true, 5000);
  return null;
}

/* Mounts the probe with `source` as the provider and gives it the chaser's orbit. */
function mount(source: PathSource) {
  const fixture = setupStreamFixture({
    pinnedUt: NOW,
    suspendFrames: true,
    paths: source,
  });
  fixture.client.subscribe("vessel.orbit", () => {});
  const { unmount } = render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("vessel.orbit", chaserOrbit);
  });
  return { fixture, unmount };
}

/* Drops what the last probe drew, so the next waits for its own. */
function forget() {
  geometry = undefined;
}

afterEach(() => {
  act(() => setPathSource(undefined));
  forget();
});

describe("useRendezvousGeometry", () => {
  it("builds the two orbit outlines once, and asks the provider once, while the view's instant moves every frame", async () => {
    const figures = PerfBudget.getAll().find((b) =>
      b.name.startsWith("craftOrbitFigure"),
    );
    if (!figures)
      throw new Error("the craftOrbitFigure budget is not registered");
    let asks = 0;
    const { fixture } = mount({
      ...keplerSource,
      paths: (a) => {
        asks += 1;
        return keplerSource.paths(a);
      },
    });
    await waitFor(() => expect(geometry?.craft).not.toBeNull());
    figures.reset();
    const asked = asks;
    const before = geometry?.craft?.relative;
    for (let i = 1; i <= 60; i++) {
      act(() => fixture.scrubTo(NOW + i / 60));
    }
    expect(figures.windowTotal()).toBe(0);
    expect(asks).toBe(asked);
    // The instant still moves the craft: only the outlines are held.
    expect(geometry?.craft?.relative).not.toEqual(before);
  });

  it("draws where the provider's path puts the chaser, not where its own orbit would", async () => {
    const first = mount(keplerSource);
    await waitFor(() => expect(geometry?.craft).not.toBeNull());
    const onConic = geometry?.craft?.relative;
    first.unmount();
    forget();
    mount({
      ...keplerSource,
      paths: async (a) => {
        const answers = await keplerSource.paths(a);
        return answers?.map((answer, i) =>
          i === 0 && answer && answer.kind !== "refused"
            ? {
                ...answer,
                states: answer.states.map((s) => ({
                  ...s,
                  pos: [s.pos[0], s.pos[1], s.pos[2] + 1_000] as const,
                })),
              }
            : answer,
        );
      },
    });
    await waitFor(() => expect(geometry?.craft).not.toBeNull());
    expect(geometry?.craft?.relative[2]).toBeCloseTo(
      (onConic?.[2] ?? Number.NaN) + 1_000,
      -2,
    );
  });

  it("draws nothing and gives the provider's words when it will not give the paths", async () => {
    const words = "Orbit Lab's build is not available to integrate this.";
    mount({
      ...keplerSource,
      paths: (a) =>
        Promise.resolve(
          a.map(() => ({
            kind: "refused" as const,
            refusal: words,
            stillWorking: false,
          })),
        ),
    });
    await waitFor(() => expect(geometry?.pathRefusal).toBe(words));
    expect(geometry?.craft).toBeNull();
  });
});
