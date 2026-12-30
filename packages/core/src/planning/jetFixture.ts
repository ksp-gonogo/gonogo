const flat = (value: number) => [
  { time: 0, value, inTangent: 0, outTangent: 0 },
];

/** `rocket`, an engine as `vessel.flightModel` sends one, made into a jet: it burns intake air with its fuel. */
const jetFrom = (rocket: object) => ({
  ...rocket,
  maxThrust: 105,
  ispCurve: flat(3200),
  propellants: [
    { name: "IntakeAir", ratio: 6 },
    { name: "LiquidFuel", ratio: 1 },
  ],
});

/** As much of a flight model, decoded or as it is sent, as a change of engines reads. */
interface Fitted {
  parts: readonly { engines: readonly object[] }[];
}

/** `model` with each engine part's engines and modes replaced by what `engines` and `engineModes` answer. */
const refit = <M extends Fitted>(
  model: M,
  engines: (rocket: object) => object[],
  engineModes?: object,
): M => ({
  ...model,
  parts: model.parts.map((p) =>
    p.engines.length > 0
      ? { ...p, engines: engines(p.engines[0]), engineModes }
      : p,
  ),
});

/** `model` with each engine a `RAPIER`, breathing air (`"jet"`) or in closed cycle, changing mode by itself unless `switchesItself` is false. */
export function withRapiers<M extends Fitted>(
  model: M,
  mode: "jet" | "closed",
  switchesItself = true,
): M {
  const selected = mode === "jet" ? 0 : 1;
  return refit(model, (rocket) => [jetFrom(rocket), rocket], {
    selected,
    other: 1 - selected,
    switchesItself,
  });
}

/** `model` with each engine a jet with no other mode. */
export const withPlainJets = <M extends Fitted>(model: M): M =>
  refit(model, (rocket) => [jetFrom(rocket)]);
