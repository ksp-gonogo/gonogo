import type {
  ModelGap,
  PlanStep,
  Prediction,
  PredictionClient,
  PredictionInput,
  PredictionRun,
  StepFeasibility,
} from "@ksp-gonogo/prediction";
import {
  buildFullHistory,
  useViewClockOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type ModeTimeline,
  stillTrue,
} from "@ksp-gonogo/sitrep-sdk";
import type { TelemetryOverlay } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTelemetry } from "../hooks/useTelemetry";
import {
  massDisagreement,
  type NoPrediction,
  num,
  predictionInput,
} from "./editorAdapter";
import { DESIGN_TOPICS, designFrames } from "./predictedFrames";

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
  overlay: TelemetryOverlay | undefined;
  /** The game time the craft stands on the pad at, and the predicted flight's length in seconds. */
  baseUt: number;
  length: number;
  marks: readonly { ut: number; label: string }[];
  /** Seconds after `baseUt` every design tile shows. */
  cursor: number;
  steps: readonly PlanStep[] | undefined;
  gaps: readonly ModelGap[];
  /** The number of the prediction's run the tiles read. */
  centre: number;
}

let state: State = {
  run: { status: "none" },
  overlay: undefined,
  baseUt: 0,
  length: 0,
  marks: [],
  cursor: 0,
  steps: undefined,
  gaps: NO_GAPS,
  centre: 0,
};
let client: PredictionClient | undefined;
const listeners = new Set<() => void>();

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

/** Gives design mode the worker its predictions run in. Without one, design mode shows the craft and predicts nothing. */
export function setPredictionClient(next: PredictionClient | undefined): void {
  client = next;
}

/** Sets the Flight Plan steps design mode predicts the craft through, or `undefined` for no plan. */
export function setDesignPlan(steps: readonly PlanStep[] | undefined): void {
  if (JSON.stringify(steps) === JSON.stringify(state.steps)) return;
  set({ steps });
}

/* Set while a prediction is ready: moves the tiles onto another of its runs. */
let choose: ((run: number) => void) | undefined;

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

/** The editor's craft and its predicted flight, as the stream a design tile reads its vessel Topics from. */
export function useDesignOverlay(): TelemetryOverlay | undefined {
  return useDesignState().overlay;
}

/*
 * A design's store has no stream driving it, so nothing starts its frames:
 * each move of the cursor starts the one frame that shows it.
 */
function moveTo(overlay: Pick<TelemetryOverlay, "store">, ut: number): void {
  overlay.store.clock.scrubTo(ut);
  overlay.store.beginFrame();
}

function seek(ut: number): void {
  const cursor = Math.min(Math.max(ut - state.baseUt, 0), state.length);
  if (state.overlay) moveTo(state.overlay, state.baseUt + cursor);
  set({ cursor });
}

/** Design mode's timeline: the predicted flight from the pad to its end. `undefined` without a predicted flight. */
export function useDesignTimeline(): ModeTimeline | undefined {
  const s = useDesignState();
  return useMemo(
    () =>
      s.run.status === "ready" && s.length > 0
        ? {
            start: s.baseUt,
            end: s.baseUt + s.length,
            at: s.baseUt + s.cursor,
            seek,
            marks: s.marks,
            launchUt: s.baseUt,
          }
        : undefined,
    [s.run, s.baseUt, s.length, s.cursor, s.marks],
  );
}

/** The body the craft launches from, as the vessel Topics name one, with the pad it launches off. */
interface LaunchBody {
  name: string;
  index: number;
  atmosphereDepth: number;
  padAltitude: number;
}

function show(
  craft: EditorCraft,
  parts: EditorParts,
  body: LaunchBody | undefined,
  baseUt: number,
  run: DesignRun,
  tilesRun?: PredictionRun,
): void {
  const centre =
    run.status === "ready"
      ? (tilesRun ?? run.prediction.runs[run.prediction.centre])
      : undefined;
  const built = buildFullHistory(
    designFrames({
      baseUt,
      craft,
      parts,
      body,
      run: centre,
      steps: state.steps,
    }),
  );
  const length = centre?.outcome.t ?? 0;
  const cursor = Math.min(state.cursor, length);
  moveTo(built, baseUt + cursor);
  const stepName = new Map(
    (state.steps ?? []).map((s, i) => [s.id, `Step ${i + 1}`]),
  );
  set({
    run,
    centre: centre?.run ?? 0,
    gaps:
      run.status === "ready"
        ? gapsFor(run.prediction, craft, state.steps)
        : NO_GAPS,
    overlay: {
      mode: "design",
      topics: DESIGN_TOPICS,
      client: built.client,
      store: built.store,
      label: craft.name,
    },
    baseUt,
    length,
    cursor,
    marks: centre
      ? [
          ...centre.stages.map((m) => ({
            ut: baseUt + m.t,
            label: `Stage ${m.stage}`,
          })),
          ...centre.steps.flatMap((s) =>
            s.reachedAt === undefined
              ? []
              : [
                  {
                    ut: baseUt + s.reachedAt,
                    label: stepName.get(s.stepId) ?? s.stepId,
                  },
                ],
          ),
        ].sort((a, b) => a.ut - b.ut)
      : [],
  });
}

/** Mass or centre-of-mass disagreement with the game above which the craft's figures are reported as not adding up. */
const MASS_TOLERANCE = 0.01;
const CENTRE_TOLERANCE = 0.1;

/**
 * Keeps design mode's prediction in step with the editor: reads the craft,
 * its parts and its flight-model figures, and predicts again whenever the
 * craft's revision or the plan changes. Mount it once, inside the telemetry
 * provider. Outside the editor it holds nothing.
 */
export function useDesignPrediction(
  warn?: (message: string, context: Record<string, unknown>) => void,
): void {
  const craft = stillTrue(useTelemetry("editor.craft"), undefined) ?? undefined;
  const parts = stillTrue(useTelemetry("editor.parts"), undefined) ?? undefined;
  const physics =
    stillTrue(useTelemetry("editor.physics"), undefined) ?? undefined;
  const launch =
    stillTrue(useTelemetry("editor.launch"), undefined) ?? undefined;
  const bodies = stillTrue(useTelemetry("trackingStation.bodies"), undefined);
  const body = launchBody(launch, bodies?.bodies);
  const clock = useViewClockOptional();
  const { steps } = useDesignState();

  const revision = num(craft?.revision);
  const partsRevision = num(parts?.revision);
  const dvReady = craft?.dvReady;
  const physicsRevision = num(physics?.revision);
  const site = `${launch?.siteName}/${launch?.bodyName}/${body?.index}`;
  const plan = JSON.stringify(steps ?? null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the readings are new objects each frame, so the effect follows the revisions and the plan they carry
  useEffect(() => {
    if (!craft || !parts || revision !== partsRevision) {
      if (!craft) {
        set({
          run: { status: "none" },
          gaps: NO_GAPS,
          overlay: undefined,
          length: 0,
          marks: [],
        });
      }
      return;
    }
    const baseUt = clock?.viewUt() ?? 0;
    const planned = steps && steps.length > 0 ? steps : undefined;
    if (!physics || !launch || !planned || !client) {
      show(craft, parts, body, baseUt, { status: "none" });
      return;
    }
    const input = predictionInput(craft, parts, physics, launch, planned);
    if (typeof input === "string") {
      if (input === "revisions-differ") return;
      show(craft, parts, body, baseUt, {
        status: "unsupported",
        why: input,
      });
      return;
    }
    const off = massDisagreement(craft, input);
    if (
      off.mass > MASS_TOLERANCE ||
      off.dryMass > MASS_TOLERANCE ||
      (off.centre ?? 0) > CENTRE_TOLERANCE
    ) {
      warn?.("The editor craft's parts do not add up to the game's figures", {
        revision,
        ...off,
      });
    }
    show(craft, parts, body, baseUt, { status: "running" });
    let stale = false;
    let latest: Prediction | undefined;
    /* The tiles' stream is built from the run they read, and built again only when that run changes. A batch only adds runs. */
    let reading: PredictionRun | undefined;
    let wanted = 0;
    const take = (prediction: Prediction | undefined) => {
      if (stale || !prediction || prediction === latest) return;
      const run: DesignRun = { status: "ready", prediction };
      if (latest) set({ run, gaps: gapsFor(prediction, craft, steps) });
      else {
        reading = prediction.runs[prediction.centre];
        show(craft, parts, body, baseUt, run);
      }
      latest = prediction;
    };
    const mine = (number: number) => {
      if (stale || number === wanted) return;
      wanted = number;
      const flown =
        number === (latest?.centre ?? 0)
          ? Promise.resolve(latest?.runs[number])
          : (client?.full(number) ?? Promise.resolve(undefined));
      flown.then(
        (full) => {
          if (stale || wanted !== number || !latest) return;
          /* A run that could not be flown leaves the tiles where they are, and free to be asked again. */
          if (!full) {
            wanted = reading?.run ?? 0;
            return;
          }
          if (full === reading) return;
          reading = full;
          show(
            craft,
            parts,
            body,
            baseUt,
            { status: "ready", prediction: latest },
            full,
          );
        },
        () => {
          if (wanted === number) wanted = reading?.run ?? 0;
        },
      );
    };
    choose = mine;
    predictNow(input, take).then(take, (e: unknown) => {
      if (stale) return;
      show(craft, parts, body, baseUt, {
        status: "failed",
        message: e instanceof Error ? e.message : String(e),
      });
    });
    return () => {
      stale = true;
      if (choose === mine) choose = undefined;
      client?.cancel();
    };
  }, [revision, partsRevision, physicsRevision, dvReady, plan, site]);
}

/** The launch body by its name among the bodies the game lists, which is where its index comes from. */
function launchBody(
  launch: EditorLaunch | undefined,
  bodies:
    | ReadonlyArray<{ name?: string | null; index?: number | null }>
    | undefined,
): LaunchBody | undefined {
  const found = bodies?.find((b) => b.name === launch?.bodyName);
  if (!launch || found?.index == null) return undefined;
  return {
    name: launch.bodyName,
    index: found.index,
    atmosphereDepth: num(launch.atmosphere?.depth) ?? 0,
    padAltitude: num(launch.altitude) ?? 0,
  };
}

function predictNow(
  input: PredictionInput,
  onPartial: (prediction: Prediction) => void,
): Promise<Prediction | undefined> {
  return client
    ? client.predict({ input, onPartial })
    : Promise.resolve(undefined);
}

/** Puts design mode back as it starts, for a test. */
export function resetDesignRun(): void {
  client = undefined;
  set({
    run: { status: "none" },
    overlay: undefined,
    baseUt: 0,
    length: 0,
    marks: [],
    cursor: 0,
    steps: undefined,
    gaps: NO_GAPS,
    centre: 0,
  });
  choose = undefined;
}
