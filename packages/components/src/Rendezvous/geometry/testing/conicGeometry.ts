import { type SuppliedCoast, stateAtEpoch } from "@ksp-gonogo/prediction";
import { coast } from "@ksp-gonogo/prediction/testing";
import { craftGeometry, craftOrbitFigure } from "../craft";
import { type Elements, orbitalPeriod } from "../kepler";

/** The path a provider answering on the conic gives for `o`, a point every five seconds from `from` to `to`, game seconds. */
export const pathOf = (o: Elements, from = 0, to = 4_000): SuppliedCoast => {
  const seed = stateAtEpoch(o);
  const states = [];
  for (let t = from; t <= to; t += 5) {
    const s = coast(seed, o.mu, t - o.epoch);
    states.push({ t, pos: s.pos, vel: s.vel });
  }
  return { t: from, body: "Kerbin", states };
};

/** The craft circles' geometry for two craft on `chaser` and `target`, drawn from the stand-in provider's paths. */
export const conicGeometry = (
  chaser: Elements,
  target: Elements,
  ut: number,
  extra: Partial<Parameters<typeof craftGeometry>[0]> = {},
) => {
  const c = pathOf(chaser);
  const t = pathOf(target);
  const figure = craftOrbitFigure(c, t, 0, {
    chaser: orbitalPeriod(chaser),
    target: orbitalPeriod(target),
  });
  if (!figure) throw new Error("no figure");
  return craftGeometry({ chaser: c, target: t, ut, figure, ...extra });
};
