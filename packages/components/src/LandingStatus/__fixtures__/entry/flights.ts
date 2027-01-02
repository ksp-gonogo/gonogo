import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LIVE_RUN_FIGURES } from "@ksp-gonogo/sitrep-sdk/spine";
import type { FlownEntry } from "./entryScene";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const flight = (name: string): FlownEntry =>
  JSON.parse(readFileSync(path.join(HERE, `${name}.json`), "utf8"));

/** Seconds from the start of the skip to the start of the pass the craft lands on, and the part of the skip that is kept. */
const SECOND_PASS_AT = 1_500;
const SKIP_KEPT = 300;

/**
 * The skip with the landing of another flight of the same craft as its second
 * pass. The way between the two is not flown: the craft is taken from one to
 * the other in a straight line, well above the air.
 */
function landingLater(skip: FlownEntry, landing: FlownEntry): FlownEntry {
  const kept = skip.run.columns.t.filter((t) => t <= SKIP_KEPT).length;
  const join = <T>(a: readonly T[], b: readonly T[]): T[] => [
    ...a.slice(0, kept),
    ...b,
  ];
  /* A figure that never changes is one entry long, and is written out for each sample before it is joined. */
  const whole = <T>(column: readonly T[], of: FlownEntry): readonly T[] =>
    column.length === 1
      ? Array<T>(of.run.columns.t.length).fill(column[0])
      : column;
  const both = <T>(a: readonly T[], b: readonly T[]): T[] =>
    join(whole(a, skip), whole(b, landing));
  const a = skip.run.columns;
  const b = landing.run.columns;
  const figures: typeof a.figures = {};
  for (const name of LIVE_RUN_FIGURES) {
    const [first, second] = [a.figures?.[name], b.figures?.[name]];
    if (first && second) figures[name] = both(first, second);
  }
  const later = <T extends { ut: number }>(at: T): T => ({
    ...at,
    ut: at.ut + SECOND_PASS_AT,
  });
  const { outcome } = landing.run;
  return {
    ...skip,
    temps: Object.fromEntries(
      skip.parts.map(({ id }) => [
        id,
        join(skip.temps[id] ?? [], landing.temps[id] ?? []),
      ]),
    ),
    run: {
      ...landing.run,
      endUt: landing.run.endUt + SECOND_PASS_AT,
      columns: {
        t: join(
          a.t,
          b.t.map((t) => t + SECOND_PASS_AT),
        ),
        body: both(a.body, b.body),
        altitudeAsl: both(a.altitudeAsl, b.altitudeAsl),
        orbitalSpeed: both(a.orbitalSpeed, b.orbitalSpeed),
        sma: both(a.sma, b.sma),
        ecc: both(a.ecc, b.ecc),
        inc: both(a.inc, b.inc),
        lan: both(a.lan, b.lan),
        argPe: both(a.argPe, b.argPe),
        meanAnomalyAtEpoch: both(a.meanAnomalyAtEpoch, b.meanAnomalyAtEpoch),
        mu: both(a.mu, b.mu),
        figures,
      },
      ...(outcome ? { outcome: later(outcome) } : {}),
      events: (landing.run.events ?? []).map(later),
    },
  };
}

const kerbin = flight("kerbin");
const skip = flight("skip");

/** Every made entry, each flown whole by the app's own prediction. */
export const FLIGHTS = {
  kerbin,
  noChutes: flight("no-chutes"),
  burnsUp: flight("burns-up"),
  skip,
  skipThenLands: landingLater(skip, kerbin),
  duna: flight("duna"),
  eve: flight("eve"),
};
