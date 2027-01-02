import {
  DashboardItemContext,
  registerStockBodies,
  startLiveRun,
} from "@ksp-gonogo/core";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { elementsFromState } from "@ksp-gonogo/sitrep-sdk/maths";
import {
  liveRunNow,
  registerCoreReckoners,
  setLiveRun,
  stateAtEpoch,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import craft from "../../../core/src/liveRun/__fixtures__/splashdown-no-link.json";
import rocket from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import {
  type AskedSite,
  isAskedSite,
  terrainAnswer,
} from "../../scripts/landingLossModel";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { WidgetContributions } from "../test/widgetDomSnapshot";
import fall from "./__fixtures__/recorded/mun-fall-inside-delay.json";
import shallow from "./__fixtures__/recorded/mun-shallow-approach.json";
import { LandingStatusComponent } from "./index";
import { lookAtTheGround } from "./siteSurvey";
import { registerTouchdownPlot } from "./touchdownInputs";
import { type SceneInputs, touchdownScene } from "./vesselView";

/** What the plots were last worked out from. */
let plotted: SceneInputs | undefined;
registerTouchdownPlot("watched-ground", (inputs) => {
  plotted = inputs;
  return null;
});

/** A square this wide of level ground reaches past all the craft can see. */
const WIDE = 400_000;

/** Of the places in the circle where level ground would be seen, the share with surveyed ground to draw. */
function groundInCircle(inputs: SceneInputs): number {
  const scene = touchdownScene(inputs);
  const whole = touchdownScene({
    ...inputs,
    siteHeights: Array<number>(4).fill(inputs.siteElevation ?? 0),
    siteHeightsSize: 2,
    siteHeightsExtentMeters: WIDE,
    viewHeights: undefined,
  });
  if (!scene || !whole) return 0;
  let drawn = 0;
  let all = 0;
  for (let x = -0.95; x <= 0.95; x += 0.1) {
    for (let y = -0.95; y <= 0.95; y += 0.1) {
      const way = scene.camera.ray(x, y);
      if (Math.hypot(x, y) > 1 || !whole.meets(way)) continue;
      all++;
      const hit = scene.meets(way);
      if (hit && scene.seen(hit)) drawn++;
    }
  }
  return drawn / all;
}

/** A fall as it was recorded: what stood throughout it, and what was read as it went. */
type Recording = Pick<typeof fall, "samples"> & {
  once: Pick<(typeof fall)["once"], "comms.delay"> & {
    "vessel.propulsion": { availableThrust: number };
    "vessel.control": object;
    "vessel.landing": { predictedTerrainElevation: number };
  };
};

/** The one-way delay of the recorded fall, in seconds: longer than the craft has left to fall. */
const DELAY = fall.once["comms.delay"].oneWaySeconds;
/** The ground where a recorded craft comes down, in metres above the Mun's datum. */
const groundOf = ({ once }: Recording) =>
  once["vessel.landing"].predictedTerrainElevation;
const GROUND = groundOf(fall);
/** The frames drawn to each second. */
const FRAMES = 5;
const MUN_RADIUS = 200_000;
/** The share of its velocity a burn is read to have left the craft. */
const SLOWED = 0.2;
/** The index of the Mun among the listed bodies. */
const MUN = 2;

/** The part of the borrowed craft the recorded craft's engine is put on, by its place in the list. */
const ENGINE_ON = 3;

/**
 * A craft to fly the recorded fall with: a recorded capsule given the engine
 * and the fuel the falling craft reported, since its own parts were not kept.
 */
const TOPICS = (() => {
  const { "vessel.parts": parts, "vessel.flightModel": model } = craft.topics;
  const engines = rocket.physics.parts.flatMap((part) => part.engines);
  const [stage] = fall.once["dv.stages"];
  const fuels = (["LiquidFuel", "Oxidizer"] as const).map((name) => ({
    name,
    amount: stage.resources[name].current,
    maxAmount: stage.resources[name].max,
  }));
  const like = parts.parts[ENGINE_ON].resources.Ablator;
  return {
    ...craft.topics,
    "vessel.structure": {
      ...craft.topics["vessel.structure"],
      currentStage: 1,
    },
    "vessel.identity": {
      ...craft.topics["vessel.identity"],
      parentBodyIndex: MUN,
    },
    "vessel.parts": {
      ...parts,
      parts: parts.parts.map((part, n) =>
        n === ENGINE_ON
          ? {
              ...part,
              inverseStage: 1,
              resources: Object.fromEntries(
                fuels.map(({ name, ...held }) => [name, { ...like, ...held }]),
              ),
            }
          : part,
      ),
    },
    "vessel.flightModel": {
      ...model,
      parts: model.parts.map((part, n) =>
        n === ENGINE_ON
          ? {
              ...part,
              engines,
              resources: fuels.map(({ name }) => ({
                name,
                density: 0.005,
                displayName: name,
                specificHeatCapacity: 2010,
              })),
            }
          : part,
      ),
    },
  };
})();

let stop: (() => void) | undefined;
beforeEach(() => {
  registerCoreReckoners();
  registerStockBodies();
  vi.useFakeTimers();
});
afterEach(() => {
  stop?.();
  setLiveRun(undefined);
  vi.useRealTimers();
});

type Orbit = (typeof fall.samples)[number]["vessel.orbit"];

const DEG = Math.PI / 180;

/** The elements of `orbit` in radians, as the solvers take them. */
const radiansOf = ({ inc, lan, argPe, ...rest }: Orbit) => ({
  ...rest,
  inc: inc * DEG,
  lan: lan * DEG,
  argPe: argPe * DEG,
});

/** `orbit` as it is read at `ut`, with the craft left to coast. */
const orbitAt = (orbit: Orbit, ut: number): Orbit => ({
  ...orbit,
  epoch: ut,
  meanAnomalyAtEpoch:
    orbit.meanAnomalyAtEpoch +
    Math.sqrt(orbit.mu / orbit.sma ** 3) * (ut - orbit.epoch),
});

/** `orbit` once a burn has left the craft `share` of its velocity. */
function slowed(orbit: Orbit, share: number): Orbit {
  const before = stateAtEpoch(radiansOf(orbit));
  if (!before) throw new Error("the orbit places the craft nowhere");
  const [x, y, z] = before.vel;
  const { inc, lan, argPe, ...rest } = elementsFromState(
    { position: before.pos, velocity: [x * share, y * share, z * share] },
    orbit.mu,
    orbit.epoch,
  );
  return {
    ...orbit,
    ...rest,
    inc: inc / DEG,
    lan: lan / DEG,
    argPe: argPe / DEG,
  };
}

/** The height and speeds of a craft where `orbit` has it at its epoch. */
function fallingOn(orbit: Orbit) {
  const { pos, vel } = stateAtEpoch(radiansOf(orbit)) ?? {
    pos: [0, 0, 0],
    vel: [0, 0, 0],
  };
  const radius = Math.hypot(...pos);
  const altitudeAsl = radius - MUN_RADIUS;
  const speed = Math.hypot(...vel);
  return {
    altitudeAsl,
    altitudeTerrain: altitudeAsl - GROUND,
    verticalSpeed: pos.reduce((sum, x, n) => sum + x * vel[n], 0) / radius,
    surfaceSpeed: speed,
    orbitalSpeed: speed,
  };
}

/** The seconds to ignition the widget counts, `0` once it is past, or `undefined` where it gives none. */
function ignitionOf(text: string): number | undefined {
  if (text.includes("past ignition")) return 0;
  const counted = /ignite in (?:(\d+)min )?(\d+)s/.exec(text);
  return counted
    ? Number(counted[1] ?? 0) * 60 + Number(counted[2])
    : undefined;
}

/** The seconds to the ground the widget gives, negative once it gives how long ago the craft was due there, or `undefined` where it gives none. */
function impactOf(text: string): number | undefined {
  if (text.includes("Impact expectednow")) return 0;
  const given = /Impact (in|expected)\s?(?:(\d+)min )?([\d.]+)\s?(ms|s)/.exec(
    text,
  );
  if (!given) return undefined;
  const shown = Number(given[2] ?? 0) * 60 + Number(given[3]);
  const seconds = given[4] === "ms" ? shown / 1_000 : shown;
  return given[1] === "in" ? seconds : -seconds;
}

/** A question about the ground, and where the craft was by the newest reading received when it was asked. */
interface Asked {
  asked: AskedSite;
  /** The game time the craft is shown at. */
  ut: number;
  received: (typeof fall.samples)[number]["vessel.flight"];
}

interface Drawn {
  /** The game time the craft is shown at. */
  ut: number;
  text: string;
  ignition: number | undefined;
  impact: number | undefined;
  /** The share of the craft's circle of view with ground in it, where the game answers about the ground. */
  ground: number | undefined;
}

interface Watched {
  drawn: Drawn[];
  /** When the prediction first had the craft reaching the ground. */
  impactUt: number;
  /** How far the prediction that stands at the end reaches. */
  knownTo: number | undefined;
  /** Everything on screen at the end, with the marks a figure is read out with. */
  spoken: string;
  questions: Asked[];
}

/**
 * Landing Status over the recorded fall, drawn from `delay` seconds away.
 * `armed` is how many readings with fly-by-wire on come before it, through
 * which no prediction can be flown. From the game time `lit` the craft is read
 * with its engine burning and a fifth of the velocity it fell with. Without
 * `strip` the ground along its path is never heard of. With `survey` the game
 * answers what the widget asks about the ground.
 */
async function watchTheFall({
  recording = fall,
  delay,
  armed = 0,
  lit = Number.POSITIVE_INFINITY,
  strip = true,
  survey = false,
}: {
  recording?: Recording;
  delay: number;
  armed?: number;
  lit?: number;
  strip?: boolean;
  survey?: boolean;
}): Promise<Watched> {
  const ground = groundOf(recording);
  const fixture = setupStreamFixture({
    delaySeconds: delay,
    suspendFrames: true,
  });
  stop = startLiveRun({
    watch: (topic, onValue) =>
      fixture.client.subscribeFrames(topic, (payload, meta) =>
        onValue(payload, meta?.validAt, true, meta?.deliveredAt),
      ),
    paths: () => keplerSource,
    readElsewhere: () => true,
    terrain: () => ({
      label: "terrain",
      heights: async (_body, points) => points.map(() => ground),
    }),
    client: {
      predict: async (request) =>
        predict(request.input, {
          paths: request.paths,
          batches: request.batches,
          maxTime: request.maxTime,
        }),
    },
  });
  const settle = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  plotted = undefined;
  const questions: Asked[] = [];
  let received = recording.samples[0]["vessel.flight"];
  let at = recording.samples[0].ut;
  fixture.transport.setCommandHandler((command, args) => {
    if (!survey || command !== "system.terrain.site" || !isAskedSite(args))
      return undefined;
    questions.push({ asked: args, ut: at + delay, received });
    return { success: true, payload: terrainAnswer(args, ground) };
  });
  const { container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "fall" }}>
        {survey ? (
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent id="fall" w={14} h={24} />
          </WidgetContributions>
        ) : (
          <LandingStatusComponent id="fall" w={14} h={24} />
        )}
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const emit = (topic: string, payload: unknown, validAt: number) =>
    fixture.transport.emit(topic, payload, {
      validAt,
      deliveredAt: validAt + delay,
    });
  const [first] = recording.samples;
  const {
    "vessel.orbit": _orbit,
    "vessel.flight": _flight,
    ...craftTopics
  } = TOPICS;
  const standing = {
    ...craftTopics,
    ...recording.once,
    ...(!strip && { "vessel.landing": null }),
  };
  /* Each of these is a second apart, and the last of them half a minute before the recording. */
  for (let left = armed; left > 0; left--) {
    const ut = first.ut - 30 - left;
    act(() => {
      const armedToo = {
        ...standing,
        "vessel.control": {
          ...recording.once["vessel.control"],
          flyByWire: true,
        },
      };
      for (const [topic, payload] of Object.entries(armedToo))
        emit(topic, payload, ut);
      emit("vessel.flight", first["vessel.flight"], ut);
      emit("vessel.orbit", orbitAt(first["vessel.orbit"], ut), ut);
      fixture.emitFrame();
    });
    await settle(1_000);
    act(() => fixture.wall.advanceBy(left === 1 ? 31 : 1));
  }

  const drawn: Drawn[] = [];
  let impactUt: number | undefined;
  let burned: Orbit | undefined;
  const end = recording.samples.at(-1)?.ut ?? at;
  for (let next = 0; at < end; at += 1 / FRAMES) {
    act(() => {
      if (next === 0)
        for (const [topic, payload] of Object.entries(standing))
          emit(topic, payload, first.ut);
      for (; (recording.samples[next]?.ut ?? end + 1) <= at; next++) {
        const { ut, ...topics } = recording.samples[next];
        if (ut >= lit) burned ??= slowed(topics["vessel.orbit"], SLOWED);
        const orbit = burned && orbitAt(burned, ut);
        const readings = {
          ...topics,
          ...(orbit && {
            "vessel.orbit": orbit,
            "vessel.flight": {
              ...topics["vessel.flight"],
              ...fallingOn(orbit),
            },
            "vessel.control": {
              ...recording.once["vessel.control"],
              throttle: 1,
            },
            "vessel.propulsion": {
              ...recording.once["vessel.propulsion"],
              currentThrust:
                recording.once["vessel.propulsion"].availableThrust,
            },
          }),
        };
        received = readings["vessel.flight"];
        for (const [topic, payload] of Object.entries(readings))
          emit(topic, payload, ut);
      }
      fixture.emitFrame();
      if (survey) lookAtTheGround();
    });
    await settle(1_000 / FRAMES);
    const run = liveRunNow();
    if (run?.outcome?.kind === "impact") impactUt ??= run.outcome.ut;
    const text = visibleText(container);
    drawn.push({
      ut: at + delay,
      text,
      ignition: ignitionOf(text),
      impact: impactOf(text),
      ground: plotted && groundInCircle(plotted),
    });
    act(() => fixture.wall.advanceBy(1 / FRAMES));
  }
  if (impactUt === undefined) throw new Error("no run brought the craft down");
  const spoken = container.textContent ?? "";
  return { drawn, impactUt, knownTo: liveRunNow()?.endUt, spoken, questions };
}

/** Every figure of `counts` that is higher than the one drawn before it. */
const rises = (counts: (number | undefined)[]) =>
  counts
    .filter((n): n is number => n !== undefined)
    .filter((n, i, all) => i > 0 && n > all[i - 1]);

/** The vertical speed row: the speed last received, then the predicted one. */
const PREDICTED_VERTICAL_170 = /VerticalLast observed\d+\s?m\/sPrediction170/;

/** The predicted speed as it is read out, marked as modelled. */
const PREDICTED_VERTICAL_MARKED = /170\s*m\/s\s*metres per second, modelled/;

describe("a fall predicted to end before the news of its end can arrive", () => {
  it.each([
    { before: "nothing out of the ordinary", armed: 0 },
    { before: "a spell on fly-by-wire", armed: 20 },
  ])("counts down once and stays at the ground, after $before", async ({
    armed,
  }) => {
    const { drawn, impactUt, knownTo, spoken } = await watchTheFall({
      delay: DELAY,
      armed,
    });

    const down = drawn.filter((d) => d.ut > impactUt + 1);
    expect(down.length).toBeGreaterThan(FRAMES * 5);
    expect(drawn.filter((d) => d.ignition !== undefined)).not.toEqual([]);
    expect(rises(drawn.map((d) => d.ignition))).toEqual([]);
    expect(rises(drawn.map((d) => d.impact))).toEqual([]);
    /* The stores and the link go on being predicted with the craft at rest. */
    expect(knownTo).toBeGreaterThan(impactUt + 60);
    expect(spoken).toMatch(PREDICTED_VERTICAL_MARKED);
    for (const { text, ut, impact } of down) {
      expect(Math.abs((impact ?? Number.NaN) - (impactUt - ut))).toBeLessThan(
        1.5,
      );
      expect(text).toMatch(PREDICTED_VERTICAL_170);
      expect(text).toMatch(/Prediction1\.57/);
      expect(text).not.toMatch(/touchdown confirmed|destroyed|crash/i);
    }
  }, 120_000);

  it.each([
    { ground: "with the ground ahead heard of", strip: true },
    { ground: "before the ground ahead is heard of", strip: false },
  ])("times the fall from the height the craft has now, $ground", async ({
    strip,
  }) => {
    const { drawn, impactUt } = await watchTheFall({ delay: DELAY, strip });

    /* The first frames are drawn before a prediction has been flown. */
    const falling = drawn.slice(FRAMES).filter((d) => d.ut < impactUt);
    expect(falling.length).toBeGreaterThan(FRAMES * 5);
    for (const { ut, impact } of falling)
      expect(Math.abs((impact ?? Number.NaN) - (impactUt - ut))).toBeLessThan(
        1.5,
      );
  }, 120_000);

  it("asks for the ground about the craft as it was received, before the predicted impact and after", async () => {
    const { drawn, questions, impactUt } = await watchTheFall({
      delay: DELAY,
      survey: true,
    });

    expect(questions.some((q) => q.ut < impactUt)).toBe(true);
    expect(questions.some((q) => q.ut > impactUt)).toBe(true);
    for (const { asked, received } of questions) {
      expect(asked.fromLatitude).toBeCloseTo(received.latitude, 3);
      const turn = (asked.fromLongitude - received.longitude) % 360;
      expect(Math.abs(turn) % 360).toBeCloseTo(0, 3);
      expect(asked.heightAboveTerrain).toBeCloseTo(received.altitudeTerrain, 0);
    }
    /* The craft last received is that far short of the site, wherever the prediction has it by now. */
    expect(drawn.at(-1)?.text).toContain("4 km downrange");
  }, 120_000);

  it("keeps the ground in the circle of a craft coming in low with the signal up", async () => {
    const { drawn } = await watchTheFall({
      recording: shallow,
      delay: shallow.once["comms.delay"].oneWaySeconds,
      survey: true,
    });
    /* The first second goes by before the ground is asked about and drawn. */
    const shares = drawn.slice(FRAMES).map((d) => d.ground ?? 0);
    expect(Math.min(...shares)).toBeGreaterThan(0.9);
    expect(Math.min(...shares.slice(-4 * FRAMES))).toBeGreaterThan(0.99);
  }, 120_000);

  it("shows the burn once it is heard of, past the predicted impact", async () => {
    const lit = fall.samples[8].ut;
    const { drawn, impactUt } = await watchTheFall({ delay: DELAY, lit });

    expect(lit + DELAY).toBeGreaterThan(impactUt + 2);
    const before = drawn.filter((d) => d.ut < lit + DELAY);
    expect(rises(before.map((d) => d.ignition))).toEqual([]);
    expect(before.at(-1)?.text).toMatch(PREDICTED_VERTICAL_170);
    expect(before.at(-1)?.text).not.toContain("burning");
    const after = drawn.filter((d) => d.ut > lit + DELAY + 1);
    for (const { text } of after) {
      expect(text).toContain("burning");
      expect(text).not.toMatch(
        /Vertical(Last observed\d+\s?m\/sPrediction)?170/,
      );
    }
  }, 120_000);

  it("gives the craft's own readings where nothing is delayed", async () => {
    const { drawn } = await watchTheFall({ delay: 0 });

    expect(drawn.filter((d) => d.ignition !== undefined)).not.toEqual([]);
    expect(rises(drawn.map((d) => d.ignition))).toEqual([]);
    expect(drawn.every((d) => !d.text.includes("Prediction"))).toBe(true);
    expect(drawn.at(-1)?.text).toMatch(/Altitude ASL5\.56/);
  }, 120_000);
});
