import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { rollGeometry } from "./ground";
import { LiveCraft } from "./liveCraft";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { plane } from "./test/plane";

const fly = (...args: Parameters<typeof plane>) => {
  const input = plane(...args);
  return simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });
};
const texts = (run: Awaited<ReturnType<typeof fly>>) =>
  run.events.map((e) => e.text);

describe("a take-off from a runway", () => {
  it("rolls, rotates, lifts off with runway to spare and climbs to the height asked", async () => {
    const run = await fly();
    expect(run.takeoff?.rotated).toBe(true);
    expect(run.takeoff?.liftOffAt).toBeGreaterThan(5);
    expect(run.takeoff?.liftOffSpeed).toBeGreaterThan(30);
    expect(run.takeoff?.runwayLeft).toBeGreaterThan(1_000);
    expect(run.takeoff?.tailStrike).toBe(false);
    expect(texts(run)).toEqual(["Take-off", "Nose up", "Lift-off"]);
    expect(run.steps[0].reachedAt).toBeDefined();
    expect(run.outcome.kind).toBe("flying");
  });

  it("lifts off late, with little runway left, when the main wheels are well behind the centre of mass", async () => {
    const early = await fly();
    const late = await fly(-2.4);
    expect(late.outcome.kind).toBe("flying");
    expect(late.takeoff?.rotated).toBe(true);
    expect(late.takeoff?.liftOffAt ?? 0).toBeGreaterThan(
      (early.takeoff?.liftOffAt ?? 0) * 2,
    );
    expect(late.takeoff?.runwayLeft).toBeLessThan(1_000);
    expect(texts(late)).not.toContain("Nose won't lift");
  });

  it("does not rotate when the main wheels are so far behind the centre of mass that the elevator never beats the weight", async () => {
    const run = await fly(-2.8);
    expect(run.outcome.kind).toBe("off-runway");
    expect(run.takeoff?.rotated).toBe(false);
    expect(texts(run)).toContain("Nose won't lift");
    expect(texts(run)).toContain("Runs out of runway");
    expect(run.steps[0].reachedAt).toBeUndefined();
  });

  it("strikes its tail when something behind the main wheels hangs near the ground", async () => {
    const run = await fly(-0.9, -0.2);
    expect(run.takeoff?.tailStrike).toBe(true);
    expect(texts(run)).toContain("Tail scrapes");
    expect(texts(run)).not.toContain("Nose won't lift");
  });

  it("runs off the end of a runway too short for its roll without calling that a failure to rotate", async () => {
    const run = await fly(-0.9, 0.5, 150);
    expect(run.outcome.kind).toBe("off-runway");
    expect(run.takeoff?.runwayLeft).toBe(0);
    expect(texts(run)).not.toContain("Nose won't lift");
  });

  it("records the speed and height along the roll and the climb", async () => {
    const { profile } = (await fly()).takeoff ?? { profile: [] };
    expect(profile.length).toBeGreaterThan(40);
    expect(profile[0]).toMatchObject({
      t: 0,
      along: 0,
      height: expect.closeTo(0, 0),
    });
    const alongs = profile.map((p) => p.along);
    expect([...alongs].sort((a, b) => a - b)).toEqual(alongs);
    expect(profile.at(-1)?.height).toBeGreaterThan(100);
    expect(profile.at(-1)?.speed).toBeGreaterThan(profile[10].speed);
  });

  it("is flown the same way twice", async () => {
    expect((await fly()).takeoff).toEqual((await fly()).takeoff);
  });
});

describe("a prediction of a take-off", () => {
  it("spreads where the craft lifts off over its drawn runs", async () => {
    const prediction = await predict(plane(), { batches: 1 });
    const runs = prediction?.runs ?? [];
    expect(runs.length).toBe(9);
    const distances = runs.map((r) => r.takeoff?.distance ?? Number.NaN);
    expect(distances.every(Number.isFinite)).toBe(true);
    expect(Math.max(...distances) - Math.min(...distances)).toBeGreaterThan(10);
    expect(runs[1].draws).toHaveProperty("rolling");
    expect(runs[1].draws).toHaveProperty("rotation-speed");
    expect(runs[1].draws).not.toHaveProperty("thrust");
    expect(prediction?.gaps).toContain("ground-handling");
    expect(prediction?.gaps).toContain("intake-air");
  });
});

describe("the geometry of a craft on its wheels", () => {
  const { parts, rootPartId } = plane().craft;
  const root = parts.find((p) => p.id === rootPartId);
  const forward = [0, 0, 1] as const;
  const centre = [0, 0, -0.6] as const;

  it("takes the wheels ahead of the centre of mass as the nose wheel and those behind it as the mains", () => {
    const geometry = rollGeometry(parts, centre, forward);
    expect(root).toBeDefined();
    expect(geometry).toMatchObject({ noseAlong: 2, mainAlong: -0.9 });
  });

  it("refuses a craft with no wheels down", () => {
    expect(
      rollGeometry(
        parts.map((p) => ({ ...p, wheel: undefined })),
        centre,
        forward,
      ),
    ).toBe("no-wheels");
  });

  it("refuses a craft whose wheels are all on one side of its centre of mass", () => {
    expect(rollGeometry(parts, [0, 0, 3], forward)).toBe("gear-layout");
  });
});

describe("a jet engine", () => {
  const craft = () => new LiveCraft(plane().craft);

  it("gives less thrust in thin air than at sea level", () => {
    const live = craft();
    live.fireStage();
    live.spool(1, 5);
    const sea = live.burns(1, 1, { density: 1.225, mach: 0 })[0].thrust;
    const high = live.burns(1, 0.3, { density: 0.37, mach: 0 })[0].thrust;
    expect(high).toBeLessThan(sea * 0.6);
  });

  it("builds its thrust at the rate it spools up", () => {
    const live = craft();
    live.fireStage();
    live.spool(1, 0.5);
    const early = live.burns(1, 1, { density: 1.225, mach: 0 })[0].thrust;
    live.spool(1, 20);
    const full = live.burns(1, 1, { density: 1.225, mach: 0 })[0].thrust;
    expect(early / full).toBeCloseTo(1 - 0.98 ** 25, 6);
  });

  it("does not run out of the air it breathes", () => {
    const live = craft();
    live.fireStage();
    live.spool(1, 1);
    for (let i = 0; i < 1_000; i++)
      live.consume(live.burns(1, 1, { density: 1.225, mach: 0 }), 1);
    expect(live.resourceTotals().IntakeAir).toBeUndefined();
    expect(live.burns(1, 1, { density: 1.225, mach: 0 }).length).toBe(1);
  });
});
