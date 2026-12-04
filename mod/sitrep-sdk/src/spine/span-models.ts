import type {
  AnyReckonerDefinition,
  DepWindows,
  ReckonerDefinition,
} from "../reading";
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

/** Registers core's model of `topic` across a span between two recorded samples, and returns it. */
export function registerSpanModel<
  const Topic extends TopicId,
  Projection = TopicPayload<Topic>,
  const Deps extends readonly Dep[] = readonly Dep[],
  const Windows extends DepWindows<Deps> = Record<never, never>,
>(
  topic: Topic,
  model: ReckonerDefinition<TopicPayload<Topic>, Projection, Deps, Windows>,
): ReckonerDefinition<TopicPayload<Topic>, Projection, Deps, Windows> {
  spanModels.set(topic, model);
  return model;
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
