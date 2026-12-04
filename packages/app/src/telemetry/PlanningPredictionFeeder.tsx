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
  useCommand,
  useStream,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  orbitsBySentence,
  PropagationCertification,
  type SystemUplinkHealth,
  setOrbitsBy,
  TrajectoryKind,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useRef } from "react";
import { answeredRead, bodyStatesReply, statePathsReply } from "./answeredRead";
import { askPacer } from "./askPacer";
import { usePlanningCentreOnLandings } from "./usePlanningCentreOnLandings";

type Store = ReturnType<typeof useTelemetryStoreOptional>;

const warn = (message: string, context: Record<string, unknown>) =>
  logger.warn(message, context);

/**
 * The most asks this file sends the game in one second, of every kind
 * together. Where every body of the stock system will be is one ask for each of
 * 16 bodies, accurate and analytic, so one whole load goes at once, and the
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

/** Sends one ask to the game once the stream to it is open and the ask's turn comes, in the order asked. */
async function inTurn<Reply>(
  store: Store,
  send: () => Promise<Reply>,
): Promise<Reply> {
  await streamOpen(store);
  await gameTurn();
  return send();
}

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
    /* One request carries one certification, so the asks that accept the analytic answer travel apart from those that do not. */
    const askGroup = async (
      asks: readonly CoastAsk[],
      certification: PropagationCertification,
    ): Promise<readonly (CoastAnswer | undefined)[] | undefined> => {
      const reply = await answeredRead(
        (args) =>
          inTurn(store, () =>
            pathsNow.current.dangerouslySendWithoutInput(args),
          ),
        () => pathsNow.current,
        statePathsReply,
        {
          seeds: asks.map((ask) => ({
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
      if (!reply?.paths) return undefined;
      return reply.paths.map((path): CoastAnswer | undefined => {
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
          kind:
            path.kind === TrajectoryKind.Integrated ? "integrated" : "analytic",
          centreBodyIndex: path.centreBodyIndex,
          states: path.states.map((s) => ({
            ut: Number(s.ut),
            pos: [Number(s.x), Number(s.y), Number(s.z)],
            vel: [Number(s.vx), Number(s.vy), Number(s.vz)],
          })),
        };
      });
    };
    setPathSource({
      paths: async (asks) => {
        const analytic = asks.filter((ask) => ask.analytic);
        const accurate = asks.filter((ask) => !ask.analytic);
        const [fromAnalytic, fromAccurate] = await Promise.all([
          analytic.length > 0
            ? askGroup(analytic, PropagationCertification.Unbounded)
            : [],
          accurate.length > 0
            ? askGroup(accurate, PropagationCertification.Unspecified)
            : [],
        ]);
        if (!fromAnalytic || !fromAccurate) return undefined;
        let a = 0;
        let b = 0;
        return asks.map((ask) =>
          ask.analytic ? fromAnalytic[a++] : fromAccurate[b++],
        );
      },
      bodies: async ({ bodyIndex, centreBodyIndex, uts, answer }) => {
        const reply = await answeredRead(
          (args) =>
            inTurn(store, () =>
              bodiesNow.current.dangerouslySendWithoutInput(args),
            ),
          () => bodiesNow.current,
          bodyStatesReply,
          {
            bodyIndex,
            centreBodyIndex,
            uts: uts.map((ut) => value("ut", ut)),
            certification:
              answer === "analytic"
                ? PropagationCertification.Unbounded
                : PropagationCertification.CertifiedOnly,
          },
        );
        if (!reply)
          return {
            kind: "refused",
            refusal: "The game did not answer where the bodies are.",
            /* A lost send says nothing of the bodies, so it is worth asking again. */
            stillWorking: true,
          };
        if (!reply.solved)
          return {
            kind: "refused",
            refusal:
              reply.refusal ?? `${orbitsBySentence()} could not place a body.`,
            stillWorking: reply.stillWorking,
            ...(reply.knownFromUt == null
              ? {}
              : { knownFromUt: Number(reply.knownFromUt) }),
          };
        return {
          kind: "states",
          states: reply.states.map((s) => ({
            ut: Number(s.ut),
            pos: [Number(s.x), Number(s.y), Number(s.z)],
            vel: [Number(s.vx), Number(s.vy), Number(s.vz)],
            orientation:
              s.orientation?.length === 4
                ? ([
                    Number(s.orientation[0]),
                    Number(s.orientation[1]),
                    Number(s.orientation[2]),
                    Number(s.orientation[3]),
                  ] as const)
                : null,
          })),
        };
      },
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
