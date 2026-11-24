/*
 * Flies the recorded flight's craft and script through the model and
 * prints the predicted flight beside the real one. Run from the package:
 * `pnpm exec tsx scripts/accuracy.ts [--trace]`.
 */
import { stockAero } from "../src/aero/stock";
import { simulate } from "../src/simulate";
import {
  kmBetween,
  recordedCraft,
  recordedFlight,
  twoStageCraft,
  twoStageFlight,
} from "../src/test/fixtures";
import { splashPilot } from "../src/test/splashPilot";
import { twoStagePilot } from "../src/test/twoStagePilot";
import type { PredictionInput, PredictionRun } from "../src/types";

const input: PredictionInput = { ...recordedCraft(), plan: { steps: [] } };
const flight = recordedFlight();

const km = (a: { latitude: number; longitude: number }, b: typeof a) => {
  const R = 600;
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const realApex = flight.samples.reduce((m, s) =>
  s.altitude > m.altitude ? s : m,
);

function row(label: string, run: PredictionRun) {
  const o = run.outcome;
  const miss = o.kind === "impact" ? km(o, flight.impact).toFixed(1) : "n/a";
  const range = o.kind === "impact" ? km(o, input.launch).toFixed(1) : "n/a";
  console.log(
    `${label.padEnd(44)} apex ${(run.apex.altitude / 1000).toFixed(2).padStart(6)} km  t ${o.t.toFixed(1).padStart(6)} s  range ${range.padStart(6)} km  miss ${miss.padStart(5)} km  left path ${run.departedAt?.toFixed(1) ?? "never"}  max AoA ${run.maxAngleOfAttack.toFixed(0)}°`,
  );
}

console.log(
  `${"real flight".padEnd(44)} apex ${(realApex.altitude / 1000).toFixed(2).padStart(6)} km  t ${flight.impact.t.toFixed(1).padStart(6)} s  range ${km(flight.impact, input.launch).toFixed(1).padStart(6)} km`,
);
const earlier = flight.earlier;
if (earlier) {
  console.log(
    `${"point mass, as predicted before the flight".padEnd(44)} apex  19.10 km  t ${earlier.flightTime.toFixed(1).padStart(6)} s  range ${km({ latitude: earlier.lat, longitude: earlier.lon }, input.launch).toFixed(1).padStart(6)} km  miss ${km({ latitude: earlier.lat, longitude: earlier.lon }, flight.impact).toFixed(1).padStart(5)} km`,
  );
}

const commanded = await simulate(input, {
  aero: stockAero,
  pilot: splashPilot,
  attitude: "commanded",
});
row("stock drag, craft points where asked", commanded);
const dynamic = await simulate(input, { aero: stockAero, pilot: splashPilot });
row("stock drag, craft turned by its torques", dynamic);
for (const s of [0.86, 0.93, 1.07, 1.14]) {
  row(
    `  same, aero forces x ${s}`,
    await simulate(input, {
      aero: stockAero,
      pilot: splashPilot,
      conditions: { aero: s },
    }),
  );
}

if (process.argv.includes("--trace")) {
  console.log(
    "\n    t   | alt real   model | spd real  model | vs real  model | AoA | ctrl",
  );
  for (const [i, real] of flight.samples.entries()) {
    if (i % 2 === 1) continue;
    const m = dynamic.samples.reduce((best, s) =>
      Math.abs(s.t - real.t) < Math.abs(best.t - real.t) ? s : best,
    );
    console.log(
      `${real.t.toFixed(1).padStart(7)} | ${real.altitude.toFixed(0).padStart(8)} ${m.flight.altitudeAsl.toFixed(0).padStart(7)} | ${real.surfaceSpeed.toFixed(0).padStart(7)} ${m.flight.surfaceSpeed.toFixed(0).padStart(6)} | ${real.verticalSpeed.toFixed(0).padStart(6)} ${m.flight.verticalSpeed.toFixed(0).padStart(6)} | ${(m.attitude.angleOfAttack ?? 0).toFixed(0).padStart(3)} | ${m.control.pitch.toFixed(2)} ${m.control.yaw.toFixed(2)}`,
    );
  }
}

/* The second flight, which the model was never shaped against. */
const held = { ...twoStageCraft(), plan: { steps: [] } };
const heldFlight = twoStageFlight();
const heldApex = Math.max(...heldFlight.samples.map((s) => s.altitude));
console.log(
  `\n${"held-out real flight".padEnd(44)} apex ${(heldApex / 1000).toFixed(2).padStart(6)} km  t ${heldFlight.impact.t.toFixed(1).padStart(6)} s  range ${kmBetween(heldFlight.impact, held.launch).toFixed(1).padStart(6)} km`,
);
for (const s of [1, 0.86, 0.93, 1.07, 1.14]) {
  const r = await simulate(held, {
    aero: stockAero,
    pilot: twoStagePilot,
    conditions: { aero: s },
  });
  const o = r.outcome;
  console.log(
    `${(s === 1 ? "held-out, the model unchanged" : `  same, aero forces x ${s}`).padEnd(44)} apex ${(r.apex.altitude / 1000).toFixed(2).padStart(6)} km  t ${o.t.toFixed(1).padStart(6)} s  range ${o.kind === "impact" ? kmBetween(o, held.launch).toFixed(1).padStart(6) : "   n/a"} km  miss ${o.kind === "impact" ? kmBetween(o, heldFlight.impact).toFixed(1).padStart(5) : "  n/a"} km  left path ${r.departedAt?.toFixed(1) ?? "never"}  max AoA ${r.maxAngleOfAttack.toFixed(0)}°`,
  );
}
