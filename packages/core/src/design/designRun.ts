import type {
  ModelGap,
  PilotEvent,
  PlanStep,
  Prediction,
  PredictionClient,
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
  registerModeSource,
  type SystemBodies,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { useMemo, useSyncExternalStore } from "react";
import {
  massDisagreement,
  type NoPrediction,
  num,
  predictionInput,
} from "./editorAdapter";
import { designFrames } from "./predictedFrames";

/**
 * Where design mode's prediction stands:
 *
 * - `"none"`: there is no craft, no plan, or no flight-model figures for the craft yet
 * - `"unsupported"`: the model cannot fly this craft, and `why` says which way
 * - `"running"`: a prediction for the craft and plan as they are now is being flown
 * - `"ready"`: `prediction` is for the craft and plan as they are now. It has its main run from the start and gains its drawn runs a batch at a time, until it holds as many as its `planned`
 * - `"failed"`: the prediction stopped on an error
 */
export type DesignRun =
  | { status: "none" }
  | { status: "unsupported"; why: NoPrediction }
  | { status: "running" }
  | { status: "ready"; prediction: Prediction }
  | { status: "failed"; message: string };

const NO_GAPS: readonly ModelGap[] = [];

interface State {
  run: DesignRun;
  steps: readonly PlanStep[] | undefined;
  gaps: readonly ModelGap[];
  /** The number of the prediction's run the tiles read. */
  centre: number;
}

const START: State = {
  run: { status: "none" },
  steps: undefined,
  gaps: NO_GAPS,
  centre: 0,
};
let state: State = START;
let client: PredictionClient | undefined;
/* Counts each client given, so a prediction is flown again on a new one. */
let clientCount = 0;
let warn:
  | ((message: string, context: Record<string, unknown>) => void)
  | undefined;
const listeners = new Set<() => void>();
/* Set while the design source runs: has it look again at what it was given. */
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
const useDesignState = (): State =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );

/**
 * Gives design mode the worker its predictions run in, and somewhere to say
 * that the editor craft's parts do not add up to the game's own figures.
 * Without a worker, design mode shows the craft and predicts nothing.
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

/** Sets the Flight Plan steps design mode predicts the craft through, or `undefined` for no plan. */
export function setDesignPlan(steps: readonly PlanStep[] | undefined): void {
  if (JSON.stringify(steps) === JSON.stringify(state.steps)) return;
  set({ steps });
  refresh?.();
}

/**
 * Sets which run of the prediction the design tiles read, by the run's own
 * number: 0 is the main run, which they read until told otherwise. A drawn
 * run is flown again for its full samples first, and the tiles change over
 * when it arrives. Asking for the run they already read does nothing. A new
 * prediction starts on its main run again. Without a ready prediction this
 * does nothing.
 */
export function setDesignCentre(run: number): void {
  choose?.(run);
}

/** The number of the prediction's run the design tiles read. 0 is the main run. */
export function useDesignCentre(): number {
  return useDesignState().centre;
}

/** Where design mode's prediction stands. */
export function useDesignRun(): DesignRun {
  return useDesignState().run;
}

/** How many of the prediction's runs met each plan step the model can fly, by step id. `undefined` without a prediction. */
export function useDesignFeasibility():
  | ReadonlyMap<string, StepFeasibility>
  | undefined {
  const { run } = useDesignState();
  return useMemo(
    () =>
      run.status === "ready"
        ? new Map(run.prediction.feasibility.map((f) => [f.stepId, f]))
        : undefined,
    [run],
  );
}

/** What the prediction leaves out for this craft and plan. Empty without a prediction. */
export function useDesignGaps(): readonly ModelGap[] {
  return useDesignState().gaps;
}

/**
 * The prediction's gaps, less the action groups when the craft binds nothing
 * to any group the plan fires: a group with nothing on it changes nothing, so
 * leaving it out of the flight leaves nothing out.
 */
function gapsFor(
  prediction: Prediction,
  craft: EditorCraft,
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
  if (event.kind !== "steer") return event.text;
  const heading = /^heading\(\s*[\d.]+\s*,\s*(-?[\d.]+)\s*\)$/i.exec(
    event.text,
  );
  if (heading) return `Pitch to ${Number(heading[1])}°`;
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
    ...run.steps.flatMap((s) =>
      s.reachedAt === undefined
        ? []
        : [{ t: s.reachedAt, label: stepName.get(s.stepId) ?? s.stepId }],
    ),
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

/* The design's samples go as frames, so this stays empty, and the same array, for the host to tell that only the runs changed. */
const NO_SAMPLES: readonly never[] = [];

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

/**
 * The design mode's source: it watches the craft in the vehicle editor, its
 * parts, its flight-model figures, the launch site and the bodies, predicts
 * the craft's flight through the Flight Plan whenever the craft's revision or
 * the plan changes, and publishes the craft and its predicted flight.
 */
function start({ watch, publish }: ModeSourceContext): () => void {
  const heard: Heard = {};
  let stopped = false;
  let key: string | undefined;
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
    const next = JSON.stringify([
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
    /* The frames a run is shown from are built once, so the same run is published as the same array every time. */
    const built = new Map<PredictionRun | undefined, readonly string[]>();
    const framesOf = (run: PredictionRun | undefined) => {
      const had = built.get(run);
      if (had) return had;
      const frames = designFrames({
        baseUt,
        craft,
        parts,
        body,
        run,
        steps,
      }).frames;
      built.set(run, frames);
      return frames;
    };
    const tracks = new WeakMap<PredictionRun, ModeRun["samples"]>();
    const trackOf = (run: PredictionRun) => {
      const had = tracks.get(run);
      if (had) return had;
      const samples = run.track.map((p) => ({
        topic: "vessel.flight",
        validAt: baseUt + p.t,
        payload: {
          latitude: p.latitude,
          longitude: p.longitude,
          altitudeAsl: p.altitude,
        },
      }));
      tracks.set(run, samples);
      return samples;
    };
    const say = (run: DesignRun, reading?: PredictionRun) => {
      const prediction = run.status === "ready" ? run.prediction : undefined;
      set({
        run,
        centre: reading?.run ?? 0,
        gaps: prediction ? gapsFor(prediction, craft, steps) : NO_GAPS,
      });
      const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
      const share = prediction ? 1 / Math.max(1, prediction.planned - 1) : 1;
      const liftOff = reading?.stages[0]?.t;
      publish({
        startUt: baseUt,
        endUt: baseUt + (reading?.outcome.t ?? 0),
        samples: NO_SAMPLES,
        frames: framesOf(reading),
        ...(drawn.length > 0
          ? {
              runs: drawn.map((r) => ({
                weight: r.weight * share,
                landed: r.outcome.kind === "impact",
                samples: trackOf(r),
              })),
            }
          : {}),
        ...(reading
          ? {
              marks: marksOf(reading, baseUt, steps),
              launchUt: baseUt + (liftOff ?? 0),
            }
          : { noTimeline: "No predicted run" }),
      });
    };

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
    const input = predictionInput(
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

    say({ status: "running" });
    const flying = client;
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
    endRound = () => {
      stale = true;
      flying.cancel();
    };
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
      if (field === "craft") heard.craftAt = validAt;
      if (field === "craft" && payload == null) {
        key = undefined;
        endRound?.();
        endRound = undefined;
        choose = undefined;
        set({ run: { status: "none" }, gaps: NO_GAPS, centre: 0 });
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
    if (refresh === look) refresh = undefined;
    choose = undefined;
    endRound?.();
    for (const release of releases) release();
    set({ run: { status: "none" }, gaps: NO_GAPS, centre: 0 });
  };
}

registerModeSource("design", { start });

/** Puts design mode back as it starts, for a test. */
export function resetDesignRun(): void {
  client = undefined;
  warn = undefined;
  set(START);
}
