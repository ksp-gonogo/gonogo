import {
  clearMapPoiProviders,
  getMapPoiProviders,
  registerMapPoiProvider,
} from "@ksp-gonogo/core";
import { useViewUt } from "@ksp-gonogo/sitrep-client";
import { act, cleanup, fireEvent, within } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN, MUN } from "../test/bodyEmits";
import { framesAtBothRates, mountBesideFresh } from "../test/keepsTime";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { MapPoiLayer } from "./MapPoiLayer";
import { TrackAnnotations } from "./TrackAnnotations";
import "./flagPoiProvider";
import "./vanillaPoiProvider";

/** What the map lays over itself, held against a copy mounted on each frame while only the time moves. */

const project = (lat: number, lon: number) => ({ x: lon, y: lat });

describe("the track's annotations as only the time moves", () => {
  it("match a map opened on that frame, through staging and onto another body", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const { at } = mountBesideFresh(
      fixture,
      <TrackAnnotations project={project} period={360} />,
    );
    fixture.client.subscribe("vessel.flight", () => {});
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN, MUN], 1);
      for (let i = 1; i <= 60; i++) {
        if (i === 21) emitAt(fixture, MUN, [KERBIN, MUN], 21);
        const stage = { 5: 4, 10: 3, 19: 2, 40: 1 }[i];
        const meta = { validAt: i, deliveredAt: i * 1000 };
        if (stage !== undefined)
          fixture.emit("vessel.structure", { currentStage: stage }, meta);
        fixture.emit(
          "vessel.flight",
          { latitude: 0, longitude: -70 + i, altitudeAsl: 1000 + i },
          meta,
        );
      }
    });
    const seen = new Set<string>();
    for (const { rate, ut } of framesAtBothRates(17, { step: 5, frames: 8 })) {
      const { standing, fresh } = at(ut);
      expect(standing, `at ${ut} s, ${rate}`).toBe(fresh);
      seen.add(standing);
    }
    // The ticks of the first body, then the other's: the scene does change with the time.
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("the map's markers as only the time moves", () => {
  const stock = getMapPoiProviders();
  // Unmounted first: clearing the providers would draw a mounted layer again.
  afterEach(() => {
    cleanup();
    clearMapPoiProviders();
    for (const provider of stock) registerMapPoiProvider(provider);
  });

  const frames = framesAtBothRates(1000, { step: 40, frames: 12 });

  /** A flag, a contract with a deadline, and a marker that moves with the time. */
  function mountMarkers() {
    registerMapPoiProvider({
      id: "test:moving",
      usePois: () => {
        const ut = useViewUt()?.magnitude ?? 0;
        return [
          {
            id: "rover",
            bodyId: "Kerbin",
            kind: "ksc",
            label: "Rover",
            lat: 1,
            lon: (ut % 3600) / 20,
            detail: `Driven for ${Math.floor(ut)} s`,
          },
        ];
      },
    });
    const fixture = setupStreamFixture({ pinnedUt: 1000, suspendFrames: true });
    const { container, at } = mountBesideFresh(
      fixture,
      <MapPoiLayer bodyId="Kerbin" project={project} />,
    );
    act(() => {
      emitAt(fixture, KERBIN);
      fixture.emit("surface.sites", [
        {
          siteId: "f1",
          name: "First flag",
          body: "Kerbin",
          latitude: 2,
          longitude: 3,
          plantedBy: "Jeb",
          plantedAt: 400,
        },
      ]);
      fixture.emit("spaceCenter.pois", [
        {
          id: "contract:1",
          kind: "contractTarget",
          bodyIndex: 1,
          latitude: -2.5,
          longitude: -40,
          label: "Survey the shores",
          status: "active",
          contractAgent: "Kerbin",
          contractFundsAdvance: 8200,
          contractFundsCompletion: 24600,
          contractDateDeadline: 1300,
        },
      ]);
    });
    const open = (side: string) => {
      const host = container.querySelector<HTMLElement>(`[${side}]`);
      if (!host) throw new Error(`nothing is mounted under ${side}`);
      const marker = within(host).getByRole("button", {
        name: "Survey the shores",
      });
      fireEvent.mouseEnter(marker);
    };
    return { at, open };
  }

  it("match a map opened on that frame, one that moves among them", () => {
    const { at } = mountMarkers();
    const seen = new Set<string>();
    for (const { rate, ut } of frames) {
      const { standing, fresh } = at(ut);
      expect(standing, `at ${ut} s, ${rate}`).toBe(fresh);
      seen.add(standing);
    }
    // The moving marker is somewhere else on every frame.
    expect(seen.size).toBe(frames.length);
  });

  it("keep an open card saying what one opened on that frame says", () => {
    const { at, open } = mountMarkers();
    open("data-standing");
    const cards = () =>
      [
        ...document.querySelectorAll(
          '[aria-label="Survey the shores details"]',
        ),
      ].map((card) => card.textContent);
    for (const { rate, ut } of frames) {
      at(ut);
      const [standing] = cards();
      open("data-fresh");
      expect(standing).toContain("deadline");
      expect(cards(), `at ${ut} s, ${rate}`).toEqual([standing, standing]);
    }
  });
});
