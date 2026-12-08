import type {
  AnyReckonerDefinition,
  DepWindows,
  ReckonerDefinition,
} from "../reading";
import type { TimelinePoint } from "../timeline";
import type { TopicId, TopicPayload } from "../topics";
import type { Dep } from "./processors";
import {
  CORE_RECKONER_OWNER,
  type ElectedReckoner,
  getReckoner,
} from "./reckoners";

/*
 * A span model answers one question: what a value did between two samples that
 * are both already recorded. It is asked from the sample that opens the span,
 * so it has to work from that sample and the inputs alone.
 *
 * The models registered with `registerReckoner` cannot always do that. Core's
 * read every value off the live run, which is flown forward from the latest
 * readings and has nothing to say about an earlier instant. Without a model
 * here, every span a chart asks about at warp comes back unclaimed and the
 * chart draws each sample as a separate point.
 *
 * Held apart from the reckoner registry so the live run stays the one source of
 * a value going forward. Core only: an Uplink that registers its own model for
 * a Topic answers for that Topic's spans too.
 */
const spanModels = new Map<string, AnyReckonerDefinition>();

/**
 * The seconds of game time between the instants a model that sends for its
 * answers is asked at, worked out from its Topic inputs as they stood when a
 * span opened, in the order the model declares them. `undefined` where the
 * inputs give no such spacing.
 */
export type SpanStep = (
  inputs: readonly (TimelinePoint<unknown> | undefined)[],
) => number | undefined;

/* Topics whose model sends to the propagation provider for each instant it is asked, with the spacing it is asked at. */
const sendsForAnswers = new Map<string, SpanStep>();

/**
 * Registers core's model of `topic` across a span between two recorded samples,
 * and returns it. A model that sends to the propagation provider for its
 * answers gives the spacing of the instants it is asked at in `sends`, and is
 * then asked only about a span wider than the game's own sampling.
 */
export function registerSpanModel<
  const Topic extends TopicId,
  Projection = TopicPayload<Topic>,
  const Deps extends readonly Dep[] = readonly Dep[],
  const Windows extends DepWindows<Deps> = Record<never, never>,
>(
  topic: Topic,
  model: ReckonerDefinition<TopicPayload<Topic>, Projection, Deps, Windows>,
  sends?: { readonly step: SpanStep },
): ReckonerDefinition<TopicPayload<Topic>, Projection, Deps, Windows> {
  spanModels.set(topic, model);
  if (sends) sendsForAnswers.set(topic, sends.step);
  else sendsForAnswers.delete(topic);
  return model;
}

/**
 * The spacing core's model of `topic` is asked at across a span, from its Topic
 * inputs as they stood when the span opened, or `undefined` where the model
 * does not send for its answers or the inputs give none.
 */
export function spanModelStep(
  topic: string,
  inputs: readonly (TimelinePoint<unknown> | undefined)[],
): number | undefined {
  if (!spanModelSendsForAnswers(topic)) return undefined;
  const step = sendsForAnswers.get(topic)?.(inputs);
  return step !== undefined && step > 0 && Number.isFinite(step)
    ? step
    : undefined;
}

/** Whether the model {@link getSpanModel} elects for `topic` is core's and sends to the propagation provider for its answers. */
export function spanModelSendsForAnswers(topic: string): boolean {
  const elected = getReckoner(topic);
  if (elected && elected.owner !== CORE_RECKONER_OWNER) return false;
  return sendsForAnswers.has(topic);
}

/**
 * The model that answers for a span between two recorded samples of `topic`:
 * an Uplink's own model where exactly one is registered, else core's span
 * model, else whatever {@link getReckoner} elects.
 */
export function getSpanModel(topic: string): ElectedReckoner | undefined {
  const elected = getReckoner(topic);
  if (elected && elected.owner !== CORE_RECKONER_OWNER) return elected;
  const span = spanModels.get(topic);
  return span ? { owner: CORE_RECKONER_OWNER, definition: span } : elected;
}
