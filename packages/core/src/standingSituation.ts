import { Situation } from "@ksp-gonogo/sitrep-sdk";

const ON_THE_GROUND = new Set<number>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/**
 * The situation to judge a craft by, from its `vessel.identity`. It is the
 * game's own, except that a craft the mod says is on the ground is landed
 * whatever the game calls it: the game calls a landed craft flying in every
 * moment no part of it touches, which is several times a minute for one rolling
 * or settling in low gravity. An identity with no `onGround`, from a prediction
 * or an older recording, is read by the game's situation alone. `undefined`
 * with no identity.
 */
export function standingSituation(
  identity:
    | { situation?: Situation | null; onGround?: boolean | null }
    | null
    | undefined,
): Situation | undefined {
  const said = identity?.situation ?? undefined;
  return identity?.onGround === true && !ON_THE_GROUND.has(Number(said))
    ? Situation.Landed
    : said;
}

/** Whether a craft is at rest on the ground or afloat: landed, splashed down, or on the pad before launch, as {@link standingSituation} reads it. */
export const atRest = (
  identity: Parameters<typeof standingSituation>[0],
): boolean => ON_THE_GROUND.has(Number(standingSituation(identity)));
