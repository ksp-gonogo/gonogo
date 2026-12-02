import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN, MUN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TrackAnnotations } from "./TrackAnnotations";

function flight(i: number) {
  return {
    latitude: 0,
    longitude: -70 + i,
    altitudeAsl: 1000 + i,
    dynamicPressureKPa: 0,
    mach: 0,
    surfaceSpeed: 100,
    verticalSpeed: 10,
  };
}

describe("the event ticks on the map", () => {
  it("draws none for an event of the craft's flight over the body it left", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const { container } = render(
      <fixture.Provider>
        <TrackAnnotations
          project={(lat, lon) => ({ x: lon, y: lat })}
          period={360}
        />
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.flight", () => {});
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN, MUN], 1);
      for (let i = 1; i <= 40; i++) {
        if (i === 21) emitAt(fixture, MUN, [KERBIN, MUN], 21);
        if (i === 5 || i === 10)
          fixture.emit(
            "vessel.structure",
            { currentStage: i === 5 ? 3 : 2 },
            { validAt: i, deliveredAt: i * 1000 },
          );
        fixture.emit("vessel.flight", flight(i), {
          validAt: i,
          deliveredAt: i * 1000,
        });
      }
      fixture.scrubTo(40);
    });
    expect(container.querySelectorAll("line")).toHaveLength(0);
  });
});

describe("the landing heat across the map's seam", () => {
  it("is drawn the width of its square where the square crosses the antimeridian", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const landing = (longitude: number) => ({
      weight: 1,
      landed: true,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: 178 } },
        { validAt: 2, payload: { latitude: -1, longitude } },
      ],
    });
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => [landing(179.9), landing(-179.9)],
          }}
        >
          {/* One repeat of the world is 360 pixels, and longitude 0 is at x 0. */}
          <TrackAnnotations
            project={(lat, lon) => ({
              x: ((((lon + 180) % 360) + 360) % 360) - 180,
              y: -lat,
            })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    const canvas = container.querySelector("canvas");
    const width = Number.parseFloat(canvas?.style.width ?? "");
    const height = Number.parseFloat(canvas?.style.height ?? "");
    expect(height).toBeGreaterThan(0);
    expect(width).toBeCloseTo(height, 6);
  });
});
