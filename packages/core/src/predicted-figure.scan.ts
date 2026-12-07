import {
  type Finding,
  type SourceFile,
  stripComments,
} from "./one-home-modelling.scan";

/** A built-in widget's own folder: the unit a predicted figure is held to. */
const WIDGET_DIR = /^packages\/components\/src\/([^/]+)\//;

/** A file that holds a prediction: the live run, or the Planning run that stands in for it. */
const NAMES_A_RUN =
  /\bliveRunForReading\b|\bLiveRun\b|\busePlanningRun\b|\busePlanningLanding\b/;

/** A read of what a prediction has happen: its events, or how it ends. */
const READS_EVENTS_OR_OUTCOME = /\.events\b|\.outcome\b|\busePlanningLanding\b/;

/** The predicted-event field. */
const DRAWS_FIELD = /<PredictedEvent\b/;

/**
 * A modelled mark whose kind is the literal `"modelled"`. Taken only where it
 * is not one arm of a conditional, since a mark that comes and goes with some
 * other state leaves the prediction's figure bare the rest of the time.
 */
const MODELLED_MARK = /<(?:HeldFigure|ReckoningMark)\b[^>]*\bkind="modelled"/g;

function drawsModelledMark(text: string): boolean {
  for (const m of text.matchAll(MODELLED_MARK)) {
    const before = text.slice(0, m.index).trimEnd();
    if (!/[?:]\s*\(?$/.test(before) && !/&&\s*\(?$/.test(before)) return true;
  }
  return false;
}

/**
 * Every widget folder under `packages/components/src` that reads a
 * prediction's events or outcome and draws neither the predicted-event field
 * nor an unconditional modelled mark. Keyed by the folder, so a key stays put
 * while files inside it move.
 */
export function scanPredictedFigures(files: readonly SourceFile[]): Finding[] {
  const byDir = new Map<string, { reads?: string; marked: boolean }>();
  for (const file of files) {
    const dir = WIDGET_DIR.exec(file.path)?.[1];
    if (!dir) continue;
    const text = stripComments(file.text);
    const entry = byDir.get(dir) ?? { marked: false };
    if (
      !entry.reads &&
      NAMES_A_RUN.test(text) &&
      READS_EVENTS_OR_OUTCOME.test(text)
    )
      entry.reads = file.path;
    if (
      file.path.endsWith(".tsx") &&
      (DRAWS_FIELD.test(text) || drawsModelledMark(text))
    )
      entry.marked = true;
    byDir.set(dir, entry);
  }
  return [...byDir.entries()]
    .filter(([, e]) => e.reads !== undefined && !e.marked)
    .map(([dir, e]) => ({
      key: `packages/components/src/${dir}`,
      where: e.reads ?? dir,
      detail:
        "reads a prediction's events or outcome but draws no PredictedEvent and no unconditional modelled mark",
    }));
}
