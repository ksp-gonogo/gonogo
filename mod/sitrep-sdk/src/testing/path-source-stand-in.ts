import { elementsFromState } from "../spine/elements-from-state";
import { type OrbitElements, solve } from "../spine/kepler";
import type {
  BodyAnswer,
  CoastAnswer,
  CoastAsk,
  PathSource,
} from "../spine/path-source";

const DEG = Math.PI / 180;

function coastAnswer(ask: CoastAsk): CoastAnswer {
  if (ask.burn !== undefined && ask.burn.length > 0) {
    return {
      kind: "refused",
      refusal: "The stand-in provider does not fly burns.",
      stillWorking: false,
    };
  }
  if (
    ask.centreBodyIndex !== undefined &&
    ask.centreBodyIndex !== ask.bodyIndex
  ) {
    return {
      kind: "refused",
      refusal: "The stand-in provider reads a path only about its own body.",
      stillWorking: false,
    };
  }
  const elements: OrbitElements = elementsFromState(
    { position: ask.pos, velocity: ask.vel },
    ask.mu,
    ask.ut,
  );
  const from = ask.fromUt ?? ask.ut;
  const count = Math.max(2, ask.maxPoints);
  const states = Array.from({ length: count }, (_, i) => {
    const ut =
      i === count - 1 ? ask.toUt : from + ((ask.toUt - from) * i) / (count - 1);
    const { position, velocity } = solve(elements, ut);
    return { ut, pos: position, vel: velocity };
  });
  return {
    kind: "analytic",
    centreBodyIndex: ask.bodyIndex,
    states: states.slice(
      ask.firstPoint ?? 0,
      ask.lastPoint === undefined ? undefined : ask.lastPoint + 1,
    ),
  };
}

/** The turn about the pole the game gives a body at `ut`, as stock's provider answers it. */
function turnedAt(
  turning: { period: number; initialRotation: number },
  ut: number,
): [number, number, number, number] {
  const turns = ut / turning.period;
  const degrees = turning.initialRotation + (turns - Math.floor(turns)) * 360;
  const half = (degrees * DEG) / 2;
  return [0, 0, Math.sin(half), Math.cos(half)];
}

/**
 * A stand-in for the stock propagation provider: each coast on the conic
 * through its state, with its points the same time apart whatever spacing is
 * asked, and each body on the orbit it is listed with, turned as the game
 * turns it when listed with its turning. A body asked about itself sits at the
 * centre. A burn, a path about another body and a body asked about another
 * without its listed orbit are refused. Useful as the path source for a widget
 * test with no game to ask; `setupStreamFixture` installs it unless told
 * otherwise.
 *
 * @category Stream fixture
 */
export const pathSourceStandIn: PathSource = {
  paths: (asks) => Promise.resolve(asks.map(coastAnswer)),
  bodies: (ask, listed): Promise<BodyAnswer> => {
    const turn = (ut: number) =>
      listed?.turning === undefined ? null : turnedAt(listed.turning, ut);
    if (ask.bodyIndex === ask.centreBodyIndex) {
      return Promise.resolve({
        kind: "states",
        states: ask.uts.map((ut) => ({
          ut,
          pos: [0, 0, 0],
          vel: [0, 0, 0],
          orientation: turn(ut),
        })),
      });
    }
    if (listed?.orbit === undefined || listed.parentMu === undefined) {
      return Promise.resolve({
        kind: "refused",
        refusal: "The stand-in provider places only a body it is given.",
      });
    }
    const { orbit, parentMu } = listed;
    const elements: OrbitElements = {
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc * DEG,
      lan: orbit.lan * DEG,
      argPe: orbit.argPe * DEG,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
      epoch: orbit.epoch,
      mu: parentMu,
    };
    return Promise.resolve({
      kind: "states",
      states: ask.uts.map((ut) => {
        const { position, velocity } = solve(elements, ut);
        return { ut, pos: position, vel: velocity, orientation: turn(ut) };
      }),
    });
  },
};
