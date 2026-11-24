import { readFileSync } from "node:fs";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import { tableAero } from "./test/tableAero";
import { conicPlaces, keplerPaths } from "./testing/keplerPaths";
import type { PilotEvent, PredictionInput } from "./types";

const load = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"),
  );

/** The recorded input a fixture holds, an object with the craft in it. */
function isPredictionInput(value: unknown): value is PredictionInput {
  return typeof value === "object" && value !== null && "craft" in value;
}

/*
 * A small rocket's tables as FAR published them, flown straight up. The pod and
 * chute left after the last separation are statically unstable nose first
 * under FAR, so a craft nobody steers tumbles in the thin air and settles
 * heat shield first. That is the aerodynamics and not a lost attitude, which
 * only a pilot holding the craft to one can lose.
 */
class UpThenCoast implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  readonly finished = false;
  private staged = 0;
  private lastStage = -10;

  constructor(private readonly holdsThroughTheCoast: boolean) {}

  step(s: PilotState): PilotCommand {
    let stage = 0;
    if (
      this.staged === 0 ||
      (s.availableThrust < 1 && s.t - this.lastStage > 1 && this.staged < 4)
    ) {
      stage = 1;
      this.staged += 1;
      this.lastStage = s.t;
    }
    const burning = this.staged < 4 || s.availableThrust >= 1;
    const attitude =
      burning || this.holdsThroughTheCoast
        ? { kind: "heading" as const, heading: 90, pitch: 90 }
        : undefined;
    return { throttle: burning ? 1 : 0, attitude, stage };
  }
}

const pilot = (holds: boolean): Pilot => ({
  id: "test:up-then-coast",
  begin: () => new UpThenCoast(holds),
});

describe("a craft left to follow its aerodynamics", () => {
  const recorded = load("kerbal1-far.input.json");
  if (!isPredictionInput(recorded)) throw new Error("not a prediction input");
  const input = {
    ...recorded,
    system: recorded.system && {
      ...recorded.system,
      ephemeris: conicPlaces(recorded.system),
    },
  };
  const data = load("kerbal1-far-tables.json");
  const fly = (holds: boolean) =>
    simulate(input, {
      paths: keplerPaths,
      aero: tableAero,
      aeroData: data,
      pilot: pilot(holds),
    });

  it("tumbles through the coast and is not called a departure", async () => {
    const run = await fly(false);
    expect(run.maxAngleOfAttack).toBeGreaterThan(90);
    expect(run.departedAt).toBeUndefined();
  }, 60_000);

  it("carries the angle on both sides of the airflow as the pod tumbles", async () => {
    const run = await fly(false);
    const angles = run.samples.flatMap((s) =>
      s.attitude.angleOfAttack === null ? [] : [s.attitude.angleOfAttack],
    );
    expect(angles.some((a) => a > 90)).toBe(true);
    expect(angles.some((a) => a < -90)).toBe(true);
  }, 60_000);

  it("is a departure when the pilot is holding it to an attitude it is pointed away from", async () => {
    const run = await fly(true);
    expect(run.departedAt).toBeDefined();
  }, 60_000);
});
