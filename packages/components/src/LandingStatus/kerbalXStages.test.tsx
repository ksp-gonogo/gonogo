import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import {
  dehydrateArgs,
  type EngineThrustBuildUp,
  Quality,
  Situation,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { deriveBurnInputs } from "./burnParams";
import { LandingStatusComponent } from "./index";
import { useLandingModel } from "./useLandingModel";

/** A stock Kerbal X falling to the Mun from a 15 km by -3 km orbit: 6760 m/s aboard, of which the stage that burns first holds 303 against the 550 or so the descent needs. */

const MU = 6.5138398e10;
const RADIUS = 200_000;
const ROTATION_PERIOD = 138_984.376574476;
const SMA = RADIUS + 6_000;
const ECC = 9_000 / SMA;

/** The craft's stages as the game reports them: stage, delta-v, mass at ignition, mass at burnout, thrust. */
const STAGES = (
  [
    [7, 302.76, 128.36, 116.36, 2790],
    [6, 352.47, 110.81, 98.81, 2360],
    [5, 421.68, 93.26, 81.26, 1930],
    [4, 3055.81, 75.71, 27.71, 1500],
    [3, 0, 14.95, 14.95, 0],
    [2, 2629.81, 14.95, 6.95, 250],
    [1, 0, 3.66, 3.66, 0],
    [0, 0, 3.66, 3.66, 0],
  ] as const
).map(([stage, dv, startMass, endMass, thrust]) => ({
  stage,
  dvActual: dv,
  dvVac: dv,
  startMass,
  endMass,
  thrustActual: thrust,
  thrustVac: thrust,
}));

/** One engine giving `share` of the thrust, opening over a second or two, as the wire states it. */
const building = (share: number): EngineThrustBuildUp => ({
  thrustShare: value("ratio", share),
  response: {
    responseRate: value("1", 0.7),
    igniteLevelMultiplier: value("1", 1),
    startupMultiplier: value("1", 1),
    startedMultiplier: value("1", 1),
    clamp: value("1", 0.005),
    pressureFedStartupMultiplier: value("1", 5),
    pressureFed: false,
    instant: false,
  },
});

interface Craft {
  /** Height above the terrain, then above sea level, metres. */
  agl: number;
  asl: number;
  currentStage: number;
  availableThrust: number;
  /** Whether the available thrust is known; left out, it is. */
  availableThrustKnown?: boolean;
  stages?: typeof STAGES;
  /** How the lit engines' thrust builds. */
  thrustBuildUp?: EngineThrustBuildUp[] | null;
}

const LIT = { currentStage: 7, availableThrust: 2790 };
const UNLIT = { currentStage: 8, availableThrust: 0 };

describe("LandingStatus on a craft whose burn runs through several stages", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  function emit({
    agl,
    asl,
    currentStage,
    availableThrust,
    availableThrustKnown = true,
    stages = STAGES,
    thrustBuildUp,
  }: Craft) {
    const r = RADIUS + asl;
    const speed = Math.sqrt(MU * (2 / r - 1 / SMA));
    const across = Math.sqrt(MU * SMA * (1 - ECC * ECC)) / r;
    const down = Math.sqrt(speed * speed - across * across);
    const overGround = across - (2 * Math.PI * r) / ROTATION_PERIOD;
    const total = stages.reduce((sum, s) => sum + s.dvActual, 0);
    const eccentric = -Math.acos((1 - r / SMA) / ECC);
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: "Mun",
          index: 3,
          parentIndex: 0,
          radius: RADIUS,
          rotationPeriod: ROTATION_PERIOD,
          atmosphere: null,
          orbit: null,
        },
      ],
    });
    stream.emit("vessel.identity", {
      vesselId: "kerbal-x",
      name: "Kerbal X",
      vesselType: 0,
      situation: Situation.SubOrbital,
      parentBodyIndex: 3,
      launchUt: null,
    });
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 3,
        sma: SMA,
        ecc: ECC,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: eccentric - ECC * Math.sin(eccentric),
        epoch: 10,
        mu: MU,
      },
      { quality: Quality.Loaded },
    );
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: asl,
      altitudeTerrain: agl,
      verticalSpeed: -down,
      surfaceSpeed: Math.hypot(down, overGround),
      orbitalSpeed: speed,
      atmDensity: 0,
    });
    stream.emit("vessel.surface", {
      biome: "Midlands",
      landedAt: null,
      heightFromTerrain: agl,
    });
    stream.emit("vessel.propulsion", {
      availableThrust,
      availableThrustKnown,
      currentThrust: 0,
      totalMass: 128.36,
      dryMass: 35.83,
      thrustBuildUp: dehydrateArgs(thrustBuildUp),
    });
    stream.emit("vessel.structure", { currentStage });
    stream.emit("dv.stages", stages);
    stream.emit("dv.summary", {
      stageCount: stages.length,
      totalDvActual: total,
      totalDvVac: total,
    });
    stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
  }

  async function modelOf(craft: Craft) {
    const { result } = renderHook(() => useLandingModel(), {
      wrapper: stream.Provider,
    });
    act(() => emit(craft));
    await waitFor(() =>
      expect(result.current.solution.bestSpeedAtImpact).not.toBeNull(),
    );
    await act(async () => {});
    return result.current;
  }

  it.each([
    { agl: 10_600, asl: 12_000 },
    { agl: 2_400, asl: 4_900 },
  ])("has a landing vector from $agl m, on the stages after the first", async (height) => {
    const model = await modelOf({ ...height, ...LIT });
    expect(model.noLandingVector).toBe(false);
    expect(model.solution.bestSpeedAtImpact).toBe(0);
    expect(model.solution.suicideBurnCountdown).toBeGreaterThan(30);
    expect(model.solution.burnDeltaV).toBeGreaterThan(STAGES[0].dvActual);
    expect(model.affordable).toBe(true);
  });

  it("has none when all the stages together cannot stop the craft", async () => {
    const model = await modelOf({
      agl: 10_600,
      asl: 12_000,
      ...LIT,
      stages: STAGES.map((s) =>
        s.stage === 7 ? s : { ...s, dvActual: 0, dvVac: 0 },
      ),
    });
    expect(model.noLandingVector).toBe(true);
    expect(model.solution.bestSpeedAtImpact).toBeGreaterThan(250);
  });

  it("counts the same burn down before the first engine is lit", async () => {
    const height = { agl: 10_600, asl: 12_000 };
    const lit = await modelOf({ ...height, ...LIT });
    const unlit = await modelOf({ ...height, ...UNLIT });
    expect(unlit.engine).toBe(true);
    expect(unlit.solution.suicideBurnCountdown).toBeCloseTo(
      lit.solution.suicideBurnCountdown as number,
      6,
    );
  });

  it("counts down to an earlier light when the lit engines' thrust takes time to build, and the same as before when that is not known", async () => {
    const craft = { agl: 10_600, asl: 12_000, ...LIT };
    const countdown = async (thrustBuildUp?: EngineThrustBuildUp[] | null) =>
      (await modelOf({ ...craft, thrustBuildUp })).solution
        .suicideBurnCountdown as number;
    const unstated = await countdown();
    expect(await countdown(null)).toBe(unstated);
    expect(await countdown([building(1)])).toBeLessThan(unstated - 0.1);
  });

  it("solves no burn, and says nothing of an engine, when the available thrust is not known", async () => {
    const { result } = renderHook(() => useLandingModel(), {
      wrapper: stream.Provider,
    });
    act(() =>
      emit({ agl: 10_600, asl: 12_000, ...UNLIT, availableThrustKnown: false }),
    );
    await waitFor(() =>
      expect(result.current.heightFromTerrain).not.toBeUndefined(),
    );
    await act(async () => {});
    expect(result.current.solution.suicideBurnCountdown).toBeNull();
    expect(result.current.noLandingVector).toBe(false);
    expect(result.current.engine).toBeUndefined();
  });

  it("still has no engine to speak of when no stage makes thrust", async () => {
    const { result } = renderHook(() => useLandingModel(), {
      wrapper: stream.Provider,
    });
    act(() =>
      emit({
        agl: 10_600,
        asl: 12_000,
        ...UNLIT,
        stages: STAGES.filter((s) => s.thrustActual === 0),
      }),
    );
    await waitFor(() => expect(result.current.engine).toBe(false));
    expect(result.current.solution.suicideBurnCountdown).toBeNull();
    await act(async () => {});
  });

  it("heads the block with the countdown before staging", async () => {
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-x" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-x" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => emit({ agl: 13_700, asl: 14_900, ...UNLIT }));
    await flushResizeObservers();
    await waitFor(() => expect(visibleText()).toContain("SUICIDE BURN"));
    expect(visibleText()).toMatch(/T−\d+min \d+s\s*SUICIDE BURN/);
    expect(visibleText()).not.toContain("NO LANDING VECTOR");
    await act(async () => {});
  });
});

describe("deriveBurnInputs", () => {
  const rows = STAGES.map(({ dvActual, dvVac, ...s }) => ({
    ...s,
    deltaVActual: dvActual,
    deltaVVac: dvVac,
  }));
  const inputs = (currentStage: number, availableThrust: number) =>
    deriveBurnInputs({
      stages: rows,
      activeStage: rows.find((r) => r.stage === currentStage) ?? null,
      currentStage,
      availableThrust,
      totalMass: 120,
      propulsion: { totalMass: 120, dryMass: 35.83 },
      totalDvActual: 6762,
      totalDvVac: 6762,
    });

  it("burns the lit stage on the thrust and mass reported now, then the rest with two seconds a staging", () => {
    const burn = inputs(7, 2000);
    expect(burn.availableThrust).toBe(2000);
    expect(burn.totalMass).toBe(120);
    expect(burn.burnoutMass).toBe(116.36);
    expect(burn.laterStages?.map((s) => [s.thrust, s.pause])).toEqual([
      [2360, 2],
      [1930, 2],
      [1500, 2],
      // The decoupler between the core and the lander is a staging of its own.
      [250, 4],
    ]);
  });

  it("starts an unlit craft at the next stage with thrust, its first staging being the ignition", () => {
    const burn = inputs(8, 0);
    expect(burn.availableThrust).toBe(2790);
    expect(burn.totalMass).toBe(128.36);
    expect(burn.ignitionDelay).toBe(0);
    expect(burn.laterStages).toHaveLength(4);
  });

  it("delays the thrust of an engine behind a decoupler by the staging between", () => {
    const burn = inputs(4, 0);
    // The core is still aboard and has fuel, so it is the one to light.
    expect(burn.availableThrust).toBe(1500);
    const spent = deriveBurnInputs({
      stages: rows.filter((r) => r.stage < 4),
      activeStage: null,
      currentStage: 4,
      availableThrust: 0,
      totalMass: 27.71,
      propulsion: { totalMass: 27.71, dryMass: 27.71 },
      totalDvActual: 2630,
      totalDvVac: 2630,
    });
    expect(spent.availableThrust).toBe(250);
    expect(spent.totalMass).toBe(14.95);
    expect(spent.ignitionDelay).toBe(2);
  });

  it("gives a single-stage craft no later stage", () => {
    const [only] = rows.filter((r) => r.stage === 2);
    const burn = deriveBurnInputs({
      stages: [only],
      activeStage: only,
      currentStage: 2,
      availableThrust: 250,
      totalMass: 14,
      propulsion: { totalMass: 14, dryMass: 6.95 },
      totalDvActual: 2630,
      totalDvVac: 2630,
    });
    expect(burn.laterStages).toEqual([]);
    expect(burn.ignitionDelay).toBeUndefined();
    expect(burn.totalMass).toBe(14);
  });

  const single = (
    more: Partial<Parameters<typeof deriveBurnInputs>[0]> = {},
  ) => {
    const [only] = rows.filter((r) => r.stage === 2);
    return deriveBurnInputs({
      stages: [only],
      activeStage: only,
      currentStage: 2,
      availableThrust: 250,
      totalMass: 14,
      propulsion: { totalMass: 14, dryMass: 6.95 },
      totalDvActual: 2630,
      totalDvVac: 2630,
      ...more,
    });
  };

  it("carries how the lit engines' thrust builds, and how far open they are now", () => {
    const burn = single({
      throttleOpen: value("ratio", 0.4),
      thrustBuildUp: [building(0.75)],
    });
    expect(burn.thrustBuildUp).toEqual([
      {
        thrustShare: 0.75,
        response: {
          responseRate: 0.7,
          igniteLevelMultiplier: 1,
          startupMultiplier: 1,
          startedMultiplier: 1,
          clamp: 0.005,
          pressureFedStartupMultiplier: 5,
          pressureFed: false,
          instant: false,
        },
      },
    ]);
    expect(burn.openNow).toBe(0.4);
  });

  it("states no build-up when the wire's is null, rather than one of zero", () => {
    const { thrustBuildUp: _absent, ...stated } = single();
    for (const thrustBuildUp of [null, undefined, []]) {
      const burn = single({
        throttleOpen: value("ratio", 0.4),
        thrustBuildUp,
      });
      expect(burn).not.toHaveProperty("thrustBuildUp");
      expect(burn).not.toHaveProperty("openNow");
      expect(burn).toEqual(stated);
    }
  });

  it("carries each unlit stage's own build-up", () => {
    const stages = rows.map((r) =>
      r.stage === 7 || r.stage === 2
        ? { ...r, thrustBuildUp: [building(1)] }
        : r,
    );
    const burn = deriveBurnInputs({
      stages,
      activeStage: null,
      currentStage: 8,
      availableThrust: 0,
      totalMass: 128.36,
      propulsion: { totalMass: 128.36, dryMass: 35.83 },
      totalDvActual: 6762,
      totalDvVac: 6762,
    });
    expect(burn.thrustBuildUp).toHaveLength(1);
    expect(
      burn.laterStages?.map((s) => s.thrustBuildUp?.length ?? null),
    ).toEqual([null, null, null, 1]);
  });
});
