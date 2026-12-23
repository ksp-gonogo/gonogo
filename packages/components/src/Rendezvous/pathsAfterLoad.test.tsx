import { setPathSource } from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { TargetKind, type VesselTarget } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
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

const targetAt = (epoch: number) =>
  ({
    name: "Station",
    kind: TargetKind.Vessel,
    vesselId: "target",
    bodyIndex: null,
    orbit: { ...targetOrbit, epoch } as never,
    meta: {} as never,
  }) as VesselTarget;

let target = targetAt(NOW);

let geometry: RendezvousGeometry | undefined;

function Probe() {
  geometry = useRendezvousGeometry(target, true, 5000);
  return null;
}

/* Mounts the probe with `source` as the provider and gives it the chaser's orbit. */
function mount(source: PathSource, delaySeconds = 0) {
  const fixture = setupStreamFixture({
    pinnedUt: NOW,
    suspendFrames: true,
    paths: source,
    delaySeconds,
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
  target = targetAt(NOW);
  act(() => setPathSource(undefined));
  forget();
});

const BACK = 600;

/** The circles drawn at `NOW`, then a quickload to ten minutes earlier with both craft on the same orbits. */
async function loadBack(delaySeconds: number) {
  const { fixture } = mount(keplerSource, delaySeconds);
  await waitFor(() => expect(geometry?.craft).not.toBeNull());
  act(() => {
    fixture.transport.emitRaw({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
    } as never);
    fixture.transport.emitRaw({
      type: "event",
      topic: "vessel.orbit",
      name: "timeline-reset",
      keptThroughUt: NOW - BACK,
      meta: makeMeta({ timelineEpoch: 1, validAt: NOW - BACK }),
    } as never);
    fixture.emitFrame();
    fixture.transport.emitRaw({
      type: "game-state",
      state: "ready",
      scene: "FLIGHT",
    } as never);
    /* Each orbit is stated at the moment loaded to, as the game states it after a load. */
    target = targetAt(NOW - BACK);
    fixture.emit(
      "vessel.orbit",
      { ...chaserOrbit, epoch: NOW - BACK },
      { timelineEpoch: 1, validAt: NOW - BACK },
    );
    fixture.scrubTo(NOW - BACK);
  });
}

describe("the rendezvous circles after a quickload onto the same two orbits", () => {
  it("are drawn again with no signal delay", async () => {
    await loadBack(0);
    await waitFor(() => expect(geometry?.craft).not.toBeNull(), {
      timeout: 3000,
    });
  });

  it("are drawn again under a signal delay", async () => {
    await loadBack(30);
    await waitFor(() => expect(geometry?.craft).not.toBeNull(), {
      timeout: 3000,
    });
  });
});
