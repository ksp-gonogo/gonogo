import { registerStockBodies } from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { type LiveRun, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { isGroundedSituation, isSplashedSituation } from "./grounded";
import { LandingStatusComponent } from "./index";

/** Whether the vessel is on the ground, which voids every descent clock, judged off the `Situation` ordinal so a `PreLaunch` craft on the clamps counts. */

const KERBIN = { index: 1, name: "Kerbin", radius: 600_000, mu: 3.5316e12 };

/** Every `Situation` member and whether it grounds the vessel, so a member added to the C# enum without an answer here is a missing row. */
const CASES: ReadonlyArray<{ situation: Situation; grounded: boolean }> = [
  { situation: Situation.Landed, grounded: true },
  { situation: Situation.Splashed, grounded: true },
  // On the clamps and not descending.
  { situation: Situation.PreLaunch, grounded: true },
  { situation: Situation.Orbiting, grounded: false },
  { situation: Situation.Escaping, grounded: false },
  { situation: Situation.Flying, grounded: false },
  { situation: Situation.SubOrbital, grounded: false },
  { situation: Situation.Docked, grounded: false },
  // Unrecognised is neither airborne nor down; the caller falls back to its other grounded signals.
  { situation: Situation.Unknown, grounded: false },
];

describe("the grounded verdict", () => {
  it("covers every member of the Situation enum", () => {
    const ruled = new Set(CASES.map((c) => c.situation));
    const declared = Object.values(Situation).filter(
      (v): v is Situation => typeof v === "number",
    );
    expect([...ruled].sort()).toEqual([...declared].sort());
  });

  for (const { situation, grounded } of CASES) {
    it(`reads ${Situation[situation]} (${situation}) as ${grounded ? "grounded" : "not grounded"}`, () => {
      expect(isGroundedSituation(situation)).toBe(grounded);
    });
  }

  it("words only a craft on water as splashed", () => {
    const splashed = CASES.filter((c) => isSplashedSituation(c.situation));
    expect(splashed.map((c) => c.situation)).toEqual([Situation.Splashed]);
  });

  it("claims nothing when the situation has not arrived", () => {
    expect(isGroundedSituation(undefined)).toBe(false);
    expect(isGroundedSituation(null)).toBe(false);
  });
});

describe("LandingStatus on the launchpad", () => {
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    registerStockBodies();
    stream = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
  });

  /** A craft on the pad: a few metres between its root part and the terrain datum, which the descent solve would turn into a free fall. */
  function emitOnThePad() {
    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: KERBIN.name,
            index: KERBIN.index,
            parentIndex: 0,
            radius: KERBIN.radius,
            orbit: null,
          },
        ],
      });
      stream.emit("vessel.identity", {
        vesselId: "pad-vessel",
        name: "Pad Vessel",
        vesselType: 0,
        situation: Situation.PreLaunch,
        parentBodyIndex: KERBIN.index,
        launchUt: null,
      });
      stream.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: KERBIN.index,
          sma: KERBIN.radius,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 10,
          mu: KERBIN.mu,
        },
        { quality: Quality.Loaded },
      );
      stream.emit("vessel.flight", {
        latitude: 0,
        longitude: 0,
        altitudeAsl: 75,
        altitudeTerrain: 8,
        verticalSpeed: 0,
        surfaceSpeed: 0,
        atmDensity: 1.2,
      });
      stream.emit("vessel.propulsion", {
        totalMass: 20,
        dryMass: 8,
        currentThrust: 0,
        availableThrust: 200,
      });
    });
  }

  it("does not run a descent evaluation on a craft that has not launched", async () => {
    render(
      <stream.Provider>
        <LandingStatusComponent config={{}} id="landing-status" w={12} h={20} />
      </stream.Provider>,
    );
    emitOnThePad();

    // On the ground, so the grounded readout rather than a countdown to an impact that is not coming.
    expect(await screen.findByText("PRE-LAUNCH")).toBeInTheDocument();
    expect(screen.queryByText("NOT YET LAUNCHED")).not.toBeInTheDocument();
    // It has not flown, so nothing has touched down.
    expect(screen.queryByText("LANDED")).not.toBeInTheDocument();
    expect(screen.queryByText("TOUCHDOWN CONFIRMED")).not.toBeInTheDocument();
    expect(screen.queryByText("Landed")).not.toBeInTheDocument();
  });
});

describe("LandingStatus on a craft rolling to a stop in low gravity", () => {
  it("keeps saying landed while the game calls the craft landed and sub-orbital by turns", async () => {
    registerStockBodies();
    const stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    render(
      <stream.Provider>
        <LandingStatusComponent config={{}} id="landing-status" w={12} h={20} />
      </stream.Provider>,
    );
    const hear = (situation: Situation, height: number, falling: number) =>
      act(() => {
        stream.emit("vessel.identity", {
          vesselId: "debris",
          name: "Probe Debris",
          vesselType: 0,
          situation,
          onGround: true,
          parentBodyIndex: KERBIN.index,
          launchUt: 1,
        });
        stream.emit("vessel.flight", {
          latitude: 0,
          longitude: 0,
          altitudeAsl: 75 + height,
          altitudeTerrain: height,
          verticalSpeed: -falling,
          surfaceSpeed: 1,
          atmDensity: 0,
        });
      });
    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: KERBIN.name,
            index: KERBIN.index,
            parentIndex: 0,
            radius: KERBIN.radius,
            orbit: null,
          },
        ],
      });
      stream.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: KERBIN.index,
          sma: KERBIN.radius / 2,
          ecc: 0.99,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: Math.PI,
          epoch: 10,
          mu: KERBIN.mu,
        },
        { quality: Quality.Loaded },
      );
    });
    hear(Situation.Landed, 0, 0);
    expect(await screen.findByText("LANDED")).toBeInTheDocument();

    hear(Situation.SubOrbital, 0.3, 0.2);
    expect(screen.getByText("LANDED")).toBeInTheDocument();
    hear(Situation.Landed, 0, 0);
    expect(screen.getByText("LANDED")).toBeInTheDocument();
  });
});

/** A live run that ends before the instant shown, so no figure is modelled for it. */
const ENDED_RUN: LiveRun = {
  startUt: 10,
  endUt: 100,
  endReason: "the craft is on the ground",
  gaps: [],
  events: [],
  stateAt: () => undefined,
  spreadAt: () => undefined,
};

describe("LandingStatus on a craft at rest whose telemetry is held", () => {
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    setLiveRun(ENDED_RUN);
  });

  for (const situation of [Situation.Landed, Situation.Splashed]) {
    it(`states the last altitude of a ${Situation[situation]} craft with no word about modelling it`, async () => {
      const { container } = render(
        <stream.Provider>
          <LandingStatusComponent
            config={{}}
            id="landing-status"
            w={12}
            h={20}
          />
        </stream.Provider>,
      );
      act(() => {
        stream.emit("trackingStation.bodies", {
          bodies: [
            {
              name: KERBIN.name,
              index: KERBIN.index,
              parentIndex: 0,
              radius: KERBIN.radius,
              orbit: null,
              hasAtmosphere: true,
              maxAtmosphere: 70_000,
            },
          ],
        });
        stream.emit("vessel.identity", {
          vesselId: "debris",
          name: "WAC-Corporal Debris",
          vesselType: 0,
          situation,
          parentBodyIndex: KERBIN.index,
          launchUt: null,
        });
        stream.emit(
          "vessel.orbit",
          {
            referenceBodyIndex: KERBIN.index,
            sma: KERBIN.radius / 2,
            ecc: 0.99,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: Math.PI,
            epoch: 10,
            mu: KERBIN.mu,
          },
          { quality: Quality.Loaded },
        );
        stream.emit("vessel.flight", {
          latitude: 0,
          longitude: 0,
          altitudeAsl: 75,
          altitudeTerrain: 8,
          verticalSpeed: 0,
          surfaceSpeed: 0,
          orbitalSpeed: 175,
          atmDensity: 1.2,
          gForce: 1,
        });
      });
      await screen.findByText(
        situation === Situation.Splashed ? "SPLASHED" : "LANDED",
      );

      act(() => {
        stream.store.setTransportConnected(false);
        stream.scrubTo(600);
      });
      await waitFor(() => {
        expect(container.querySelector("[data-held-mark]")).not.toBeNull();
      });

      expect(visibleText(container)).toContain("75");
      expect(visibleText(container)).not.toContain("CANNOT MODEL");
      expect(visibleText(container)).not.toContain("Prediction");
    });
  }
});
