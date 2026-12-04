/**
 * The commands the wire replay server answers, as a table keyed by command id.
 * A handler takes the command's args as they arrive on the wire and returns the
 * fields of the command's result beside `success` (a flat reply for a command
 * whose reply type carries them itself, `{ payload }` for one typed as a
 * `CommandResultOf`), or throws `Refusal` for an answer with `success: false`.
 * A command with no entry is not answered, as before.
 *
 * Paths and body places come from the same stand-in the unit tests fly
 * with (`keplerSource`), so a page's prediction here runs on the numbers the
 * unit tests check. Add a command by adding a key.
 */
import { keplerSource } from "../../packages/prediction/src/testing/keplerPaths.ts";

/** Throw from a handler to answer `success: false` with a reason. */
export class Refusal extends Error {
  readonly errorCode: string;
  constructor(reason: string, errorCode = "wrongState") {
    super(reason);
    this.errorCode = errorCode;
  }
}

/** A command's args or a path state as the wire carries it, read field by field. */
// biome-ignore lint/suspicious/noExplicitAny: wire JSON, narrowed where each field is read
type Wire = Record<string, any>;
export type CommandHandler = (args: Wire) => unknown | Promise<unknown>;

const ANALYTIC = 1;
const INTEGRATED = 2;
/** `PropagationCertification.Unbounded`, the one that accepts the analytic answer. */
const UNBOUNDED = 1;
/** The height the stand-in world's ground is at: the launch site's own. */
const GROUND_HEIGHT = 76.1031;

const vec = (s: Wire) => [Number(s.x), Number(s.y), Number(s.z)] as const;
const velocity = (s: Wire) =>
  [Number(s.vx), Number(s.vy), Number(s.vz)] as const;

function stateOnWire(s: { ut: number; pos: number[]; vel: number[] }) {
  return {
    ut: s.ut,
    x: s.pos[0],
    y: s.pos[1],
    z: s.pos[2],
    vx: s.vel[0],
    vy: s.vel[1],
    vz: s.vel[2],
    orientation: null,
  };
}

export const commandHandlers: Record<string, CommandHandler> = {
  "system.trajectory.fromState": async (args) => {
    const analytic = Number(args.certification) === UNBOUNDED;
    const asks = (args.seeds as Wire[]).map((seed) => ({
      bodyIndex: seed.bodyIndex,
      mu: Number(seed.mu),
      ut: Number(seed.ut),
      toUt: Number(seed.toUt),
      pos: vec(seed),
      vel: velocity(seed),
      maxPoints: Number(seed.maxPoints) || Number(args.maxPoints) || 64,
      analytic,
      ...(seed.centreBodyIndex == null
        ? {}
        : { centreBodyIndex: seed.centreBodyIndex }),
      ...(seed.fromUt == null ? {} : { fromUt: Number(seed.fromUt) }),
      ...(seed.spacing == null ? {} : { spacing: seed.spacing }),
      ...(seed.burn?.length
        ? {
            burn: (seed.burn as Wire[]).map((w) => ({
              ut: Number(w.ut),
              force: [Number(w.forceX), Number(w.forceY), Number(w.forceZ)],
              mass: Number(w.mass),
              massFlow: Number(w.massFlow),
            })),
          }
        : {}),
    }));
    const answers = (await keplerSource.paths(asks as never)) as Wire[];
    return {
      providerId: "e2e-kepler",
      paths: answers.map((a) =>
        a.kind === "refused"
          ? {
              solved: false,
              kind: 0,
              centreBodyIndex: 0,
              states: [],
              refusal: a.refusal,
              stillWorking: Boolean(a.stillWorking),
            }
          : {
              solved: true,
              kind: a.kind === "integrated" ? INTEGRATED : ANALYTIC,
              centreBodyIndex: a.centreBodyIndex,
              states: a.states.map(stateOnWire),
              reachedUt: a.states.at(-1)?.ut ?? null,
              stillWorking: false,
            },
      ),
    };
  },

  "trackingStation.bodies.statesAt": async (args) => {
    const answer = (await keplerSource.bodies(
      {
        bodyIndex: args.bodyIndex,
        centreBodyIndex: args.centreBodyIndex,
        uts: (args.uts as unknown[]).map(Number),
        answer:
          Number(args.certification) === UNBOUNDED ? "analytic" : "certified",
      } as never,
      undefined,
    )) as Wire;
    if (answer.kind === "refused") {
      return {
        solved: false,
        states: [],
        refusal: answer.refusal,
        stillWorking: Boolean(answer.stillWorking),
      };
    }
    return {
      solved: true,
      providerId: "e2e-kepler",
      states: answer.states.map((s: Wire) => ({
        ...stateOnWire(s as never),
        orientation: s.orientation ?? null,
      })),
      stillWorking: false,
    };
  },

  "system.terrain.heights": (args) => ({
    payload: { heights: (args.points as unknown[]).map(() => GROUND_HEIGHT) },
  }),
};
