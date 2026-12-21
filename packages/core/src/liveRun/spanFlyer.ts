import { type PathSource, predict } from "@ksp-gonogo/prediction";
import {
  type PendingEntry,
  type TopicId,
  type TopicPayload,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type SpanAsk,
  type SpanFlyer,
  setSpanFlyer,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { type TerrainSource, watchModels } from "../planning/planningRun";
import { heldBodyPlaces, SPAN_PLACES_AT_LEAST } from "./bodyPlaces";
import { ResidualEnvelope } from "./envelope";
import { type FlyWith, flyFrom, type HeardState } from "./flyFrom";
import { groundAlong, heldGround } from "./ground";
import { liveRunOf } from "./runOf";

/**
 * Radians of true anomaly between two samples of a span's coast on its conic.
 * A span is read between its samples on the cubic through their places and
 * velocities, which stays well inside a pixel of the conic at this spacing.
 */
export const SPAN_COAST_TURN = 0.1;

/** What a span is flown with, each read when the span is flown. */
export interface SpanFlyWith {
  client: FlyWith["client"];
  paths: () => FlyWith["paths"];
  terrain?: () => FlyWith["terrain"];
  /** The models a span of the craft with `parts` is flown with. */
  models: (parts: HeardState["parts"]) => FlyWith["models"];
  aeroOf: FlyWith["aeroOf"];
  bodyPlaces: FlyWith["bodyPlaces"];
  /** True once spans are no longer wanted. */
  stopped: () => boolean;
}

/** The craft as the readings of a span ask state it, or `undefined` where one the run needs is missing. */
export function heardOf(ask: SpanAsk): HeardState | undefined {
  const read = <Topic extends keyof SpanAsk["readings"] & TopicId>(
    topic: Topic,
  ) => {
    const payload = ask.readings[topic]?.payload;
    return payload == null
      ? undefined
      : (wrapTopicPayload(
          topic as never,
          payload as never,
        ) as TopicPayload<Topic>);
  };
  const orbit = read("vessel.orbit");
  const orbitAt = ask.readings["vessel.orbit"]?.validAt;
  const parts = read("vessel.parts");
  const model = read("vessel.flightModel");
  const structure = read("vessel.structure");
  const identity = read("vessel.identity");
  const bodies = read("trackingStation.bodies");
  if (
    !orbit ||
    orbitAt === undefined ||
    !parts ||
    !model ||
    !structure ||
    !identity ||
    !bodies
  )
    return undefined;
  const flight = read("vessel.flight");
  const control = read("vessel.control");
  const attitude = read("vessel.attitude");
  const stages = read("dv.stages");
  const target = read("vessel.target");
  /* The queue is read as the live run reads it, by the fields a command in flight carries. */
  const pending = read("system.uplink.pending") as
    | { pending?: readonly PendingEntry[] }
    | undefined;
  const targetAt = ask.readings["vessel.target"]?.validAt;
  return {
    orbit,
    orbitAt,
    parts,
    model,
    structure,
    identity,
    bodies,
    pending: pending?.pending ?? [],
    ...(flight ? { flight } : {}),
    ...(control ? { control } : {}),
    ...(attitude ? { attitude } : {}),
    ...(stages ? { stages } : {}),
    ...(target
      ? { target, ...(targetAt === undefined ? {} : { targetAt }) }
      : {}),
  };
}

/**
 * Flies the span between two recorded samples from the readings that stood
 * when it opened, to the sample that closes it. A pilot input that is not
 * known then is taken as released, so the craft coasts on its velocity.
 */
export function spanFlyerOf(using: SpanFlyWith): SpanFlyer {
  const ground = heldGround();
  return async (ask) => {
    const state = heardOf(ask);
    if (!state) return undefined;
    const answer = await flyFrom(
      state,
      {
        until: ask.toUt,
        unknownControls: "released",
        coastTurn: SPAN_COAST_TURN,
      },
      {
        client: using.client,
        paths: using.paths(),
        terrain: using.terrain?.(),
        models: using.models(state.parts),
        aeroOf: using.aeroOf,
        bodyPlaces: using.bodyPlaces,
        stale: using.stopped,
      },
    );
    if (!answer || "notKnown" in answer) return undefined;
    /* A chart at warp draws height above the ground between two samples off a span's run, so a span's run holds the ground under it. */
    const source = using.terrain?.();
    const under = source
      ? await groundAlong(answer.made.run.samples, source, ground)
      : undefined;
    if (using.stopped()) return undefined;
    return liveRunOf({
      ...answer.made,
      ...(under ? { ground: under } : {}),
      envelope: new ResidualEnvelope(),
      generation: 0,
    });
  };
}

/**
 * Sets a span flyer that flies each span in this thread on `paths`, with the
 * prediction models registered now and the aero models they name. Useful where
 * spans are drawn with no live run flying beside them, such as a rendered
 * fixture scene. `through` stands in front of the flyer, so a caller can see
 * each span go out and come back. With `terrain`, each span's run holds the
 * craft's height above the ground. Returns a function that takes the flyer
 * away again.
 */
export function flySpansOn(
  paths: PathSource,
  through: (flyer: SpanFlyer) => SpanFlyer = (flyer) => flyer,
  terrain?: TerrainSource,
): () => void {
  const models = watchModels(
    () => () => {},
    [],
    () => {},
  );
  models.start();
  let stopped = false;
  const unset = setSpanFlyer(
    through(
      spanFlyerOf({
        client: {
          predict: async (request) =>
            predict(request.input, {
              paths: request.paths,
              batches: request.batches,
              maxTime: request.maxTime,
              coastTurn: request.coastTurn,
            }),
        },
        paths: () => paths,
        ...(terrain ? { terrain: () => terrain } : {}),
        models: () => models.build(),
        aeroOf: (aerodynamics) => models.aero(aerodynamics, undefined),
        bodyPlaces: heldBodyPlaces(SPAN_PLACES_AT_LEAST),
        stopped: () => stopped,
      }),
    ),
  );
  return () => {
    stopped = true;
    unset();
    models.stop();
  };
}
