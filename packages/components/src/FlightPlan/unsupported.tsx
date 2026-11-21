import {
  type NoFlightPrediction,
  type NoPrediction,
  usePlanningRun,
} from "@ksp-gonogo/core";
import { Text } from "@ksp-gonogo/ui-kit";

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
  "no-parts": "The craft has no parts",
  failed: "The prediction stopped on an error",
  "no-body": "The craft's body has no figures to fly it by",
};

/** The reason the planning prediction cannot fly the craft, or `undefined` while it can or the editor's readings still disagree about the revision. */
export function useNoPredictionReason(): Reason | undefined {
  const run = usePlanningRun();
  if (run.status === "failed") return "failed";
  if (run.status !== "unsupported" || run.why === "revisions-differ")
    return undefined;
  return run.why;
}

/**
 * The reason the planning prediction cannot fly the craft, as one line, in the
 * place the plan's figures stand. Draws nothing while the prediction can fly
 * the craft. Used by the Flight Plan section.
 */
export function UnsupportedRun() {
  const reason = useNoPredictionReason();
  if (!reason) return null;
  return (
    <Text size="sm" tone="caution" role="status">
      {UNSUPPORTED[reason]}
    </Text>
  );
}
