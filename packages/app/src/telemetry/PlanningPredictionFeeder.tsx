import {
  type CoastAnswer,
  type CoastAsk,
  createContactSweeper,
  setContactSweeper,
  setPathSource,
  setPredictionClient,
  setTerrainSource,
  type TerrainSource,
} from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import {
  createPredictionPool,
  predictionPoolSize,
} from "@ksp-gonogo/prediction";
import {
  PACKED_POINT_BYTES,
  useCommand,
  useStream,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  type BodyAsk,
  type BodyStatesRequest,
  PerfBudget,
  PropagationCertification,
  type StatePathsReply,
  type SystemUplinkHealth,
  setOrbitsBy,
  TrajectoryKind,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useRef } from "react";
import {
  answeredRead,
  bodyStatesReply,
  ReadRefused,
  statePathsReply,
} from "./answeredRead";
import { askPacer } from "./askPacer";
import { bytePacer } from "./bytePacer";
import { joinStretches, pointsAsked, type StretchedAsk } from "./joinStretches";
import { mergedAsks } from "./mergedAsks";
import { pairBodyAsks } from "./pairBodyAsks";
import { usePlanningCentreOnLandings } from "./usePlanningCentreOnLandings";

type Store = ReturnType<typeof useTelemetryStoreOptional>;

/**
 * Body asks sent to the game. One whole load of the stock system is at most three
 * for each of 16 bodies, so a count over ten seconds that is several loads is a
 * read being sent again and again.
 */
export const BODY_ASKS_BUDGET = new PerfBudget({
  name: "Planning body asks sent/10 sec",
  threshold: 200,
  windowMs: 10_000,
  unit: "asks",
});

/** Runs a read, logging the first refusal of each command and code once, and passing the refusal on. */
function logRefusalOnce<T>(
  command: string,
  logged: Set<string>,
  read: () => Promise<T>,
): Promise<T> {
  return read().catch((error: unknown) => {
    if (error instanceof ReadRefused) {
      const key = `${command}:${error.code}`;
      if (!logged.has(key)) {
        logged.add(key);
        warn("The game refused a read and it will not be asked again", {
          command,
          code: error.code,
          message: error.message,
        });
      }
    }
    throw error;
  });
}

const warn = (message: string, context: Record<string, unknown>) =>
  logger.warn(message, context);

/**
 * The most asks this file sends the game in one second, of every kind
 * together. Where every body of the stock system will be is one ask for each of
 * 16 bodies, carrying the accurate and the analytic answer, so one whole load goes at once, and the
 * command client's budget of 60 a second keeps room for everything else.
 */
export const GAME_ASKS_PER_SECOND = 32;

/* One queue for the page, because the command budget the asks count against is one for the page too. */
const gameTurn = askPacer(GAME_ASKS_PER_SECOND);

/*
 * An ask sent with no connection is refused without being sent, and a flight
 * waiting on it asks again at once, so it waits here for the connection.
 */
function streamOpen(store: Store): Promise<void> {
  if (!store || store.streamConnected()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = store.subscribeStreamConnected(() => {
      if (!store.streamConnected()) return;
      stop();
      resolve();
    });
  });
}

/** Sends one ask to the game once the stream to it is open and the ask's turn comes, in the order asked, or ahead of the asks waiting without `first`. */
async function inTurn<Reply>(
  store: Store,
  send: () => Promise<Reply>,
  first = false,
): Promise<Reply> {
  await streamOpen(store);
  await gameTurn(first);
  return send();
}

/**
 * The most path requests out to the game at once for each certification. The
 * game runs its commands one at a time, so a body ask sent behind many
 * unanswered path requests waits for all of them; holding the paths to this
 * keeps a body ask a few requests from its answer.
 */
export const PATH_REQUESTS_OUT = 2;

/**
 * The most bytes of path requests this file sends the game in one second. A
 * prediction's runs all ask at once, and the stream's budget for everything
 * the app sends is 200 kB a second, so the paths keep to four fifths of it.
 */
export const PATH_BYTES_PER_SECOND = 160_000;

/**
 * The most bytes of points this file asks the game to answer with in one
 * second. A prediction's replies are far larger than its asks, and they share
 * the connection with the telemetry. Its runs flown eight to a worker drew
 * 0.9 MB a second across a whole spread on a played game with the connection
 * holding, and this allows about twice that.
 */
export const PATH_REPLY_BYTES_PER_SECOND = 2_000_000;

/* One of each for the page, as the connection the bytes cross is. */
const pathBytesTurn = bytePacer(PATH_BYTES_PER_SECOND);
const pathReplyTurn = bytePacer(PATH_REPLY_BYTES_PER_SECOND);

/** The bytes around a path request's seeds on the wire. */
const REQUEST_ENVELOPE_BYTES = 300;

/** The bytes of points the game answers `sent` with at most. */
export const replyBytesAsked = (sent: readonly StretchedAsk[]): number =>
  sent.reduce((sum, ask) => sum + pointsAsked(ask), 0) * PACKED_POINT_BYTES;

/** The most places the game gives heights for in one call. */
const PLACES_PER_CALL = 256;

/**
 * The game's own height of the ground at a place, asked of the mod in batches,
 * for as long as the component that calls this is mounted.
 */
export function useGameTerrainSource(): TerrainSource {
  const heights = useCommand("system.terrain.heights", { rail: false });
  const send = useRef(heights.dangerouslySendWithoutInput);
  send.current = heights.dangerouslySendWithoutInput;
  // gonogo:reads none
  const store = useTelemetryStoreOptional();
  return useMemo<TerrainSource>(
    () => ({
      label: "terrain",
      heights: async (body, points) => {
        const out: number[] = [];
        for (let from = 0; from < points.length; from += PLACES_PER_CALL) {
          const batch = points.slice(from, from + PLACES_PER_CALL);
          const reply = await inTurn(store, () =>
            send.current({
              body,
              points: batch.map((p) => ({
                latitude: value("°", p.latitude),
                longitude: value("°", p.longitude),
              })),
            }),
          );
          if (!reply.success || !reply.payload) return undefined;
          out.push(...reply.payload.heights.map(Number));
        }
        return out;
      },
    }),
    [store],
  );
}

/**
 * Gives planning mode the game's own height of the ground at the places its
 * runs come down, for as long as it is mounted.
 */
function useGameTerrain(): void {
  const source = useGameTerrainSource();
  useEffect(() => {
    setTerrainSource(source);
    return () => setTerrainSource(undefined);
  }, [source]);
}

/** The answer each path of a reply to `system.trajectory.fromState` gives. */
const answersOf = (reply: StatePathsReply): (CoastAnswer | undefined)[] =>
  reply.paths.map((path) => {
    if (!path) return undefined;
    if (!path.solved)
      return {
        kind: "refused",
        refusal: path.refusal ?? "No path could be computed.",
        stillWorking: path.stillWorking,
        ...(path.knownFromUt == null
          ? {}
          : { knownFromUt: Number(path.knownFromUt) }),
      };
    return {
      kind: path.kind === TrajectoryKind.Integrated ? "integrated" : "analytic",
      centreBodyIndex: path.centreBodyIndex,
      states: path.states.map((s) => ({
        ut: Number(s.ut),
        pos: [Number(s.x), Number(s.y), Number(s.z)],
        vel: [Number(s.vx), Number(s.vy), Number(s.vz)],
      })),
    };
  });

/**
 * Gives planning mode where a craft coasts from a given state, from the
 * propagation provider the game has elected, for as long as it is mounted.
 */
function useGamePaths(): void {
  const roster = useStream<SystemUplinkHealth>("system.uplinkHealth");
  const orbitsBy =
    roster.state === "observed" || roster.state === "held"
      ? roster.value.orbitsBy
      : null;
  useEffect(() => {
    setOrbitsBy(orbitsBy ?? undefined);
    return () => setOrbitsBy(undefined);
  }, [orbitsBy]);
  const paths = useCommand("system.trajectory.fromState", { rail: false });
  const pathsNow = useRef(paths);
  pathsNow.current = paths;
  const bodies = useCommand("trackingStation.bodies.statesAt", { rail: false });
  const bodiesNow = useRef(bodies);
  bodiesNow.current = bodies;
  // gonogo:reads none
  const store = useTelemetryStoreOptional();
  useEffect(() => {
    const refusalsLogged = new Set<string>();
    let joiningRefused = false;
    const turn = async () => {
      await streamOpen(store);
      await gameTurn();
    };
    /* One request carries one certification, so the asks that accept the analytic answer travel apart from those that do not. The turn is taken by the caller, once for all the asks sent together. */
    const sendGroup = async (
      asks: readonly CoastAsk[],
      certification: PropagationCertification,
      /* Called once the client has given up on its reply, which may still come late. */
      lost: () => void,
      withdrawn: AbortSignal,
    ): Promise<readonly (CoastAnswer | undefined)[] | undefined> => {
      const read = (sent: readonly StretchedAsk[]) =>
        answeredRead(
          async (args) => {
            /* A seed on the wire is its ask's figures written out, so the asks' own length stands for the request's. */
            const wanted =
              (await pathBytesTurn(
                REQUEST_ENVELOPE_BYTES + JSON.stringify(sent).length,
                withdrawn,
              )) && (await pathReplyTurn(replyBytesAsked(sent), withdrawn));
            /* Read by `answeredRead` as a read with no answer, which it does not send again. */
            if (!wanted) throw new Error("the ask was withdrawn");
            return pathsNow.current
              .dangerouslySendWithoutInput(args)
              .catch((error: unknown) => {
                lost();
                throw error;
              });
          },
          () => pathsNow.current,
          statePathsReply,
          {
            seeds: sent.map(({ ask, stretches }) => ({
              bodyIndex: ask.bodyIndex,
              mu: value("m³/s²", ask.mu),
              ut: value("ut", ask.ut),
              toUt: value("ut", ask.toUt),
              x: value("m", ask.pos[0]),
              y: value("m", ask.pos[1]),
              z: value("m", ask.pos[2]),
              vx: value("m/s", ask.vel[0]),
              vy: value("m/s", ask.vel[1]),
              vz: value("m/s", ask.vel[2]),
              maxPoints: value("count", ask.maxPoints),
              ...(stretches
                ? { stretches: stretches.map((n) => value("count", n)) }
                : {}),
              ...(!stretches && ask.firstPoint !== undefined
                ? { firstPoint: value("count", ask.firstPoint) }
                : {}),
              ...(!stretches && ask.lastPoint !== undefined
                ? { lastPoint: value("count", ask.lastPoint) }
                : {}),
              ...(ask.centreBodyIndex !== undefined
                ? { centreBodyIndex: ask.centreBodyIndex }
                : {}),
              ...(ask.fromUt !== undefined
                ? { fromUt: value("ut", ask.fromUt) }
                : {}),
              ...(ask.spacing !== undefined ? { spacing: ask.spacing } : {}),
              ...(ask.burn
                ? {
                    burn: ask.burn.map((w) => ({
                      ut: value("ut", w.ut),
                      forceX: value("kN", w.force[0]),
                      forceY: value("kN", w.force[1]),
                      forceZ: value("kN", w.force[2]),
                      mass: value("t", w.mass),
                      massFlow: value("kg/s", w.massFlow),
                    })),
                  }
                : {}),
            })),
            maxPoints: value(
              "count",
              Math.max(...asks.map((ask) => ask.maxPoints)),
            ),
            certification,
          },
        );
      const joined = joinStretches(asks);
      if (!joiningRefused && joined.sent.length < asks.length) {
        try {
          const reply = await read(joined.sent);
          return reply?.paths && joined.answers(answersOf(reply));
        } catch (error) {
          if (!(error instanceof ReadRefused)) throw error;
          /* A game built before the argument existed refuses a call that names it, so each stretch is asked as a path of its own from then on. */
          joiningRefused = true;
          await turn();
        }
      }
      const reply = await logRefusalOnce(
        "system.trajectory.fromState",
        refusalsLogged,
        () => read(asks.map((ask) => ({ ask }))),
      ).catch((error: unknown) => {
        if (error instanceof ReadRefused) return undefined;
        throw error;
      });
      return reply?.paths && answersOf(reply);
    };
    const readBodies = (
      ask: Pick<BodyAsk, "bodyIndex" | "centreBodyIndex" | "uts">,
      certification: PropagationCertification,
      alsoAccurate: boolean,
    ) =>
      logRefusalOnce("trackingStation.bodies.statesAt", refusalsLogged, () =>
        answeredRead(
          (args) =>
            /* A body ask is a few, and what the contacts and the bodies' places wait on, so it goes ahead of the paths. */
            inTurn(
              store,
              () => {
                BODY_ASKS_BUDGET.record();
                return bodiesNow.current.dangerouslySendWithoutInput(args);
              },
              true,
            ),
          () => bodiesNow.current,
          bodyStatesReply,
          {
            bodyIndex: ask.bodyIndex,
            centreBodyIndex: ask.centreBodyIndex,
            uts: ask.uts.map((ut) => value("ut", ut)),
            certification,
            /* A game built before the argument existed refuses a call that names it, whatever its value, so the older shape leaves it out. */
            ...(alsoAccurate ? { alsoAccurate } : {}),
          } as BodyStatesRequest,
        ),
      );
    /* The runs of every worker ask together, so the asks waiting for a turn travel in one request. */
    const askAnalytic = mergedAsks(
      turn,
      (asks: readonly CoastAsk[], release, withdrawn) =>
        sendGroup(asks, PropagationCertification.Unbounded, release, withdrawn),
      PATH_REQUESTS_OUT,
    );
    const askAccurate = mergedAsks(
      turn,
      (asks: readonly CoastAsk[], release, withdrawn) =>
        sendGroup(
          asks,
          PropagationCertification.Unspecified,
          release,
          withdrawn,
        ),
      PATH_REQUESTS_OUT,
    );
    const pairedBodies = pairBodyAsks(readBodies);
    setPathSource({
      paths: async (asks: readonly CoastAsk[], withdrawn?: AbortSignal) => {
        const analytic = asks.filter((ask) => ask.analytic);
        const accurate = asks.filter((ask) => !ask.analytic);
        const [fromAnalytic, fromAccurate] = await Promise.all([
          analytic.length > 0 ? askAnalytic(analytic, withdrawn) : [],
          accurate.length > 0 ? askAccurate(accurate, withdrawn) : [],
        ]);
        if (!fromAnalytic || !fromAccurate) return undefined;
        let a = 0;
        let b = 0;
        return asks.map((ask) =>
          ask.analytic ? fromAnalytic[a++] : fromAccurate[b++],
        );
      },
      bodies: ({ bodyIndex, centreBodyIndex, uts, answer }) =>
        pairedBodies.ask({ bodyIndex, centreBodyIndex, uts }, answer),
    });
    return () => setPathSource(undefined);
  }, [store]);
}

/**
 * Gives planning mode the workers its predictions fly in, the game's ground
 * heights, and the move to a landing a drawn run comes down at, for as long
 * as it is mounted. Renders nothing. Mounted by the screen that flies the
 * prediction for every screen, inside the telemetry provider.
 */
export function PlanningPredicting() {
  usePlanningCentreOnLandings();
  useGameTerrain();
  useEffect(() => {
    // A browser without workers still shows the craft; it predicts nothing.
    if (typeof Worker === "undefined") return;
    /* The drawn runs are shared among the workers, each of which loads its providers once and keeps them from one prediction to the next. */
    const client = createPredictionPool(
      Array.from(
        { length: predictionPoolSize(navigator.hardwareConcurrency) },
        () =>
          new Worker(new URL("./predictionWorker.ts", import.meta.url), {
            type: "module",
          }),
      ),
    );
    const sweeper = createContactSweeper(
      new Worker(new URL("./contactWorker.ts", import.meta.url), {
        type: "module",
      }),
      (message) => warn("A contact sweep could not be made", { message }),
    );
    setContactSweeper(sweeper);
    setPredictionClient(client, warn);
    return () => {
      setPredictionClient(undefined);
      setContactSweeper(undefined);
      client.dispose();
      sweeper.dispose();
    };
  }, []);
  return null;
}

/**
 * Gives core the elected propagation provider's paths and body places for as
 * long as it is mounted. They serve the flight widgets as well as planning,
 * so every screen has them. Renders nothing. Mount it inside the telemetry
 * provider.
 */
export function PlanningPredictionFeeder() {
  useGamePaths();
  return null;
}
