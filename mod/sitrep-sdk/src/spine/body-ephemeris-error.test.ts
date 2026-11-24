import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BodyEntry } from "../__generated__/contract";
import { standInFor } from "../testing/body-ephemeris-stand-in";
import { stockBodies } from "./__fixtures__/stock-catalogue";
import {
  type BodyEphemeris,
  createBodyEphemeris,
  EPHEMERIS_SAMPLES_PER_ORBIT,
  ephemerisGrid,
} from "./body-ephemeris";
import { elementsOf, parentOf } from "./catalogue-elements";
import {
  ANALYTIC_BODY_HORIZON,
  type CelestialBody,
  type CelestialFacts,
  deriveCelestialFacts,
} from "./celestial-facts";
import { hermiteBetween } from "./hermite";
import { solve, type Vec3Tuple } from "./kepler";

/** Instants read across one orbit, many more than the grid's own. */
const READS_PER_ORBIT = 4096;

/** The largest distance between the ephemeris's reading and the provider's own answer over one orbit, in metres. */
function largestError(body: CelestialBody, parent: CelestialBody): number {
  const elements = elementsOf(body, parent);
  if (elements === null || body.period === null) {
    throw new Error(`${body.name} has no closed orbit`);
  }
  const ephemeris = createBodyEphemeris();
  standInFor(ephemeris);
  const from = 315_000;
  let largest = 0;
  for (let i = 0; i <= READS_PER_ORBIT; i++) {
    const ut = from + (body.period * i) / READS_PER_ORBIT;
    const read = ephemeris.read(body, parent, ut);
    if (read === null) throw new Error(`${body.name} unanswered at ${ut}`);
    const exact = solve(elements, ut).position;
    const error = Math.hypot(
      read.position[0] - exact[0],
      read.position[1] - exact[1],
      read.position[2] - exact[2],
    );
    largest = Math.max(largest, error);
  }
  return largest;
}

/** `facts` with every body stated as on rails (`true`) or moving under its neighbours' pull (`false`), as the game's own stamps say once decoded. */
function withDeterminism(
  facts: CelestialFacts,
  deterministic: boolean,
): CelestialFacts {
  return {
    ...facts,
    bodies: facts.bodies.map((b) => ({ ...b, deterministic })),
  };
}

describe("the body ephemeris between the provider's answers", () => {
  const facts = withDeterminism(deriveCelestialFacts(stockBodies()), true);
  const orbiting = facts.bodies.flatMap((body) => {
    const parent = parentOf(facts, body);
    return parent === null ? [] : [{ body, parent }];
  });

  it("reads every stock body within a kilometre of the provider's own answer", () => {
    const errors = orbiting.map(({ body, parent }) => ({
      name: body.name,
      metres: largestError(body, parent),
    }));
    expect(errors.length).toBe(16);
    console.info(
      `largest error at ${EPHEMERIS_SAMPLES_PER_ORBIT} per orbit:`,
      errors
        .sort((a, b) => b.metres - a.metres)
        .map((e) => `${e.name} ${e.metres.toFixed(1)} m`)
        .join(", "),
    );
    for (const { metres } of errors) expect(metres).toBeLessThan(1_000);
  });
});

interface Capture {
  bodies: BodyEntry[];
  answers: {
    bodyIndex: number;
    centreBodyIndex: number;
    uts: number[];
    states: {
      ut: number;
      x: number;
      y: number;
      z: number;
      vx: number;
      vy: number;
      vz: number;
    }[];
  }[];
}

/** The catalogue and the Mun and Ike replies a game under an n-body provider gave a browser, from a rig capture. */
function nBodyCapture(): Capture {
  return JSON.parse(
    readFileSync(
      join(import.meta.dirname, "__fixtures__/n-body-bodies.json"),
      "utf8",
    ),
  );
}

/** The catalogue of that game with every body's horizon lifted, so a read is not cut short where the provider stopped. */
function nBodyFacts(): CelestialFacts {
  const facts = withDeterminism(
    deriveCelestialFacts(nBodyCapture().bodies),
    false,
  );
  return {
    ...facts,
    bodies: facts.bodies.map((b) => ({ ...b, horizon: ANALYTIC_BODY_HORIZON })),
  };
}

const add = (a: Vec3Tuple, b: Vec3Tuple, k: number): Vec3Tuple => [
  a[0] + k * b[0],
  a[1] + k * b[1],
  a[2] + k * b[2],
];

/**
 * Where two-body motion puts `body` relative to its parent when bodies move
 * about the centre of mass of their satellites: the body's own conic about its
 * parent, less its own satellites' share of that, plus the parent's displacement
 * from its other satellites. No third-body force is applied, so it is the
 * wobble alone.
 */
function wobbledPosition(
  facts: CelestialFacts,
  body: CelestialBody,
  parent: CelestialBody,
  ut: number,
): Vec3Tuple {
  const conic = (b: CelestialBody, about: CelestialBody) => {
    const elements = elementsOf(b, about);
    if (elements === null) throw new Error(`${b.name} has no closed orbit`);
    return solve(elements, ut).position;
  };
  let position = conic(body, parent);
  for (const other of facts.bodies) {
    const mu = other.gravParameter;
    if (mu === null) continue;
    if (other.referenceBody === body.name && body.gravParameter !== null) {
      position = add(
        position,
        conic(other, body),
        -mu / (body.gravParameter + mu),
      );
      continue;
    }
    if (
      other.index !== body.index &&
      other.referenceBody === parent.name &&
      parent.gravParameter !== null
    ) {
      position = add(
        position,
        conic(other, parent),
        mu / (parent.gravParameter + mu),
      );
    }
  }
  return position;
}

/** A source answering every demand with {@link wobbledPosition} and the velocity that position moves at. */
function installWobbleSource(
  ephemeris: BodyEphemeris,
  facts: CelestialFacts,
): void {
  const STEP = 0.5;
  ephemeris.setSource({
    answersInline: true,
    ask(demands) {
      for (const demand of demands) {
        const { body, parent, ut } = demand;
        const uts = ephemerisGrid(body, parent, ut);
        ephemeris.answer(
          demand,
          uts,
          uts.map((at) => {
            const before = wobbledPosition(facts, body, parent, at - STEP);
            const after = wobbledPosition(facts, body, parent, at + STEP);
            return {
              position: wobbledPosition(facts, body, parent, at),
              velocity: [
                (after[0] - before[0]) / (2 * STEP),
                (after[1] - before[1]) / (2 * STEP),
                (after[2] - before[2]) / (2 * STEP),
              ],
            };
          }),
        );
      }
    },
  });
}

/** The largest distance between a read and the wobbled position over `span` seconds, in metres. */
function largestWobbleError(
  facts: CelestialFacts,
  name: string,
  from: number,
  span: number,
): { metres: number; stepSeconds: number } {
  const body = facts.bodies.find((b) => b.name === name);
  const parent = body === undefined ? null : parentOf(facts, body);
  if (body === undefined || parent === null) throw new Error(`no ${name}`);
  const ephemeris = createBodyEphemeris();
  installWobbleSource(ephemeris, facts);
  const grid = ephemerisGrid(body, parent, from);
  let largest = 0;
  for (let i = 0; i <= READS_PER_ORBIT; i++) {
    const ut = from + (span * i) / READS_PER_ORBIT;
    const read = ephemeris.read(body, parent, ut);
    if (read === null) throw new Error(`${name} unanswered at ${ut}`);
    const exact = wobbledPosition(facts, body, parent, ut);
    largest = Math.max(
      largest,
      Math.hypot(
        read.position[0] - exact[0],
        read.position[1] - exact[1],
        read.position[2] - exact[2],
      ),
    );
  }
  return { metres: largest, stepSeconds: grid[1] - grid[0] };
}

describe("the body ephemeris where bodies wobble about their satellites", () => {
  const facts = nBodyFacts();
  const bodyNamed = (name: string) => {
    const body = facts.bodies.find((b) => b.name === name);
    if (body === undefined) throw new Error(`no ${name}`);
    return body;
  };
  const MUN_PERIOD = 2 * Math.PI * Math.sqrt(12_300_219.09 ** 3 / 3.5316e12);

  it("takes the shortest period of a body's system from its satellites and its parent's", () => {
    expect(bodyNamed("Kerbin").systemPeriod).toBeCloseTo(MUN_PERIOD, 0);
    expect(bodyNamed("Minmus").systemPeriod).toBeCloseTo(MUN_PERIOD, 0);
    expect(bodyNamed("Mun").systemPeriod).toBeCloseTo(MUN_PERIOD, 0);
  });

  it("reads each body closer to the wobbled position on the system's spacing than on its own orbit's", () => {
    const rows: string[] = [];
    for (const name of ["Kerbin", "Mun", "Minmus"]) {
      const onRails = withDeterminism(facts, true);
      const own = largestWobbleError(onRails, name, 1_000, 2 * MUN_PERIOD);
      const system = largestWobbleError(facts, name, 1_000, 2 * MUN_PERIOD);
      rows.push(
        `${name}: own orbit ${own.stepSeconds.toFixed(0)} s apart ${own.metres.toFixed(1)} m, system ${system.stepSeconds.toFixed(0)} s apart ${system.metres.toFixed(3)} m`,
      );
      expect(system.metres).toBeLessThanOrEqual(own.metres);
      expect(system.metres).toBeLessThan(1_000);
    }
    console.info(rows.join("\n"));
    const kerbinOwn = largestWobbleError(
      withDeterminism(facts, true),
      "Kerbin",
      1_000,
      2 * MUN_PERIOD,
    );
    expect(kerbinOwn.metres).toBeGreaterThan(1_000);
  });

  it("keeps a body on rails at its own orbit's spacing", () => {
    const stock = withDeterminism(deriveCelestialFacts(stockBodies()), true);
    const kerbin = stock.bodies.find((b) => b.name === "Kerbin");
    const parent = kerbin === undefined ? null : parentOf(stock, kerbin);
    if (kerbin === undefined || parent === null || kerbin.period === null) {
      throw new Error("no Kerbin");
    }
    expect(kerbin.deterministic).toBe(true);
    expect(kerbin.systemPeriod).toBeLessThan(kerbin.period);
    const grid = ephemerisGrid(kerbin, parent, 315_000);
    expect(grid[1] - grid[0]).toBeCloseTo(
      kerbin.period / EPHEMERIS_SAMPLES_PER_ORBIT,
      6,
    );
  });
});

describe("the provider's captured answers", () => {
  const capture = nBodyCapture();

  /** The largest distance between each answer left out and its Hermite reading from the answers `stride` apart, in metres. */
  function thinnedError(
    states: Capture["answers"][number]["states"],
    stride: number,
  ): number {
    const at = states.map((s) => ({
      ut: s.ut,
      position: [s.x, s.y, s.z] as Vec3Tuple,
      velocity: [s.vx, s.vy, s.vz] as Vec3Tuple,
    }));
    let largest = 0;
    for (let k = 0; k + stride < at.length; k += stride) {
      const mid = at[k + stride / 2];
      const read = hermiteBetween(
        at[k].ut,
        at[k],
        at[k + stride].ut,
        at[k + stride],
        mid.ut,
      ).position;
      largest = Math.max(
        largest,
        Math.hypot(
          read[0] - mid.position[0],
          read[1] - mid.position[1],
          read[2] - mid.position[2],
        ),
      );
    }
    return largest;
  }

  it("are smooth enough that doubling the spacing multiplies the reading error by the fourth power of two", () => {
    const rows: string[] = [];
    for (const { bodyIndex, states } of capture.answers) {
      const errors = [2, 4].map((stride) => thinnedError(states, stride));
      const name = capture.bodies.find((b) => b.index === bodyIndex)?.name;
      rows.push(
        `${name}: ${(states[1].ut - states[0].ut).toFixed(1)} s apart, thinned x2 ${errors[0].toFixed(3)} m, x4 ${errors[1].toFixed(3)} m`,
      );
      expect(errors[1] / errors[0]).toBeGreaterThan(12);
      expect(errors[1] / errors[0]).toBeLessThan(20);
    }
    console.info(rows.join("\n"));
  });
});
