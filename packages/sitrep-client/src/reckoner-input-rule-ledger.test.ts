import { describe, expect, it } from "vitest";
import {
  getReckonedTopics,
  getReckoner,
  getReckonerExemptions,
} from "./reckoners";

/**
 * The reviewed list of every input-rule opt-out core ships, and the reviewed
 * statement of how much of the shipped tree the rules currently constrain.
 *
 * ## Why the opt-outs need a file of their own
 *
 * The rules are a default: a model gets a reach no further than its inputs and a
 * band no wider than its inputs warrant without its author writing anything. So
 * the exceptions are the only part anyone has to read, and an exception written
 * inside a model file is read once, by the person who wrote it. Here they are a
 * list, and adding one is a diff against that list rather than a line in a
 * three-hundred-line reckoner. An Uplink's half of the same list is on its
 * generated page, under `## Models`, off the same `getReckonerExemptions`.
 *
 * ## Why the second case is here at all
 *
 * Both rules are structurally enforced and, on this tree, inert. Core's four
 * models declare `vessel.orbit`, `trackingStation.bodies` or nothing, and nobody models
 * those; every Uplink-owned model declares an unmodelled topic or no deps at
 * all. A rule with nothing to bite on reports clean forever and reads as working, which is
 * the failure the second case exists to stop: it pins the pairs where an input
 * carries a model of its own, the pairs are the only place either rule can act,
 * and the list is currently empty. The day it stops being empty someone has to
 * come back here and say which model is now constrained, which is the moment
 * worth catching.
 */

/** Every registered model's own topic paired with a dep that is itself modelled. */
function pairsTheRulesCanBiteOn(): string[] {
  const pairs: string[] = [];
  for (const { topic } of getReckonedTopics()) {
    const elected = getReckoner(topic);
    if (!elected) continue;
    for (const dep of elected.definition.deps) {
      const depTopic =
        typeof dep === "string"
          ? dep
          : "reading" in dep
            ? dep.reading
            : undefined;
      if (depTopic === undefined) continue;
      if (getReckoner(depTopic)) pairs.push(`${topic} <- ${depTopic}`);
    }
  }
  return pairs.sort();
}

describe("the input-rule ledger", () => {
  it("records every opt-out core's own models declared", () => {
    // None, and it should stay hard to change: core's vanilla models are the
    // ones every installed client runs, so an exemption here is one nobody
    // opted into. An addition needs the reason in the registration AND a line
    // here saying why the mathematics carries it.
    expect(getReckonerExemptions()).toEqual([]);
  });

  it("records which shipped models the rules actually constrain today", () => {
    /*
     * What the rule bites on, per model:
     *
     * - `vessel.orbit.truth`: bound. Position and velocity are solved from the
     *   same elements at the same instant, so it reaches exactly as far as they
     *   do and not one frame further
     * - `comms.delay`: bound. It re-measures the first hop from the craft's own
     *   orbit, so a delay quoted past the elements' reach is a light-time to
     *   somewhere nobody says the craft is
     * - `target.available`: bound. The range to a craft only known of is
     *   measured from where the active craft's own elements put it, so it
     *   reaches no further than they do
     *
     * `vessel.flight` and `vessel.orbit` read the live run and declare no
     * inputs, so nothing constrains them here: the run states its own end.
     *
     * `reckoner-input-rules.test.ts` proves the mechanism against synthetic
     * models; this says what it currently reaches in the tree.
     */
    expect(pairsTheRulesCanBiteOn()).toEqual([
      "comms.delay <- vessel.orbit",
      "target.available <- vessel.orbit",
      "vessel.orbit.truth <- vessel.orbit",
    ]);
  });
});
