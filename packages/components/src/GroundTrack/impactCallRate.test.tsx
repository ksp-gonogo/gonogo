import { PerfBudget, useTelemetry } from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  type ImpactPointInput,
  impactPathAsk,
  impactPointOnPath,
  wrap180,
} from "@ksp-gonogo/sitrep-client";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import descending from "./__fixtures__/kerbin-reentry.json";
import { useMapTelemetry } from "./useMapTelemetry";

const taken = descending._stream.pinnedUt ?? 100;
const KERBIN_RADIUS = 600_000;

/**
 * A craft falling to Kerbin's surface from 28 km on a 500 km by 0.3 conic that
 * dips 250 km under it: the elements place it at that height, falling, and the
 * walk finds the point it lands on.
 */
const patch = {
  sma: 500_000,
  ecc: 0.3,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 3.846453003974741,
  epoch: taken,
  period: 1182.086,
  startUt: taken,
  endUt: taken + 1182.086,
  patchStartTransition: 0,
  patchEndTransition: 5,
  peA: -250_000,
  apA: 50_000,
  semiLatusRectum: 455_000,
  semiMinorAxis: 476_970,
  referenceBody: "Kerbin",
  referenceBodyIndex: 1,
  mu: 3_531_600_000_000,
};

const scene = descending._stream.emits.map((emit) => {
  if (emit.channel === "vessel.orbit") {
    return {
      ...emit,
      value: { ...(emit.value as object), ...patch, patches: [patch] },
    };
  }
  if (emit.channel === "vessel.flight") {
    return {
      ...emit,
      value: { ...(emit.value as object), latitude: 0, verticalSpeed: -330.96 },
    };
  }
  return emit;
});

interface Captured {
  orbit?: ImpactPointInput["orbit"];
  flight?: ImpactPointInput["flight"];
  bodies?: ImpactPointInput["bodies"];
  marker?: { lat: number | undefined; lon: number | undefined };
}
const captured: Captured = {};

function Probe() {
  const map = useMapTelemetry(undefined);
  const orbit = useTelemetry("vessel.orbit");
  const flight = useTelemetry("vessel.flight");
  const bodies = useTelemetry("trackingStation.bodies");
  captured.marker = { lat: map.impactLat, lon: map.impactLon };
  captured.orbit = orbit.state === "observed" ? orbit.value : undefined;
  captured.flight = flight.state === "observed" ? flight.value : undefined;
  captured.bodies = bodies.state === "observed" ? bodies.value : undefined;
  return null;
}

async function mount(paths?: PathSource) {
  const fixture = setupStreamFixture({
    pinnedUt: taken,
    suspendFrames: true,
    ...(paths ? { paths } : {}),
  });
  for (const emit of scene) fixture.client.subscribe(emit.channel, () => {});
  render(
    <fixture.Provider>
      <Probe />
    </fixture.Provider>,
  );
  act(() => {
    for (const emit of scene) {
      fixture.emit(emit.channel, emit.value, {
        validAt: taken,
        deliveredAt: taken,
      });
    }
  });
  await act(async () => {});
  return fixture;
}

function impactBudget(): PerfBudget {
  const budget = PerfBudget.getAll().find((b) =>
    b.name.startsWith("Impact point provider path"),
  );
  if (!budget) throw new Error("the impact path budget is not registered");
  return budget;
}

/** Metres on the surface between two points on the equatorial belt the scene flies over. */
function metresApart(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const perDegree = (Math.PI * KERBIN_RADIUS) / 180;
  return Math.hypot(
    (a.lat - b.lat) * perDegree,
    wrap180(a.lon - b.lon) * perDegree * Math.cos((a.lat * Math.PI) / 180),
  );
}

describe("GroundTrack's impact prediction", () => {
  it("is not asked again on every frame the view clock moves", async () => {
    const budget = impactBudget();
    const fixture = await mount();
    // The scene is observed, so the prediction was asked for at least once.
    expect(budget.windowTotal()).toBeGreaterThan(0);
    budget.reset();
    for (let i = 1; i <= 60; i++) {
      act(() => {
        fixture.wall.advanceBy(1 / 60);
        fixture.scrubTo(taken + i / 60);
      });
    }
    expect(budget.windowTotal()).toBeLessThanOrEqual(2);
    await act(async () => {});
  });

  it("is not asked again for each new sample inside one bucket", async () => {
    const budget = impactBudget();
    const fixture = await mount();
    budget.reset();
    for (let i = 1; i <= 30; i++) {
      act(() => {
        fixture.wall.advanceBy(1 / 60);
        for (const emit of scene) {
          if (
            emit.channel !== "vessel.flight" &&
            emit.channel !== "vessel.orbit"
          )
            continue;
          fixture.emit(emit.channel, emit.value, {
            validAt: taken + i / 60,
            deliveredAt: taken + i / 60,
          });
        }
        fixture.scrubTo(taken + i / 60);
      });
    }
    expect(budget.windowTotal()).toBeLessThanOrEqual(2);
    await act(async () => {});
  });

  it("is asked at most five times a second at 100x warp", async () => {
    const budget = impactBudget();
    const fixture = await mount();
    budget.reset();
    for (let i = 1; i <= 60; i++) {
      act(() => {
        fixture.wall.advanceBy(1 / 60);
        fixture.scrubTo(taken + (i / 60) * 100);
      });
    }
    expect(budget.windowTotal()).toBeLessThanOrEqual(6);
    await act(async () => {});
  });

  it("stands on the point the provider's path answered while the view clock moves and no new sample comes", async () => {
    const fixture = await mount();
    const input = {
      orbit: captured.orbit as never,
      flight: captured.flight as never,
      bodies: captured.bodies,
      viewUt: taken,
    };
    const ask = impactPathAsk(input);
    if (ask === null) throw new Error("no impact path to ask for");
    const answered = impactPointOnPath(
      input,
      (await keplerSource.paths([ask]))?.[0],
    );
    if (answered === null) throw new Error("no impact on the provider's path");
    let worst = 0;
    for (let i = 1; i <= 50; i++) {
      await act(async () => {
        fixture.wall.advanceBy(1 / 60);
        fixture.scrubTo(taken + i / 60);
      });
      const marker = captured.marker;
      if (marker?.lat === undefined || marker.lon === undefined)
        throw new Error("no marker");
      worst = Math.max(
        worst,
        metresApart(answered, { lat: marker.lat, lon: marker.lon }),
      );
    }
    expect(worst).toBeLessThan(1);
    await act(async () => {});
  });

  it("stands on the same point from an orbit sample newer than the flight sample, on the same conic", async () => {
    const fixture = await mount();
    const before = captured.marker;
    if (before?.lat === undefined || before.lon === undefined)
      throw new Error("no marker");
    const later = 0.5;
    const meanMotion = Math.sqrt(patch.mu / patch.sma ** 3);
    const moved = {
      ...patch,
      epoch: taken + later,
      meanAnomalyAtEpoch: patch.meanAnomalyAtEpoch + meanMotion * later,
    };
    const orbit = scene.find((emit) => emit.channel === "vessel.orbit");
    if (!orbit) throw new Error("the scene has no orbit");
    await act(async () => {
      fixture.wall.advanceBy(1.5);
      fixture.emit(
        "vessel.orbit",
        { ...(orbit.value as object), ...moved, patches: [moved] },
        { validAt: taken + later, deliveredAt: taken + later },
      );
      fixture.scrubTo(taken + 1.5);
    });
    await act(async () => {});
    const after = captured.marker;
    if (after?.lat === undefined || after.lon === undefined)
      throw new Error("no marker from the newer orbit sample");
    expect(
      metresApart(
        { lat: before.lat, lon: before.lon },
        { lat: after.lat, lon: after.lon },
      ),
    ).toBeLessThan(1);
    await act(async () => {});
  });

  it("is marked and kept marked from answers that take longer than the samples are apart", async () => {
    let asked = 0;
    const waiting: (() => void)[] = [];
    const late: PathSource = {
      ...keplerSource,
      paths: (asks) =>
        new Promise((resolve) => {
          asked += 1;
          waiting.push(() => resolve(keplerSource.paths(asks)));
        }),
    };
    const fixture = await mount(late);
    expect(captured.marker?.lat).toBeUndefined();
    /* A sample a second, each ask answered three seconds after it is sent. */
    for (let second = 1; second <= 12; second++) {
      await act(async () => {
        fixture.wall.advanceBy(1);
        for (const emit of scene) {
          if (
            emit.channel !== "vessel.flight" &&
            emit.channel !== "vessel.orbit"
          )
            continue;
          fixture.emit(emit.channel, emit.value, {
            validAt: taken + second,
            deliveredAt: taken + second,
          });
        }
        fixture.scrubTo(taken + second);
      });
      if (second % 3 === 0) {
        await act(async () => {
          for (const answer of waiting.splice(0)) answer();
        });
      }
      if (second >= 3) expect(captured.marker?.lat).toBeDefined();
    }
    /* One ask at a time, the next as the last lands. */
    expect(asked).toBe(5);
  });
});
