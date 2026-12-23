import { stockAero } from "./aero/stock";
import { conjugate, multiply, rotate } from "./math";
import { predict } from "./predict";
import { recordedCraft } from "./test/fixtures";
import { planeCraft } from "./test/planeCraft";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { CraftPart, PredictionCraft } from "./types";

const RADIUS = 600_000;
const ALTITUDE = 1_000;
const SPEED = 120;

/** The test plane with a reaction wheel, in the frame the game reports a craft in flight: its root part unturned, nose along +Y and top along +Z. */
function planeInFlight(fitted: readonly CraftPart[] = []): PredictionCraft {
  const craft = planeCraft();
  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  if (!root) throw new Error("the plane has no root part");
  const turn = conjugate(root.rotation);
  return {
    ...craft,
    parts: [
      ...craft.parts.map((part) => ({
        ...part,
        position: rotate(turn, part.position),
        rotation: multiply(turn, part.rotation),
        ...(part.id === craft.rootPartId
          ? { reactionWheel: { pitch: 10, yaw: 10, roll: 10 } }
          : {}),
      })),
      ...fitted,
    ],
  };
}

/** An airbrake on the plane's back, its flap swinging up into the airflow as it opens. */
function airbrakeOn(craft: PredictionCraft, deployed: boolean): CraftPart {
  return {
    id: "brake",
    parentId: craft.rootPartId,
    name: "airbrake1",
    title: "A.I.R.B.R.A.K.E.S",
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    dryMass: 0.05,
    size: [0.6, 1.2, 0.1],
    centreOfMassOffset: [0, 0, 0],
    stage: -1,
    resources: [],
    angularDrag: 0,
    stackAttachments: [],
    liftingSurface: {
      liftCoefficient: 0.38,
      normal: [0, 0, 1],
      internalDrag: true,
      curve: "SpeedBrake",
      controlRange: 70,
      controlArea: 1,
      ignorePitch: true,
      airbrake: {
        retractedNormal: [0, 0, 1],
        deployedNormal: [0, Math.SQRT1_2, Math.SQRT1_2],
        deployed,
      },
    },
  };
}

/** The plane flown on for `seconds` from level flight at 1 km, SAS holding the nose where it was. */
async function flownOn(craft: PredictionCraft, seconds: number) {
  const { ground: _ground, ...rest } = recordedCraft();
  const r = RADIUS + ALTITUDE;
  const turning = ((2 * Math.PI) / rest.body.rotationPeriod) * r;
  const answer = await predict(
    {
      ...rest,
      craft,
      system: stockSystem(0),
      plan: { steps: [] },
      start: {
        position: [r, 0, 0],
        velocity: [0, turning + SPEED, 0],
        stage: 0,
        throttle: 0.194,
        attitude: { heading: 90, pitch: 6.42, roll: 0 },
        hold: {
          attitude: { kind: "heading", heading: 90, pitch: 6.42 },
          changes: [],
        },
      },
    },
    { paths: keplerPaths, aero: stockAero, batches: 0, maxTime: seconds },
  );
  const run = answer?.runs[answer.centre];
  return { run, last: run?.samples.at(-1) };
}

describe("a plane flown on from level flight with SAS holding its nose", () => {
  it("is still flying two minutes later", async () => {
    const { run, last } = await flownOn(planeInFlight(), 120);
    expect(run?.outcome.kind).not.toBe("impact");
    expect(last?.t).toBeGreaterThan(119);
    expect(last?.flight.altitudeAsl).toBeGreaterThan(ALTITUDE);
  });

  it("is slowed by an open airbrake while its nose stays held", async () => {
    const plane = planeInFlight();
    const closed = await flownOn(planeInFlight([airbrakeOn(plane, false)]), 20);
    const open = await flownOn(planeInFlight([airbrakeOn(plane, true)]), 20);
    for (const { run, last } of [closed, open]) {
      expect(run?.outcome.kind).not.toBe("impact");
      expect(last?.flight.altitudeAsl).toBeGreaterThan(ALTITUDE);
    }
    expect(open.last?.flight.surfaceSpeed).toBeLessThan(
      (closed.last?.flight.surfaceSpeed ?? 0) - 10,
    );
  });
});
