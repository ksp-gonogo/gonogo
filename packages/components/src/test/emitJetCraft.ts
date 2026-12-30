import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import {
  withPlainJets,
  withRapiers,
} from "../../../core/src/planning/jetFixture";
import { padWire } from "../../../core/src/planning/padFixture";
import type { setupStreamFixture } from "./setupStreamFixture";

export type JetCraft = "rapier" | "rapier-closed" | "jet" | "rocket";

type Physics = typeof twoStage.physics;

const REFIT: Record<JetCraft, (physics: Physics) => Physics> = {
  rapier: (p) => withRapiers(p, "jet"),
  "rapier-closed": (p) => withRapiers(p, "closed"),
  jet: withPlainJets,
  rocket: (p) => p,
};

/** Streams the parts, flight model and stage of a craft on the pad, fitted with the engines `craft` names. */
export function emitJetCraft(
  fixture: ReturnType<typeof setupStreamFixture>,
  craft: JetCraft,
) {
  const { wire } = padWire({
    ...twoStage,
    physics: REFIT[craft](twoStage.physics),
  } as never);
  for (const topic of [
    "vessel.parts",
    "vessel.flightModel",
    "vessel.structure",
  ] as const)
    fixture.emit(topic, wire[topic]);
}
