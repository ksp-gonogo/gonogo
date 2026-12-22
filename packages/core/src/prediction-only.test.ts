// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { CORE_RECKONER_OWNER } from "@ksp-gonogo/sitrep-sdk/spine";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Finding,
  FORWARD_PRIMITIVES,
} from "../../uplink-tools/src/check/rules/reckoning/detectors";
import {
  RECKONER_REGISTRY,
  type RuntimeScan,
  scanRegistries,
} from "./prediction-only.runtime";
import {
  declarationOf,
  gradeAgainstLedger,
  keyOf,
  LEDGER_KINDS,
  type Ledger,
  LOCAL_PRIMITIVES,
  REPO_ROOT,
  type RootScan,
  readLedger,
  scanPlanted,
  scanRoots,
  unresolvedImports,
  verdict,
} from "./prediction-only.scan";

/**
 * Prediction is the only source of a value carried away from its last
 * observation. Every finding of the five detectors outside the engine must be
 * in `prediction-only.ledger.json`, which only shrinks: a new finding fails,
 * and an entry whose finding is gone fails until it is deleted.
 *
 * Planted sources are assembled at runtime and held in memory, so this file
 * never holds the constructs it looks for.
 */

const LEDGER = readLedger();
const SINE = ["Math", "sin"].join(".");
const SINH = ["Math", "sinh"].join(".");
const PLANT_FILE = "packages/components/src/planted-prediction-only.ts";
const PLANT_DIR = dirname(join(REPO_ROOT, PLANT_FILE));

/** Floors set below the tree's own counts with room, so a broken root or an unresolved module cannot read as a clean tree. */
const MIN_FILES = 1800;
const MIN_RESOLVED_CALLS = 40_000;
const MIN_RECKONED_TOPICS = 7;

function specifier(module: string): string {
  const rel = relative(PLANT_DIR, join(REPO_ROOT, module));
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function bundledClientEntries(): string[] {
  return readdirSync(join(REPO_ROOT, "mod"))
    .filter((name) => /^Gonogo\w*Uplink$/.test(name))
    .map((name) => join(REPO_ROOT, "mod", name, "client", "src", "index.ts"));
}

let STATIC: RootScan[] = [];
let RUNTIME: RuntimeScan;
let FINDINGS: Finding[] = [];

beforeAll(async () => {
  STATIC = scanRoots();
  RUNTIME = await scanRegistries(async () => {
    const { installRealTestHost } = await import(
      "@ksp-gonogo/sitrep-sdk/testing"
    );
    const kit = await import("@ksp-gonogo/ui-kit");
    installRealTestHost({
      AugmentSlot: kit.AugmentSlot,
      clearAugments: kit.clearAugments,
      getAugmentsForSlot: kit.getAugmentsForSlot,
      registerAugment: kit.registerAugment,
    });
    await import("./liveRun/labModel");
    for (const entry of bundledClientEntries()) await import(entry);
  });
  FINDINGS = [...STATIC.flatMap((scan) => scan.findings), ...RUNTIME.findings];
}, 600_000);

/** The planted R1, R3, R4 and R5 constructs, one top-level function each. */
function plantedSource(): { source: string; expected: [string, string][] } {
  const imports: string[] = [];
  const body: string[] = [];
  const expected: [string, string][] = [];
  [...FORWARD_PRIMITIVES, ...LOCAL_PRIMITIVES].forEach((p, i) => {
    if (!declarationOf(p.module, p.name)?.exported) return;
    imports.push(
      `import { ${p.name} as fwd${i} } from "${specifier(p.module)}";`,
    );
    body.push(`export function primitive${i}() { return fwd${i}(); }`);
    expected.push(["R3", `primitive${i}`]);
  });
  const spine = (m: string) => specifier(`mod/sitrep-sdk/src/spine/${m}`);
  const reading = specifier("mod/sitrep-sdk/src/reading");
  const units = specifier("mod/sitrep-sdk/src/unit-system/value");
  const register = ["register", "Reckoner"].join("");
  imports.push(
    `import { ${register} as model } from "${spine("reckoners")}";`,
    `import type { UplinkClientHandle } from "${spine("uplink-clients")}";`,
    `import type { PathSource } from "${spine("path-source-state")}";`,
    `import { deriveReading } from "${reading}";`,
    `import { value, type Value } from "${units}";`,
  );
  body.push(
    `export function aliased() { (model as any)("vessel.flight", "x", {}); }`,
    `export function destructured(handle: UplinkClientHandle) { const { ${register} } = handle; (${register} as any)("vessel.flight", {}); }`,
    `export function handled(handle: UplinkClientHandle) { (handle.${register} as any)("vessel.flight", {}); }`,
    `export function asked(source: PathSource) { return source.paths([]); }`,
    `export function derived(r: any) { return deriveReading(r, (v: any) => v.x, (v: any, atUt: Value<"ut">) => v.x + v.rate * (Number(atUt) - v.ut)); }`,
    `export function laterScaled(ut: Value<"ut">, then: Value<"ut">, level: Value<"units">) {`,
    `  const dt = ut.minus(then);`,
    `  const unused = 1;`,
    `  const rate = value("units/s", 2);`,
    `  return level.plus(rate.times(dt)).plus(value("units", unused));`,
    `}`,
    `export function rawEmpty(amount: number, rate: number) { return amount / -rate; }`,
    `export function wallScaled(start: number, speed: number) { const elapsed = (Date.now() - start) / 1000; return speed * elapsed; }`,
    `export function clockScaled(clock: { utNowEstimate(): number }, period: number) { return (360 * clock.utNowEstimate()) / period; }`,
    `export function decayed(previous: number, next: number, elapsedSeconds: number, tau: number) { return previous + (next - previous) * (1 - Math.exp(-elapsedSeconds / tau)); }`,
    `export function carried(position: { x: number }, velocity: { x: number }, dt: number) { return position.x + velocity.x * dt; }`,
    `export function newton(m: number, e: number) { let x = m; for (let i = 0; i < 30; i++) x -= (x - e * ${SINE}(x) - m) / (1 - e * Math.cos(x)); return x; }`,
    `export const hyperbolic = (m: number, e: number) => { let h = m; while (Math.abs(h) > 1e-9) h -= (e * ${SINH}(h) - h - m) / (e * Math.cosh(h) - 1); return h; };`,
    `export function fixedPoint(m: number, e: number) { let x = m; for (let i = 0; i < 30; i++) x = m + e * ${SINE}(x); return x; }`,
    `export function restamped(orbit: { meanAnomalyAtEpoch: number; epoch: number }, n: number, ut: number) { return { ...orbit, epoch: ut, meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + n * (ut - orbit.epoch) }; }`,
    `export function steppedFirst(meanAnomaly: number, n: number, from: number, to: number) { const step = (to - from) * n; return (step + meanAnomaly) % 6; }`,
    `export function netTone(netRate: number) { return netRate < 0 ? "warning" : "nominal"; }`,
    `export function emptyTone(rate: Value<"units/s">) { if (rate.isNegative()) { return "caution"; } return "ok"; }`,
    `export function soonTone(timeToEmpty: number) { const tone = timeToEmpty < 600 ? "alarm" : "nominal"; return tone; }`,
  );
  expected.push(
    ["R1", "aliased"],
    ["R1", "destructured"],
    ["R1", "handled"],
    ["R3", "asked"],
    ["R4", "derived"],
    ["R4", "laterScaled"],
    ["R4", "rawEmpty"],
    ["R4", "wallScaled"],
    ["R4", "clockScaled"],
    ["R4", "decayed"],
    ["R4", "carried"],
    ["R3", "newton"],
    ["R3", "hyperbolic"],
    ["R3", "fixedPoint"],
    ["R3", "restamped"],
    ["R3", "steppedFirst"],
    ["R5", "netTone"],
    ["R5", "emptyTone"],
    ["R5", "soonTone"],
  );
  return { source: [...imports, ...body].join("\n"), expected };
}

/** Same-instant arithmetic and time arithmetic that carries nothing: none of it may be reported. */
const CONTROL = [
  `import { value, type Value } from "${specifier("mod/sitrep-sdk/src/unit-system/value")}";`,
  `const SECONDS_PER_HOUR = 3600;`,
  `export function countdown(eventUt: Value<"ut">, nowUt: Value<"ut">) { return eventUt.minus(nowUt); }`,
  `export function age(sampleUt: number) { return Date.now() - sampleUt; }`,
  `export function hours(startUt: number) { return (Date.now() - startUt) / SECONDS_PER_HOUR / 1000; }`,
  `export function toKilometres(metres: Value<"m">) { return metres.per(1000); }`,
  `export function direction(alongTrack: number, speed: number) { return alongTrack / speed; }`,
  `export function ratio(speedNow: number, groundSpeed: number) { return speedNow / groundSpeed; }`,
  `export function total(drawRate: number, otherRate: number) { return drawRate + otherRate; }`,
  `export function audio(samples: number, sampleRate: number) { return samples / sampleRate; }`,
  `export function rings(n: number, r: number) { const out = []; for (let i = 0; i < n; i++) out.push(r * ${SINE}(i) - n); return out; }`,
  `export function untilAnomaly(target: number, meanAnomaly: number, n: number) { return (target - meanAnomaly) / n; }`,
  `export function toDegrees(meanAnomaly: number, offset: number) { return offset + meanAnomaly * 57.3; }`,
  `export function once(m: number, e: number) { return m - e * ${SINE}(m); }`,
  `export function suitTone(left: number, capacity: number) { return left / capacity < 0.15 ? "warning" : "nominal"; }`,
  `export function lowFuel(fuelLeft: number) { const tone = fuelLeft < 100 ? "caution" : "ok"; return tone; }`,
  `export function perHour(rate: Value<"units/s">) { return rate.times(3600); }`,
  `import { deriveReading } from "${specifier("mod/sitrep-sdk/src/reading")}";`,
  `export function encounterIn(r: any) { return deriveReading(r, (v: any) => v.t, (v: any, atUt: Value<"ut">) => v.transitionUt.minus(atUt)); }`,
].join("\n");

describe("prediction is the only reckoning", () => {
  it("reads every package and resolves its calls", () => {
    const files = STATIC.flatMap((scan) => scan.files);
    const calls = STATIC.reduce((n, scan) => n + scan.resolvedCalls, 0);
    console.info(
      `[prediction-only] ${files.length} files, ${calls} resolved calls, ${STATIC.length} roots; ` +
        `${RUNTIME.reckonedTopics} reckoned Topics, ${RUNTIME.adapterTopics} from the adapter; ` +
        `${FINDINGS.length} findings`,
    );
    expect(files.length).toBeGreaterThan(MIN_FILES);
    expect(calls).toBeGreaterThan(MIN_RESOLVED_CALLS);
    expect(RUNTIME.reckonedTopics).toBeGreaterThanOrEqual(MIN_RECKONED_TOPICS);
    expect(RUNTIME.adapterTopics).toBeGreaterThanOrEqual(MIN_RECKONED_TOPICS);

    // A second, independent listing: every tracked widget and sdk source must be among what the scan read.
    const tracked = execFileSync(
      "git",
      ["ls-files", "packages/components/src", "mod/sitrep-sdk/src/spine"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter(
        (file) =>
          /\.tsx?$/.test(file) &&
          !/(\.test\.|\.test-d\.|\.stories\.|\/test\/|\/testing\/|__fixtures__|__generated__|\.d\.ts$)/.test(
            file,
          ),
      );
    const read = new Set(files);
    expect(tracked.filter((file) => !read.has(file))).toEqual([]);
  });

  it("finds nothing outside the ledger, and the ledger holds nothing the tree has paid", () => {
    expect(verdict(FINDINGS, LEDGER)).toBeNull();
  });

  it("names every forward-sounding export of the engine and the sdk on one of its two lists", () => {
    expect(STATIC.flatMap((scan) => scan.unlisted)).toEqual([]);
  });

  it("keeps every ledger entry to a known kind, a row and a subtask, once", () => {
    const keys = LEDGER.entries.map(keyOf);
    expect(keys.length - new Set(keys).size).toBe(0);
    for (const entry of LEDGER.entries) {
      expect(LEDGER_KINDS, keyOf(entry)).toContain(entry.kind);
      expect(entry.row, keyOf(entry)).toMatch(/^[HW]\d\d$/);
      expect(entry.subtask, keyOf(entry)).toMatch(/^(S\d+|none)$/);
      expect(entry.note.trim(), keyOf(entry)).not.toBe("");
      if (entry.subtask === "none") {
        expect(
          entry.kind !== "reckoning" || entry.pending !== undefined,
          `${keyOf(entry)} names no subtask, so it must be an allowed kind or say what it waits on`,
        ).toBe(true);
      }
      if (entry.kind === "provider" || entry.kind === "same-instant") {
        expect(
          [entry.subtask, entry.pending],
          `${keyOf(entry)} is allowed, so it waits on nothing`,
        ).toEqual(["none", undefined]);
      }
    }
  });

  it("sees every planted construct, however it is imported or bound (planted)", () => {
    const { source, expected } = plantedSource();
    const scan = scanPlanted(PLANT_FILE, source);
    const seen = new Set(scan.findings.map((f) => `${f.detector} ${f.symbol}`));
    const blind = expected.filter(([d, s]) => !seen.has(`${d} ${s}`));
    console.info(
      `[prediction-only] planted ${expected.length}, reported ${scan.findings.length}:\n${scan.findings
        .map((f) => `  ${f.detector} ${f.symbol}:${f.line} ${f.what}`)
        .join("\n")}`,
    );
    expect(blind, "BLIND: planted violations not reported").toEqual([]);
    expect(
      verdict(scan.findings, LEDGER),
      "a planted violation must fail the ledger",
    ).toMatch(/carried forward outside the prediction engine/);
  });

  it("resolves every name on the forward lists, so a rename cannot empty them (planted)", () => {
    const gone = [...FORWARD_PRIMITIVES, ...LOCAL_PRIMITIVES].filter(
      (p) => declarationOf(p.module, p.name) === undefined,
    );
    expect(
      gone,
      "names on the forward lists that their module no longer declares",
    ).toEqual([]);
    const { source } = plantedSource();
    expect(unresolvedImports(PLANT_FILE, source)).toEqual([]);
    const missing = ["predict", "Nothing", "Here"].join("");
    expect(
      unresolvedImports(
        PLANT_FILE,
        `import { ${missing} } from "${specifier("packages/prediction/src/predict")}";`,
      ),
    ).toEqual([missing]);
  });

  it("reports nothing for a countdown, an age, a unit conversion, a same-instant ratio, a threshold on an amount now or a loop of sines", () => {
    const scan = scanPlanted(PLANT_FILE, CONTROL);
    expect(scan.findings).toEqual([]);
  });

  it("sees a model registered by a factory at runtime (planted)", async () => {
    const planted = await scanRegistries(async () => {
      const spine = await import("@ksp-gonogo/sitrep-sdk/spine");
      const via = <F>(f: F) => [f][0];
      const elected = spine.getReckoner("vessel.flight");
      if (!elected)
        throw new Error("BLIND: the adapter registered no vessel.flight model");
      via(spine.registerReckoner)("vessel.flight", CORE_RECKONER_OWNER, {
        ...elected.definition,
        reckon: () => ({ declined: { reason: "planted" } }) as never,
      } as never);
    });
    const keys = planted.findings.map((f) => `${f.file} ${f.symbol}`);
    expect(keys, "BLIND: a core model that is not the adapter's").toContain(
      `${RECKONER_REGISTRY} vessel.flight by ${CORE_RECKONER_OWNER}`,
    );
  });

  it("fails as BLIND on a ledger entry nothing backs and a finding nothing lists (planted)", () => {
    const finding: Finding = {
      detector: "R4",
      file: "packages/components/src/x.ts",
      symbol: "x",
      line: 1,
      what: "planted",
    };
    const empty: Ledger = { entries: [] };
    expect(gradeAgainstLedger([finding], empty).added).toEqual([finding]);
    const stale: Ledger = {
      entries: [
        {
          ...finding,
          kind: "reckoning",
          row: "W00",
          subtask: "S0",
          note: "planted",
        },
      ],
    };
    expect(gradeAgainstLedger([], stale).gone).toHaveLength(1);
  });
});
