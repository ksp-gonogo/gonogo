import type {
  ModelGap,
  PilotEvent,
  PlanStep,
  Prediction,
  PredictionClient,
  PredictionInput,
  PredictionRun,
  StepFeasibility,
} from "@ksp-gonogo/prediction";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  type ModeRun,
  type ModeSourceContext,
  type PredictionGap,
  type PredictionModel,
  registerModeSource,
  Situation,
  type SystemBodies,
  type VesselFlightModel,
  type VesselIdentity,
  type VesselManeuver,
  type VesselOrbit,
  type VesselParts,
  type VesselStructure,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  getPredictionModels,
  onPredictionModelsChange,
} from "@ksp-gonogo/sitrep-sdk/registry";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { useMemo, useSyncExternalStore } from "react";
import {
  massDisagreement,
  type NoPrediction,
  num,
  predictionInput,
  systemOf,
} from "./editorAdapter";
import {
  burnId,
  type FlightReadings,
  flightPredictionInput,
  type NoFlightPrediction,
  nodeBurns,
} from "./flightAdapter";
import {
  type LandingBasis,
  landingBasis,
  type PlanningLanding,
  summariseLanding,
} from "./planningLanding";
import { planningFrames } from "./predictedFrames";
import { stockPowerModel } from "./stockPower";

/**
 * Where planning mode's prediction stands:
 *
 * - `"none"`: there is no craft, no plan, or no flight-model figures for the craft yet
 * - `"unsupported"`: the model cannot fly this craft, and `why` says which way
 * - `"running"`: a prediction for the craft and plan as they are now is being flown
 * - `"ready"`: `prediction` is for the craft and plan as they are now. It has its main run from the start and gains its drawn runs a batch at a time, until it holds as many as its `planned`
 * - `"failed"`: the prediction stopped on an error
 */
export type PlanningRun =
  | { status: "none" }
  | { status: "unsupported"; why: NoPrediction | NoFlightPrediction }
  | { status: "running" }
  | { status: "ready"; prediction: Prediction }
  | { status: "failed"; message: string };

const NO_GAPS: readonly ModelGap[] = [];

interface State {
  run: PlanningRun;
  steps: readonly PlanStep[] | undefined;
  gaps: readonly ModelGap[];
  /** The number of the prediction's run the tiles read. */
  centre: number;
  /** Where the run the tiles read comes down. Absent without a ready prediction. */
  landing: PlanningLanding | undefined;
}

const START: State = {
  run: { status: "none" },
  steps: undefined,
  gaps: NO_GAPS,
  centre: 0,
  landing: undefined,
};
let state: State = START;
let client: PredictionClient | undefined;
/* Counts each client given, so a prediction is flown again on a new one. */
let clientCount = 0;
let warn:
  | ((message: string, context: Record<string, unknown>) => void)
  | undefined;
const listeners = new Set<() => void>();
/* Set while the planning source runs: has it look again at what it was given. */
let refresh: (() => void) | undefined;
/* Set while a prediction is ready: moves the tiles onto another of its runs. */
let choose: ((run: number) => void) | undefined;

function set(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
const usePlanningState = (): State =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );

/**
 * Gives planning mode the worker its predictions run in, and somewhere to say
 * that the editor craft's parts do not add up to the game's own figures.
 * Without a worker, planning mode shows the craft and predicts nothing.
 */
export function setPredictionClient(
  next: PredictionClient | undefined,
  onWarning?: (message: string, context: Record<string, unknown>) => void,
): void {
  client = next;
  clientCount += 1;
  warn = onWarning;
  refresh?.();
}

/** Sets the Flight Plan steps planning mode predicts the craft through, or `undefined` for no plan. */
export function setPlanningSteps(steps: readonly PlanStep[] | undefined): void {
  if (JSON.stringify(steps) === JSON.stringify(state.steps)) return;
  set({ steps });
  refresh?.();
}

/**
 * Sets which run of the prediction the planning tiles read, by the run's own
 * number: 0 is the main run, which they read until told otherwise. A drawn
 * run is flown again for its full samples first, and the tiles change over
 * when it arrives. Asking for the run they already read does nothing. A new
 * prediction starts on its main run again. Without a ready prediction this
 * does nothing.
 */
export function setPlanningCentre(run: number): void {
  choose?.(run);
}

/** The number of the prediction's run the planning tiles read. 0 is the main run. */
export function usePlanningCentre(): number {
  return usePlanningState().centre;
}

/** Where planning mode's prediction stands. */
export function usePlanningRun(): PlanningRun {
  return usePlanningState().run;
}

/** How many of the prediction's runs met each plan step the model can fly, by step id. `undefined` without a prediction. */
export function usePlanningFeasibility():
  | ReadonlyMap<string, StepFeasibility>
  | undefined {
  const { run } = usePlanningState();
  return useMemo(
    () =>
      run.status === "ready"
        ? new Map(run.prediction.feasibility.map((f) => [f.stepId, f]))
        : undefined,
    [run],
  );
}

/** Where, when and how fast the run the planning tiles read comes down, with the spread across the drawn runs. `undefined` without a ready prediction. */
export function usePlanningLanding(): PlanningLanding | undefined {
  return usePlanningState().landing;
}

/** What the models in a prediction leave out, such as random failures, each with the words to show. Empty without a prediction. */
export function usePlanningModelGaps(): readonly PredictionGap[] {
  const { run } = usePlanningState();
  return run.status === "ready"
    ? (run.prediction.modelGaps ?? NO_MODEL_GAPS)
    : NO_MODEL_GAPS;
}

const NO_MODEL_GAPS: readonly PredictionGap[] = [];

/** What the prediction leaves out for this craft and plan. Empty without a prediction. */
export function usePlanningGaps(): readonly ModelGap[] {
  return usePlanningState().gaps;
}

/**
 * The prediction's gaps, less the action groups when the craft binds nothing
 * to any group the plan fires: a group with nothing on it changes nothing, so
 * leaving it out of the flight leaves nothing out.
 */
function gapsFor(
  prediction: Prediction,
  craft: Pick<EditorCraft, "actionGroups">,
  steps: readonly PlanStep[] | undefined,
): readonly ModelGap[] {
  const bound = new Set(
    craft.actionGroups.flatMap((g) => {
      const custom = /^Custom(\d+)$/.exec(g.group);
      return custom ? [Number(custom[1])] : [];
    }),
  );
  const fired = (steps ?? []).flatMap((s) =>
    (s.intents ?? []).map((i) => i.group),
  );
  return fired.some((group) => bound.has(group))
    ? prediction.gaps
    : prediction.gaps.filter((g) => g !== "action-groups");
}

/**
 * A pilot's event in plain words for the Timeline, or `undefined` for one
 * that is marked another way or says nothing an operator jumps to. A script's
 * own steering line is read for the pitch it asks.
 */
export function markLabel(event: PilotEvent): string | undefined {
  /* Each stage is marked from the run's own stage list, by number. */
  if (event.kind === "stage" || event.kind === "note") return undefined;
  if (event.kind === "error") return "Pilot stopped";
  if (event.height !== undefined)
    return `${event.text} ${writeQuantity(value("m", event.height), { decimals: 1 })}`;
  if (event.kind !== "steer") return event.text;
  const heading = /^heading\(\s*[\d.]+\s*,\s*(-?[\d.]+)\s*\)$/i.exec(
    event.text,
  );
  if (heading) {
    return `Pitch to ${writeQuantity(value("°", Number(heading[1])), { decimals: 0 })}`;
  }
  if (/^srfprograde$/i.test(event.text)) return "Hold surface prograde";
  if (/^prograde$/i.test(event.text)) return "Hold prograde";
  return event.text;
}

/** The moments of a run an operator can jump to: each stage, each plan step reached and each thing the pilot did. */
function marksOf(
  run: PredictionRun,
  baseUt: number,
  steps: readonly PlanStep[] | undefined,
): { ut: number; label: string }[] {
  const stepName = new Map(
    (steps ?? []).map((s, i) => [s.id, `Step ${i + 1}`]),
  );
  return [
    ...run.stages.map((m) => ({ t: m.t, label: `Stage ${m.stage}` })),
    /* A step the plan's own list does not name, such as a manoeuvre node's burn, is marked by the pilot's events instead. */
    ...run.steps.flatMap((s) => {
      const label = stepName.get(s.stepId);
      return s.reachedAt === undefined || label === undefined
        ? []
        : [{ t: s.reachedAt, label }];
    }),
    ...run.events.flatMap((e) => {
      const label = markLabel(e);
      return label === undefined ? [] : [{ t: e.t, label }];
    }),
  ]
    .sort((a, b) => a.t - b.t)
    .map((m) => ({ ut: baseUt + m.t, label: m.label }));
}

/** Mass or centre-of-mass disagreement with the game above which the craft's figures are reported as not adding up. */
const MASS_TOLERANCE = 0.01;
const CENTRE_TOLERANCE = 0.1;

/* The prediction's samples go as frames, so this stays empty, and the same array, for the host to tell that only the runs changed. */
const NO_SAMPLES: readonly never[] = [];

/** The Topics the source watches for itself, whose readings a prediction model is handed from the same watch. */
const OWN_TOPICS: readonly string[] = [
  "editor.craft",
  "editor.parts",
  "editor.physics",
  "editor.launch",
  "trackingStation.bodies",
];

/** What the source has heard of the editor, as it arrived. */
interface Heard {
  craft?: EditorCraft;
  /** The game time the craft was read at. */
  craftAt?: number;
  parts?: EditorParts;
  physics?: EditorPhysics;
  launch?: EditorLaunch;
  bodies?: SystemBodies;
}

/** How one round of predictions for a craft and plan is published. */
interface RoundOf {
  /** The game time the run's start stands for. */
  baseUt: number;
  publish: ModeSourceContext["publish"];
  /** The frames a run is shown from, or the craft alone with no run. */
  framesOf: (run: PredictionRun | undefined) => readonly string[];
  gapsOf: (prediction: Prediction) => readonly ModelGap[];
  /** The game time the Timeline counts T+0 from, for the run the tiles read. */
  launchUtOf: (reading: PredictionRun | undefined) => number | undefined;
  marksOf: (reading: PredictionRun) => { ut: number; label: string }[];
}

/** Wraps a frame builder so each run's frames are built once and published as the same array every time. */
function framesOnce(
  build: (run: PredictionRun | undefined) => { frames: readonly string[] },
): (run: PredictionRun | undefined) => readonly string[] {
  const built = new Map<PredictionRun | undefined, readonly string[]>();
  return (run) => {
    const had = built.get(run);
    if (had) return had;
    const { frames } = build(run);
    built.set(run, frames);
    return frames;
  };
}

/**
 * One round of predictions: what is said and published as its runs arrive,
 * and the flight of its input. `fly` answers how to end the round.
 */
function newRound(of: RoundOf) {
  const tracks = new WeakMap<PredictionRun, ModeRun["samples"]>();
  const trackOf = (run: PredictionRun) => {
    const had = tracks.get(run);
    if (had) return had;
    /* A run's path is drawn over the body it starts about alone: the stretch about another body is on another map. */
    const samples = run.track.flatMap((p) =>
      p.body !== undefined
        ? []
        : [
            {
              topic: "vessel.flight",
              validAt: of.baseUt + p.t,
              payload: {
                latitude: p.latitude,
                longitude: p.longitude,
                altitudeAsl: p.altitude,
              },
            },
          ],
    );
    tracks.set(run, samples);
    return samples;
  };
  let basis: LandingBasis | undefined;
  const say = (run: PlanningRun, reading?: PredictionRun) => {
    const prediction = run.status === "ready" ? run.prediction : undefined;
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    set({
      run,
      centre: reading?.run ?? 0,
      gaps: prediction ? of.gapsOf(prediction) : NO_GAPS,
      landing:
        prediction && reading && basis
          ? summariseLanding(reading, drawn, basis)
          : undefined,
    });
    const share = prediction ? 1 / Math.max(1, prediction.planned - 1) : 1;
    const launchUt = of.launchUtOf(reading);
    of.publish({
      startUt: of.baseUt,
      endUt:
        of.baseUt +
        Math.max(reading?.outcome.t ?? 0, reading?.resources?.at(-1)?.t ?? 0),
      samples: NO_SAMPLES,
      frames: of.framesOf(reading),
      ...(drawn.length > 0
        ? {
            runs: drawn.map((r) => ({
              weight: r.weight * share,
              landed:
                r.outcome.kind === "impact" && r.outcome.body === undefined,
              samples: trackOf(r),
            })),
          }
        : {}),
      ...(reading
        ? {
            marks: of.marksOf(reading),
            ...(launchUt !== undefined ? { launchUt } : {}),
          }
        : { noTimeline: "No predicted run" }),
    });
  };

  const fly = (input: PredictionInput): (() => void) | undefined => {
    const flying = client;
    if (!flying) return undefined;
    basis = landingBasis(input.craft.parts, input.body.atmosphere?.table);
    say({ status: "running" });
    let stale = false;
    let latest: Prediction | undefined;
    /* The run the tiles read, and the number last asked for. */
    let reading: PredictionRun | undefined;
    let wanted = 0;
    const take = (prediction: Prediction | undefined) => {
      if (stale || !prediction || prediction === latest) return;
      reading ??= prediction.runs[prediction.centre];
      latest = prediction;
      say({ status: "ready", prediction }, reading);
    };
    choose = (number) => {
      if (stale || number === wanted) return;
      wanted = number;
      const flown =
        number === (latest?.centre ?? 0)
          ? Promise.resolve(latest?.runs[number])
          : flying.full(number);
      const settle = (full: PredictionRun | undefined) => {
        if (stale || wanted !== number || !latest) return;
        /* A run that could not be flown leaves the tiles where they are, and free to be asked again. */
        if (!full) {
          wanted = reading?.run ?? 0;
          return;
        }
        if (full === reading) return;
        reading = full;
        say({ status: "ready", prediction: latest }, full);
      };
      flown.then(settle, () => settle(undefined));
    };
    flying.predict({ input, onPartial: take }).then(take, (e: unknown) => {
      if (stale) return;
      say({
        status: "failed",
        message: e instanceof Error ? e.message : String(e),
      });
    });
    return () => {
      stale = true;
      flying.cancel();
    };
  };
  return { say, fly };
}

/**
 * Watches the Topics each registered prediction model builds from, beside the
 * `own` Topics a source already watches and hands over with `heard`, and
 * builds the models from what they last said. `onChange` is called when a
 * Topic says something new or the registered models change.
 */
function watchModels(
  watch: ModeSourceContext["watch"],
  own: readonly string[],
  onChange: () => void,
) {
  const topics = new Map<string, unknown>();
  const watches = new Map<string, () => void>();
  const watchTopics = () => {
    for (const def of getPredictionModels()) {
      const wanted = [
        ...def.deps,
        ...(def.requires ? [`${def.requires}.available`] : []),
      ];
      for (const topic of wanted) {
        if (watches.has(topic) || own.includes(topic)) continue;
        watches.set(
          topic,
          watch(topic, (payload, _validAt, current) => {
            if (!current) return;
            topics.set(
              topic,
              payload == null
                ? undefined
                : wrapTopicPayload(topic as never, payload as never),
            );
            onChange();
          }),
        );
      }
    }
  };
  /* A model that throws is left out and said once. */
  const failed = new Set<string>();
  const build = (): PredictionModel[] =>
    getPredictionModels().flatMap((def) => {
      if (def.requires && topics.get(`${def.requires}.available`) !== true)
        return [];
      try {
        const model = def.build(
          Object.fromEntries(
            def.deps.map((topic) => [topic, topics.get(topic)]),
          ) as never,
        );
        return model ? [model] : [];
      } catch (e) {
        if (!failed.has(def.id))
          warn?.("A prediction model could not be built", {
            model: def.id,
            error: e instanceof Error ? e.message : String(e),
          });
        failed.add(def.id);
        return [];
      }
    });
  watchTopics();
  const stopRegistry = onPredictionModelsChange(() => {
    watchTopics();
    onChange();
  });
  return {
    build,
    heard: (topic: string, value: unknown) => topics.set(topic, value),
    stop: () => {
      stopRegistry();
      for (const release of watches.values()) release();
    },
  };
}

/**
 * The planning mode's source: it watches the craft in the vehicle editor, its
 * parts, its flight-model figures, the launch site and the bodies, predicts
 * the craft's flight through the Flight Plan whenever the craft's revision or
 * the plan changes, and publishes the craft and its predicted flight.
 */
function startEditor({ watch, publish }: ModeSourceContext): () => void {
  const heard: Heard = {};
  let stopped = false;
  let key: string | undefined;
  const models = watchModels(watch, OWN_TOPICS, () => look());
  /* Ends whatever the craft and plan as they were had in flight. */
  let endRound: (() => void) | undefined;

  const look = () => {
    if (stopped) return;
    const { craft, parts, physics, launch, craftAt } = heard;
    const steps = state.steps;
    if (!craft || !parts || num(craft.revision) !== num(parts.revision)) return;
    const found = heard.bodies?.bodies.find((b) => b.name === launch?.bodyName);
    const body =
      launch && found?.index != null
        ? {
            name: launch.bodyName,
            index: found.index,
            atmosphereDepth: num(launch.atmosphere?.depth) ?? 0,
            padAltitude: num(launch.altitude) ?? 0,
          }
        : undefined;
    const figures = {
      radius: num(found?.radius),
      mu: num(found?.gravParameter),
      rotationPeriod: num(found?.rotationPeriod),
    };
    const stock = physics
      ? stockPowerModel(parts, physics, heard.bodies !== undefined)
      : undefined;
    const flown = [...(stock ? [stock] : []), ...models.build()];
    const next = JSON.stringify([
      flown,
      num(craft.revision),
      num(physics?.revision),
      craft.dvReady,
      steps ?? null,
      launch?.siteName,
      launch?.bodyName,
      body?.index,
      figures,
      clientCount,
    ]);
    if (next === key) return;
    key = next;
    endRound?.();
    endRound = undefined;
    choose = undefined;

    const baseUt = craftAt ?? 0;
    const others = (heard.bodies?.bodies ?? []).flatMap((b) =>
      b.name ? [{ name: b.name, index: b.index }] : [],
    );
    /* The frames a run is shown from are built once, so the same run is published as the same array every time. */
    const framesOf = framesOnce((run) =>
      planningFrames({
        baseUt,
        craft,
        parts,
        body,
        bodies: others,
        run,
        steps,
      }),
    );
    const round = newRound({
      baseUt,
      publish,
      framesOf,
      gapsOf: (prediction) => gapsFor(prediction, craft, steps),
      launchUtOf: (reading) => baseUt + (reading?.stages[0]?.t ?? 0),
      marksOf: (reading) => marksOf(reading, baseUt, steps),
    });
    const say = round.say;

    const planned = steps && steps.length > 0 ? steps : undefined;
    if (!physics || !launch || !planned || !client) {
      say({ status: "none" });
      return;
    }
    if (
      figures.radius === undefined ||
      figures.mu === undefined ||
      figures.rotationPeriod === undefined
    ) {
      say({ status: "none" });
      return;
    }
    const made = predictionInput(
      craft,
      parts,
      physics,
      launch,
      {
        radius: figures.radius,
        mu: figures.mu,
        rotationPeriod: figures.rotationPeriod,
      },
      planned,
    );
    /* The other bodies are given for the run to fly among, as they stand at the moment the craft was read. */
    const input =
      typeof made === "string"
        ? made
        : {
            ...made,
            ...(heard.bodies ? { system: systemOf(heard.bodies, baseUt) } : {}),
            ...(flown.length > 0 ? { models: flown } : {}),
          };
    if (typeof input === "string") {
      /* The next sample of the editor brings the three back to one revision. */
      if (input === "revisions-differ") {
        key = undefined;
        return;
      }
      say({ status: "unsupported", why: input });
      return;
    }
    const off = massDisagreement(craft, input);
    if (
      off.mass > MASS_TOLERANCE ||
      off.dryMass > MASS_TOLERANCE ||
      (off.centre ?? 0) > CENTRE_TOLERANCE
    ) {
      warn?.("The editor craft's parts do not add up to the game's figures", {
        revision: num(craft.revision),
        ...off,
      });
    }

    endRound = round.fly(input);
  };

  /*
   * A value that is not the editor's present state changes nothing: what was
   * last published stands until a current one arrives.
   */
  const hear =
    <K extends keyof Heard>(topic: string, field: K) =>
    (payload: unknown, validAt: number | undefined, current: boolean) => {
      if (!current) return;
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(topic as never, payload as never) as Heard[K]);
      models.heard(topic, heard[field]);
      if (field === "craft") heard.craftAt = validAt;
      if (field === "craft" && payload == null) {
        key = undefined;
        endRound?.();
        endRound = undefined;
        choose = undefined;
        set({
          run: { status: "none" },
          gaps: NO_GAPS,
          centre: 0,
          landing: undefined,
        });
        publish({
          startUt: 0,
          endUt: 0,
          samples: NO_SAMPLES,
          noTimeline: "No predicted run",
        });
        return;
      }
      look();
    };
  const releases = [
    watch("editor.craft", hear("editor.craft", "craft")),
    watch("editor.parts", hear("editor.parts", "parts")),
    watch("editor.physics", hear("editor.physics", "physics")),
    watch("editor.launch", hear("editor.launch", "launch")),
    watch("trackingStation.bodies", hear("trackingStation.bodies", "bodies")),
  ];
  refresh = look;

  return () => {
    stopped = true;
    models.stop();
    if (refresh === look) refresh = undefined;
    choose = undefined;
    endRound?.();
    for (const release of releases) release();
    set({
      run: { status: "none" },
      gaps: NO_GAPS,
      centre: 0,
      landing: undefined,
    });
  };
}

/** The Topics the flight source watches for itself. */
const FLIGHT_TOPICS: readonly string[] = [
  "vessel.orbit",
  "vessel.parts",
  "vessel.flightModel",
  "vessel.maneuver",
  "vessel.structure",
  "vessel.identity",
  "trackingStation.bodies",
];

/** What the flight source has heard of the craft, as it arrived. */
interface FlightHeard {
  orbit?: VesselOrbit;
  /** The game time the orbit was read at, which a prediction starts from. */
  orbitAt?: number;
  parts?: VesselParts;
  model?: VesselFlightModel;
  maneuver?: VesselManeuver;
  /** `vessel.maneuver` as the wire carried it, for the predicted frames to carry on. */
  maneuverWire?: { nodes?: unknown; planner?: string | null };
  structure?: VesselStructure;
  identity?: VesselIdentity;
  bodies?: SystemBodies;
}

/**
 * The planning mode's source in flight: it starts each prediction from the
 * craft as it flies, at the moment its orbit was last read, and flies its
 * manoeuvre nodes and then the Flight Plan. It predicts again when the nodes,
 * the plan, the craft's parts or the body it is about change, and not as the
 * craft moves along its orbit, so the prediction stands still while the
 * operator reads it. It only reads: nothing here sends a command.
 */
function startFlight({ watch, publish }: ModeSourceContext): () => void {
  const heard: FlightHeard = {};
  let stopped = false;
  let key: string | undefined;
  let endRound: (() => void) | undefined;
  const models = watchModels(watch, FLIGHT_TOPICS, () => look());

  const look = () => {
    if (stopped) return;
    const { orbit, orbitAt, parts, model, structure, bodies, identity } = heard;
    const steps = state.steps ?? [];
    if (!orbit || orbitAt === undefined || !parts || !model || !structure)
      return;
    if (!bodies) return;
    const next = JSON.stringify([
      [...parts.parts.map((p) => p.id)].sort(),
      model.parts.map((p) => p.id).sort(),
      model.bodyName,
      orbit.referenceBodyIndex,
      structure.currentStage,
      /* Each node by its own game time, which does not move as the craft does. */
      nodeBurns(heard.maneuver, 0),
      steps,
      getPredictionModels().map((d) => d.id),
      clientCount,
    ]);
    if (next === key) return;
    key = next;
    endRound?.();
    endRound = undefined;
    choose = undefined;

    const baseUt = orbitAt;
    const readings: FlightReadings = {
      orbit,
      parts,
      model,
      stage: structure.currentStage,
      bodies,
      maneuver: heard.maneuver,
    };
    const made = flightPredictionInput(readings, baseUt, steps);
    /* The next reading of the parts brings the two Topics back to one list. */
    if (made === "part-missing") {
      key = undefined;
      return;
    }
    const others = bodies.bodies.flatMap((b) =>
      b.name ? [{ name: b.name, index: b.index }] : [],
    );
    const about = bodies.bodies.find(
      (b) => b.index === orbit.referenceBodyIndex,
    );
    const flownParts = typeof made === "string" ? [] : made.input.craft.parts;
    const dryMass = flownParts.reduce((sum, p) => sum + p.dryMass, 0);
    const mass = flownParts.reduce(
      (sum, p) =>
        sum + p.resources.reduce((m, r) => m + r.amount * r.density, 0),
      dryMass,
    );
    const wireNodes = Array.isArray(heard.maneuverWire?.nodes)
      ? (heard.maneuverWire?.nodes as unknown[])
      : [];
    const framesOf = framesOnce((run) =>
      planningFrames({
        baseUt,
        craft: {
          name: identity?.name ?? "",
          mass: value("t", mass),
          dryMass: value("t", dryMass),
          dvReady: false,
          stages: [],
        },
        parts,
        body: about?.name
          ? {
              name: about.name,
              index: about.index,
              atmosphereDepth: num(model.atmosphere?.depth) ?? 0,
            }
          : undefined,
        bodies: others,
        run,
        steps,
        flying: {
          vesselId: identity?.vesselId ?? "",
          launchUt: num(identity?.launchUt) ?? null,
          situation: identity?.situation ?? Situation.Orbiting,
          nodes: wireNodes.map((wire, i) => ({
            burn: burnId(wireNodeId(wire), i),
            wire,
          })),
          planner: heard.maneuverWire?.planner ?? null,
        },
      }),
    );
    const launchUt = num(identity?.launchUt);
    const round = newRound({
      baseUt,
      publish,
      framesOf,
      gapsOf: (prediction) => gapsFor(prediction, { actionGroups: [] }, steps),
      launchUtOf: () => launchUt,
      marksOf: (reading) => marksOf(reading, baseUt, steps),
    });
    if (typeof made === "string") {
      round.say({ status: "unsupported", why: made });
      return;
    }
    if (!client) {
      round.say({ status: "none" });
      return;
    }
    const stock = stockPowerModel(
      { parts: parts.parts },
      { parts: model.parts },
      true,
    );
    const flown = [...(stock ? [stock] : []), ...models.build()];
    endRound = round.fly({
      ...made.input,
      craft: { ...made.input.craft, name: identity?.name ?? "" },
      ...(flown.length > 0 ? { models: flown } : {}),
    });
  };

  const hear =
    <K extends keyof FlightHeard>(topic: string, field: K) =>
    (payload: unknown, validAt: number | undefined, current: boolean) => {
      if (!current) return;
      heard[field] =
        payload == null
          ? undefined
          : (wrapTopicPayload(
              topic as never,
              payload as never,
            ) as FlightHeard[K]);
      models.heard(topic, heard[field]);
      if (field === "orbit") heard.orbitAt = validAt;
      if (field === "maneuver")
        heard.maneuverWire = (payload ??
          undefined) as FlightHeard["maneuverWire"];
      look();
    };
  const releases = [
    watch("vessel.orbit", hear("vessel.orbit", "orbit")),
    watch("vessel.parts", hear("vessel.parts", "parts")),
    watch("vessel.flightModel", hear("vessel.flightModel", "model")),
    watch("vessel.maneuver", hear("vessel.maneuver", "maneuver")),
    watch("vessel.structure", hear("vessel.structure", "structure")),
    watch("vessel.identity", hear("vessel.identity", "identity")),
    watch("trackingStation.bodies", hear("trackingStation.bodies", "bodies")),
  ];
  refresh = look;

  return () => {
    stopped = true;
    models.stop();
    if (refresh === look) refresh = undefined;
    choose = undefined;
    endRound?.();
    for (const release of releases) release();
    set({
      run: { status: "none" },
      gaps: NO_GAPS,
      centre: 0,
      landing: undefined,
    });
  };
}

/** The id a manoeuvre node carries on the wire, or the empty string when it carries none. */
function wireNodeId(wire: unknown): string {
  return wire && typeof wire === "object" && "id" in wire && wire.id != null
    ? String(wire.id)
    : "";
}

/**
 * The planning mode's source: the editor's craft on the pad while the vehicle
 * editor is open, and the craft already flying in flight.
 */
function start(context: ModeSourceContext): () => void {
  let scene: "editor" | "flight" | undefined;
  let stop: (() => void) | undefined;
  const release = context.watch(
    "spaceCenter.scene",
    (payload, _validAt, current) => {
      if (!current) return;
      const named =
        payload && typeof payload === "object" && "scene" in payload
          ? payload.scene
          : undefined;
      const next =
        named === "Flight"
          ? "flight"
          : named === "Editor"
            ? "editor"
            : undefined;
      if (next === scene) return;
      scene = next;
      stop?.();
      stop = undefined;
      if (next) stop = (next === "flight" ? startFlight : startEditor)(context);
    },
  );
  return () => {
    release();
    stop?.();
  };
}

registerModeSource("planning", { start });

/** Puts planning mode back as it starts, for a test. */
export function resetPlanningRun(): void {
  client = undefined;
  warn = undefined;
  set(START);
}
