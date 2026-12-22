import {
  AERO_WORDS,
  type NoFlightPrediction,
  type NoPrediction,
  PATH_REFUSED,
  usePlanningModelGaps,
  usePlanningRefusedMainRun,
  usePlanningRun,
} from "@ksp-gonogo/core";
import { Stack, Text } from "@ksp-gonogo/ui-kit";

type Reason =
  | Exclude<NoPrediction | NoFlightPrediction, "revisions-differ">
  | "failed";

/** The state label a plan's badge shows in place of a verdict while the prediction cannot fly the craft. */
export const NO_PREDICTION = "No prediction";

/** One sentence for each reason the prediction cannot fly a craft, in the game's own nouns. */
export const UNSUPPORTED: Readonly<Record<Reason, string>> = {
  "no-take-off": "The plan does not start with a take-off from a runway",
  runway: "No runway length known for this launch site",
  "no-wheels": "The craft has no wheels for a take-off run",
  "gear-layout":
    "The wheels are not a nose wheel ahead of the centre of mass and main wheels behind it",
  "part-missing": "A part of the craft has no flight figures",
  "part-unread": "A part of the craft has no flight figures",
  "no-parts": "The craft has no parts",
  failed: "The prediction stopped on an error",
  "no-body": "The craft's body has no figures to fly it by",
  "no-thrust":
    "No part of the craft has an engine, so a Launch or Take off cannot be flown. A rotor's blades are not modelled",
  "aero-waiting": "Waiting for aero data",
  "aero-no-model": "No aero model for this craft",
};

/** True for a reason that is about the craft's aerodynamics, which the badge, the landing body and the timeline each say once and no line repeats. */
export const isAeroReason = (reason: Reason | undefined): boolean =>
  reason !== undefined && AERO_WORDS[reason] !== undefined;

/** The badge label for a plan the prediction cannot fly: the aero state when that is why, otherwise {@link NO_PREDICTION}. */
export const predictionLabel = (reason: Reason | undefined): string =>
  (reason !== undefined && AERO_WORDS[reason]) || NO_PREDICTION;

/** The reason the planning prediction cannot fly the craft, or `undefined` while it can or the editor's readings still disagree about the revision. */
export function useNoPredictionReason(): Reason | undefined {
  const run = usePlanningRun();
  if (run.status === "failed") return "failed";
  if (run.status !== "unsupported" || run.why === "revisions-differ")
    return undefined;
  return run.why;
}

/** The state label for a plan's badge while nothing stands behind a verdict: the prediction cannot fly the craft, or a propagation provider refused its main run. */
export function useNoPredictionLabel(): string | undefined {
  const reason = useNoPredictionReason();
  const refused = usePlanningRefusedMainRun() !== undefined;
  if (reason !== undefined) return predictionLabel(reason);
  return refused ? NO_PREDICTION : undefined;
}

/**
 * Why a propagation provider would not answer for the prediction's flight, in
 * the provider's own words, one line for each thing it said. Draws nothing
 * when no run was refused. Used by the Flight Plan widget.
 */
export function RefusedRun() {
  const refusals = usePlanningModelGaps().filter((gap) =>
    gap.id.startsWith(PATH_REFUSED),
  );
  if (refusals.length === 0) return null;
  return (
    <Stack gap="related-dense">
      {refusals.map((gap) => (
        <Text key={gap.id} size="sm" tone="caution">
          {gap.label}
        </Text>
      ))}
    </Stack>
  );
}

/**
 * The reason the planning prediction cannot fly the craft, as one line, in the
 * place the plan's figures stand. Draws nothing while the prediction can fly
 * the craft. Used by the Flight Plan section.
 */
export function UnsupportedRun() {
  const reason = useNoPredictionReason();
  if (!reason || isAeroReason(reason)) return null;
  return (
    <Text size="sm" tone="caution" role="status">
      {UNSUPPORTED[reason]}
    </Text>
  );
}
