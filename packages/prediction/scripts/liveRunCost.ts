/*
 * Times `simulate()` from a flying start with no plan steps, for a craft
 * coasting in orbit, descending in air and under thrust, over several spans.
 * Each case and span runs in its own process so peak memory is its own. Run
 * from the package: `pnpm exec tsx scripts/liveRunCost.ts`, or with
 * `<case> <span> [full|track]` for one run, which prints a line of JSON.
 */
import { spawnSync } from "node:child_process";
import os from "node:os";
import { stockAero } from "../src/aero/stock";
import { planPilot } from "../src/pilot/planPilot";
import type { Pilot, PilotState } from "../src/providers";
import { simulate } from "../src/simulate";
import { twoStageCraft } from "../src/test/fixtures";
import { stockSystem } from "../src/test/system";
import { keplerPaths } from "../src/testing/keplerPaths";
import type { FlightStart, PredictionInput } from "../src/types";

const KERBIN_RADIUS = 600_000;
const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
/** The decoupler between the two stages of the fixture craft. */
const DECOUPLER = "3575096243";

const CASES = ["coast", "descent", "descent-high", "thrust"] as const;
type Case = (typeof CASES)[number];
const SPANS = [10, 60, 600, 3600];

/** The fixture craft with the lower stage taken off, as flown from orbit. */
function upperStage(base: Omit<PredictionInput, "plan">) {
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  return base.craft.parts.filter((p) => !below.has(p.id));
}

function inputFor(which: Case): PredictionInput {
  const base = twoStageCraft();
  const system = stockSystem(UT);
  if (which === "descent" || which === "descent-high") {
    /* Over the equator, falling and moving along the ground, the whole craft still stacked. */
    const high = which === "descent-high";
    const r = KERBIN_RADIUS + (high ? 69_000 : 40_000);
    const spinSpeed = (2 * Math.PI * r) / 21_549.425;
    const start: FlightStart = {
      position: [r, 0, 0],
      velocity: high ? [-20, spinSpeed + 30, 0] : [-250, spinSpeed + 400, 0],
      stage: 2,
      throttle: 0,
    };
    return { ...base, system, start, plan: { steps: [] } };
  }
  const r = KERBIN_RADIUS + 100_000;
  const speed = Math.sqrt(KERBIN_MU / r);
  const start: FlightStart = {
    position: [r, 0, 0],
    velocity: [0, speed, 0],
    stage: 1,
    ...(which === "thrust" ? { throttle: 1 } : {}),
  };
  return {
    ...base,
    craft: { ...base.craft, parts: upperStage(base) },
    system,
    start,
    plan: { steps: [] },
  };
}

async function one(which: Case, span: number, record: "full" | "track") {
  const input = inputFor(which);
  const planned = planPilot(input.body, input.system);
  /* What the stock pilot lacks with no steps: it keeps the throttle and points along the path. */
  const held = input.start?.throttle ?? 0;
  const inner: Pilot =
    which === "thrust"
      ? {
          ...planned,
          begin: (...args) => {
            const run = planned.begin(...args);
            return {
              ...run,
              step: () => ({
                throttle: held,
                attitude: { kind: "prograde", frame: "orbit" },
              }),
            };
          },
        }
      : planned;
  let steps = 0;
  let peak = 0;
  const pilot: Pilot = {
    ...inner,
    begin: (...args) => {
      const run = inner.begin(...args);
      return {
        ...run,
        step: (s: PilotState) => {
          if (++steps % 250 === 0)
            peak = Math.max(peak, process.memoryUsage().heapUsed);
          return run.step(s);
        },
      };
    },
  };
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  peak = heap0;
  const started = performance.now();
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot,
    maxTime: span,
    record,
  });
  const ms = performance.now() - started;
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  const flown = run.outcome.t;
  return {
    case: which,
    span,
    record,
    parts: input.craft.parts.length,
    outcome: run.outcome.kind,
    flownSeconds: Math.round(flown * 100) / 100,
    ms: Math.round(ms * 10) / 10,
    msPerSimSecond: flown > 0 ? Math.round((ms / flown) * 1000) / 1000 : null,
    pilotSteps: steps,
    peakHeapMB: Math.round((peak - heap0) / 1e4) / 100,
    maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    samples: run.samples?.length ?? 0,
    events: run.events.map((e) => e.text).slice(0, 4),
    load1: os.loadavg()[0],
    error: run.error,
  };
}

const [, , caseArg, spanArg, recordArg] = process.argv;
if (caseArg) {
  console.log(
    JSON.stringify(
      await one(
        caseArg as Case,
        Number(spanArg),
        (recordArg as "full" | "track" | undefined) ?? "full",
      ),
    ),
  );
} else {
  for (const record of ["full", "track"] as const)
    for (const which of CASES)
      for (const span of SPANS) {
        const out = spawnSync(
          "pnpm",
          [
            "exec",
            "tsx",
            "--expose-gc",
            import.meta.filename,
            which,
            String(span),
            record,
          ],
          { encoding: "utf8" },
        );
        console.log(
          out.stdout.trim() ||
            `FAILED ${which} ${span}: ${out.stderr.slice(0, 400)}`,
        );
      }
}
