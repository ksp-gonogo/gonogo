import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { type LiveRun, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";
import { lookAtTheGround } from "./siteSurvey";
import { RUN_KEPT_SECONDS } from "./useRunImpact";

settlePathRequest();

/** A capsule 3.9 km up under a semi-deployed parachute, which the prediction has down at `DOWN_AT`. */

const UT = 5_000;
const DOWN_AT = UT + 100;

const run = (outcome: LiveRun["outcome"]): LiveRun => ({
  startUt: UT,
  endUt: DOWN_AT,
  endReason: "the craft reaches the ground",
  gaps: [],
  events: [],
  outcome,
  stateAt: () => undefined,
  spreadAt: () => undefined,
});

const downAt = (ut: number, speed = 6.35, bodyIndex: number | undefined = 1) =>
  run({
    kind: "impact",
    ut,
    latitude: 0,
    longitude: 0,
    speed,
    bodyIndex,
  });

/** A landing on the Mun, while the craft is at Kerbin. */
const ON_THE_MUN = downAt(DOWN_AT, 6.35, 2);

const NOT_FLOWN: LiveRun = {
  ...run(undefined),
  endUt: UT,
  notKnown: "the craft's parts are not known",
};

const ON_AN_ORBIT = run({
  kind: "orbit",
  ut: DOWN_AT,
  bodyIndex: 1,
  apoapsis: 90_000,
  periapsis: 80_000,
  inclination: 0,
});

describe("LandingStatus time to impact on the way down through air", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(async () => {
    // The run an earlier test left is taken away here, with nothing mounted to redraw for it.
    setLiveRun(undefined);
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-air" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-air" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  /** One look at whether to ask about the ground, as the widget's timer makes, with its answer drawn. */
  async function look() {
    await act(async () => {
      lookAtTheGround();
      // What a command brings is drawn on the provider's next animation frame.
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => resolve());
      });
    });
  }

  /** One reading of the descent, `after` seconds in, with the mod's own time to impact beside it; returns the seconds drawn beside Impact in. */
  async function impactIn(
    after: number,
    modSeconds: number,
    {
      vesselId = "hop",
      verticalSpeed = -215,
      canopyOpen = false,
      chutes = ["armed"],
      openSpeed = 5.9,
      sampled = false,
      parentBodyIndex = 1,
    } = {},
  ): Promise<number | null> {
    const ut = UT + after;
    const meta = { validAt: ut, quality: Quality.Loaded };
    act(() => {
      stream.scrubTo(ut);
      stream.emit(
        "trackingStation.bodies",
        {
          bodies: [
            {
              name: "Kerbin",
              index: 1,
              parentIndex: 0,
              radius: 600_000,
              hasAtmosphere: true,
              maxAtmosphere: 70_000,
              atmosphere: { depth: 70_000 },
              orbit: null,
            },
            {
              name: "Mun",
              index: 2,
              parentIndex: 1,
              radius: 200_000,
              hasAtmosphere: false,
              orbit: null,
            },
          ],
        },
        meta,
      );
      stream.emit(
        "vessel.identity",
        {
          vesselId,
          name: "Hop",
          vesselType: 0,
          situation: Situation.Flying,
          parentBodyIndex,
          launchUt: null,
        },
        meta,
      );
      stream.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 307_867,
          ecc: 0.994,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 3.2,
          epoch: ut,
          mu: 3.5316e12,
        },
        meta,
      );
      stream.emit(
        "vessel.flight",
        {
          latitude: 0,
          longitude: 0,
          altitudeAsl: 3_900,
          altitudeTerrain: 3_850,
          verticalSpeed,
          surfaceSpeed: 215,
          orbitalSpeed: 270,
          atmDensity: 0.6,
        },
        meta,
      );
      stream.emit(
        "vessel.surface",
        { biome: "Shores", landedAt: null, heightFromTerrain: 3_850 },
        meta,
      );
      stream.emit(
        "vessel.propulsion",
        { availableThrust: 0, currentThrust: 0, totalMass: 1.6, dryMass: 1.6 },
        meta,
      );
      stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 }, meta);
      stream.emit(
        "vessel.parts",
        {
          parts: chutes.map((state, i) => ({
            id: `chute-${i}`,
            moduleStates: [{ type: "parachute", state }],
          })),
        },
        meta,
      );
      stream.emit(
        "vessel.landing",
        {
          outcome: "atmosphere-modelled",
          sampleSource: "predicted",
          ...(sampled && {
            predictedLatitude: 3,
            predictedLongitude: 3,
            predictedBiome: "Tundra",
          }),
          terminalVelocity: 233,
          atmosphericTimeToImpact: 20,
          parachuteState: "deployed",
          touchdownLimit: 7,
          ...(canopyOpen
            ? {
                projectedTouchdownSpeed: openSpeed,
                parachuteDeployment: "deployed",
              }
            : {
                projectedTouchdownSpeed: 180,
                fullDeployTouchdownSpeed: 7.5,
                fullDeployTimeToImpact: modSeconds,
                parachuteDeployment: "semi-deployed",
                parachuteFullDeployAltitude: 1000,
              }),
        },
        meta,
      );
    });
    await flushResizeObservers();
    await act(async () => {});
    const drawn = /impact in\s*(?:(\d+)min\s*)?(\d+(?:\.\d+)?)s/i.exec(
      visibleText(),
    );
    return drawn && Number(drawn[1] ?? 0) * 60 + Number(drawn[2]);
  }

  it("counts down steadily while the drag the mod measures swings with the craft", async () => {
    setLiveRun(downAt(DOWN_AT));
    expect(await impactIn(0, 86)).toBeCloseTo(100, 0);
    expect(await impactIn(3, 125)).toBeCloseTo(97, 0);
    expect(await impactIn(6, 82)).toBeCloseTo(94, 0);
    expect(visibleText()).toMatch(/terminal\s*233/i);
    expect(visibleText()).toMatch(/touchdown\s*6\.35/i);
  });

  it("gives the run's touchdown speed before the canopy opens, while the run is flown again, and once it is open", async () => {
    const speedDrawn = () => /touchdown\s*([\d.]+)/i.exec(visibleText())?.[1];
    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(0, 86);
    expect(speedDrawn()).toBe("6.35");
    expect(visibleText()).not.toMatch(/divert/i);
    expect(visibleText()).toMatch(/touchdown speed\s*6 m\/s/i);

    act(() => setLiveRun(undefined));
    await impactIn(2, 86, { canopyOpen: true });
    expect(speedDrawn()).toBe("6.35");

    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(4, 86, { canopyOpen: true });
    expect(speedDrawn()).toBe("6.35");
    expect(visibleText()).not.toMatch(/current config/i);
    // The descent plot's own chip reads the same figure, rounded.
    expect(visibleText()).toMatch(/touchdown speed\s*6 m\/s/i);
  });

  it("describes the ground where the run has the craft coming down, asking again while it is read", async () => {
    let calls = 0;
    stream.transport.setCommandHandler((command) => {
      if (command !== "system.terrain.site") return undefined;
      calls++;
      return {
        success: true,
        payload:
          calls < 2
            ? { ready: false }
            : {
                ready: true,
                latitude: 0,
                longitude: 0,
                terrainElevation: 50,
                biome: "Highlands",
              },
      };
    });
    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(0, 86, { sampled: true });
    // The mod's own site stands until the first reading is in.
    expect(visibleText()).toMatch(/Tundra/);
    await look();
    expect(visibleText()).toMatch(/Tundra/);
    await look();
    expect(visibleText()).toMatch(/Highlands/);
    const asked = stream.transport.sentCommands.filter(
      (c) => c.command === "system.terrain.site",
    );
    expect(asked).toHaveLength(2);
    expect(asked[0]?.args).toMatchObject({
      body: "Kerbin",
      latitude: 0,
      longitude: 0,
    });
  });

  it("keeps the mod's own site with a mod that has no survey command, and does not keep asking", async () => {
    stream.transport.setCommandHandler(() => {
      throw new Error("Command unavailable: system.terrain.site");
    });
    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(0, 86, { sampled: true });
    // As many looks as the timer makes in the wait between two places asked for, and more.
    for (let looks = 0; looks < 8; looks++) await look();
    expect(visibleText()).toMatch(/Tundra/);
    expect(
      stream.transport.sentCommands.filter(
        (c) => c.command === "system.terrain.site",
      ),
    ).toHaveLength(1);
  });

  it("gives the mod's touchdown speed with no run", async () => {
    await impactIn(0, 86);
    expect(visibleText()).toMatch(/touchdown\s*7\.5/i);
  });

  it("reads a run that comes down on another body as one with no landing here", async () => {
    stream.transport.setCommandHandler((command) =>
      command === "system.terrain.site"
        ? { success: true, payload: { ready: false } }
        : undefined,
    );
    act(() => setLiveRun(ON_THE_MUN));
    expect(await impactIn(0, 86, { sampled: true })).toBeCloseTo(86, 0);
    expect(visibleText()).toMatch(/touchdown\s*7\.5/i);
    expect(visibleText()).not.toMatch(/6\.35|touchdown speed\s*6 m\/s/i);
    await look();
    expect(
      stream.transport.sentCommands.filter(
        (c) => c.command === "system.terrain.site",
      ),
    ).toHaveLength(0);
  });

  it("drops the last landing at once for a run that comes down on another body", async () => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(0, 86);
    act(() => setLiveRun(ON_THE_MUN));
    expect(await impactIn(1, 86)).toBeCloseTo(86, 0);
    expect(visibleText()).not.toMatch(/6\.35/);
  });

  it("shows that landing once the craft is at the body it comes down on", async () => {
    stream.transport.setCommandHandler((command) =>
      command === "system.terrain.site"
        ? { success: true, payload: { ready: false } }
        : undefined,
    );
    setLiveRun(ON_THE_MUN);
    await impactIn(0, 86, { parentBodyIndex: 2, sampled: true });
    await look();
    expect(
      stream.transport.sentCommands.find(
        (c) => c.command === "system.terrain.site",
      )?.args,
    ).toMatchObject({ body: "Mun" });
  });

  it("takes a landing that names no body as one here", async () => {
    setLiveRun(
      run({ kind: "impact", ut: DOWN_AT, latitude: 0, longitude: 0, speed: 6 }),
    );
    expect(await impactIn(0, 86)).toBeCloseTo(100, 0);
  });

  it.each([
    ["taken away", undefined],
    ["not flown", NOT_FLOWN],
  ])("goes on counting down to the last landing while the run is %s every few seconds", async (_how, gone) => {
    for (let after = 0; after < 40; after += 2) {
      act(() => setLiveRun(after % 6 === 0 ? downAt(DOWN_AT) : gone));
      expect(await impactIn(after, after % 4 === 0 ? 40 : 160)).toBeCloseTo(
        100 - after,
        0,
      );
    }
  });

  it("takes a new run's landing as soon as it has one", async () => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(0, 86);
    act(() => setLiveRun(undefined));
    await impactIn(2, 86);
    act(() => setLiveRun(downAt(UT + 60)));
    expect(await impactIn(4, 86)).toBeCloseTo(56, 0);
  });

  it("gives the mod's time with no run, and once a run has been gone too long to go on trusting", async () => {
    expect(await impactIn(0, 86)).toBeCloseTo(86, 0);
    act(() => setLiveRun(downAt(DOWN_AT)));
    expect(await impactIn(1, 86)).toBeCloseTo(99, 0);
    act(() => setLiveRun(undefined));
    expect(await impactIn(1 + RUN_KEPT_SECONDS, 70)).toBeCloseTo(
      99 - RUN_KEPT_SECONDS,
      0,
    );
    expect(await impactIn(2 + RUN_KEPT_SECONDS, 70)).toBeCloseTo(70, 0);
  });

  it("drops the last landing at once for a run that leaves the craft on an orbit, and for another craft", async () => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(0, 86);
    act(() => setLiveRun(ON_AN_ORBIT));
    expect(await impactIn(1, 86)).toBeCloseTo(86, 0);

    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(2, 86);
    act(() => setLiveRun(undefined));
    expect(await impactIn(3, 50, { vesselId: "other" })).toBeCloseTo(50, 0);
  });

  it("drops the last landing when a load takes game time back", async () => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(8, 86);
    expect(visibleText()).toMatch(/touchdown\s*6\.35/i);
    act(() => setLiveRun(undefined));
    expect(await impactIn(3, 70)).toBeCloseTo(70, 0);
    expect(visibleText()).not.toMatch(/touchdown\s*6\.35/i);
  });

  it.each([
    { name: "a stowed parachute is armed", from: ["stowed"], to: ["armed"] },
    { name: "an armed parachute is cut", from: ["armed"], to: ["broken"] },
    { name: "an open parachute is cut", from: ["extended"], to: ["broken"] },
    {
      name: "the mains are armed after the drogue opened",
      from: ["extended", "stowed"],
      to: ["extended", "armed"],
    },
  ])("drops the last landing when $name", async ({ from, to }) => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(3, 50, { chutes: from });
    expect(visibleText()).toMatch(/touchdown\s*6\.35/i);
    /* The reading that says so arrives with the run from before it still standing */
    await impactIn(4, 50, { chutes: to });
    act(() => setLiveRun(undefined));
    await impactIn(5, 50, { chutes: to });
    expect(visibleText()).not.toMatch(/touchdown\s*6\.35/i);
  });

  it("keeps the last landing while an armed parachute opens", async () => {
    setLiveRun(downAt(DOWN_AT));
    await impactIn(3, 50);
    await impactIn(4, 50, { chutes: ["extended"] });
    act(() => setLiveRun(undefined));
    await impactIn(5, 50, { chutes: ["extended"] });
    expect(visibleText()).toMatch(/touchdown\s*6\.35/i);
  });

  const verdictDrawn = () => /DIVERT|MARGINAL|NO SITE/.exec(visibleText())?.[0];

  it("gives no DIVERT on figures from before a parachute's new state has been flown", async () => {
    act(() => setLiveRun(downAt(DOWN_AT, 244)));
    await impactIn(0, 86, { chutes: ["stowed"] });
    expect(verdictDrawn()).toBe("DIVERT");

    /* The game's own figure for the canopy is over the limit until the run flies it */
    act(() => setLiveRun(undefined));
    await impactIn(1, 86, { chutes: ["extended"] });
    expect(verdictDrawn()).toBe("NO SITE");

    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(2, 86, { chutes: ["extended"] });
    expect(verdictDrawn()).toBe("MARGINAL");
  });

  it("keeps the verdict before while a changed parachute is flown, and takes the new run's", async () => {
    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(0, 86);
    expect(verdictDrawn()).toBe("MARGINAL");

    /* The reading of the cut arrives with the run from before it still standing */
    await impactIn(1, 86, { chutes: ["broken"] });
    act(() => setLiveRun(undefined));
    await impactIn(2, 86, { chutes: ["broken"] });
    expect(verdictDrawn()).toBe("MARGINAL");

    act(() => setLiveRun(downAt(DOWN_AT, 200)));
    await impactIn(3, 86, { chutes: ["broken"] });
    expect(verdictDrawn()).toBe("DIVERT");
  });

  it("judges the craft on the game's figure where no run can be flown after the change", async () => {
    act(() => setLiveRun(downAt(DOWN_AT)));
    await impactIn(0, 86);
    act(() => setLiveRun(NOT_FLOWN));
    await impactIn(1, 86, { chutes: ["broken"] });
    expect(verdictDrawn()).toBe("DIVERT");
  });

  it("goes on judging the touchdown by the run once its landing time has come", async () => {
    act(() => setLiveRun(downAt(UT + 3)));
    await impactIn(2, 86, { canopyOpen: true });
    expect(verdictDrawn()).toBe("MARGINAL");

    /* The craft is in contact, and the game's figure is taken mid-impact */
    await impactIn(4, 86, {
      canopyOpen: true,
      openSpeed: 7.03,
      verticalSpeed: -0.3,
    });
    expect(verdictDrawn()).toBe("MARGINAL");
    expect(visibleText()).toMatch(/touchdown\s*6\.35/i);
  });

  it("gives no time while the craft climbs, with a run that comes and goes", async () => {
    for (let after = 0; after < 12; after += 3) {
      act(() => setLiveRun(after % 6 === 0 ? downAt(DOWN_AT) : undefined));
      await impactIn(after, 86, { verticalSpeed: 40 });
      expect(visibleText()).not.toMatch(/impact/i);
    }
  });
});
