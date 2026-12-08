/**
 * The browser half of `meter-held-layout.ts`: every form a meter takes, drawn
 * from current figures or from held ones.
 *
 * `?state=held` hands each meter a held reading of the same figures the
 * current page draws, so the two pages differ in nothing but how current the
 * figures are.
 */
import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Meter, MeterStack } from "../src/Meter";
import { Unit } from "../src/Unit";

const AT = value("ut", 42_000);
const HELD = new URLSearchParams(location.search).get("state") === "held";

/** The figure as the page's state has it: bare when current, a held reading otherwise. */
function fig<U extends string>(v: Value<U>): Value<U> | Reading<Value<U>> {
  if (!HELD) return v;
  return {
    state: "held",
    value: v,
    asOfUt: AT,
    grade: "held",
    reckoning: { status: "none" },
  };
}

const lf = fig(value("units", 960));
const lfMax = fig(value("units", 1200));
const dv = fig(value("m/s", 2400));
const dvMax = fig(value("m/s", 3400));

const CASES: { id: string; width: number; body: ReactNode }[] = [
  {
    id: "stacked-fraction",
    width: 320,
    body: <Meter label="Dose" value={fig(value("ratio", 0.4))} />,
  },
  {
    id: "stacked-pair",
    width: 320,
    body: <Meter label="Liquid fuel" value={lf} capacity={lfMax} />,
  },
  {
    id: "stacked-own-words",
    width: 320,
    body: (
      <Meter label="Shield" value={fig(value("ratio", 0.4))} valueLabel="40%" />
    ),
  },
  {
    id: "row-fraction",
    width: 320,
    body: <Meter label="RCS" value={fig(value("ratio", 0.4))} layout="row" />,
  },
  {
    id: "row-pair",
    width: 320,
    body: (
      <Meter label="Liquid fuel" value={lf} capacity={lfMax} layout="row" />
    ),
  },
  {
    id: "row-stack",
    width: 420,
    body: (
      <MeterStack>
        <Meter label="Liquid fuel" value={lf} capacity={lfMax} layout="row" />
        <Meter label="Oxidizer" value={lf} capacity={lfMax} layout="row" />
        <Meter
          label="S4"
          value={dv}
          capacity={dvMax}
          layout="row"
          valueLabel="2400 metres per second"
          valueLabelNode={<Unit value={dv} decimals={0} />}
        />
      </MeterStack>
    ),
  },
  {
    id: "row-with-control",
    width: 420,
    body: (
      <MeterStack>
        <Meter
          label="Liquid fuel"
          value={lf}
          capacity={lfMax}
          layout="row"
          rowAction={
            <button type="button" aria-label="Transfer liquid fuel">
              ⇆
            </button>
          }
        />
        <Meter label="Oxidizer" value={lf} capacity={lfMax} layout="row" />
      </MeterStack>
    ),
  },
  {
    id: "row-stack-narrow",
    width: 220,
    body: (
      <MeterStack>
        <Meter label="Liquid fuel" value={lf} capacity={lfMax} layout="row" />
        <Meter label="Oxidizer" value={lf} capacity={lfMax} layout="row" />
      </MeterStack>
    ),
  },
  {
    id: "bar-with-statement",
    width: 320,
    body: (
      <Meter
        label="Liquid fuel"
        value={lf}
        capacity={lfMax}
        hideLabel
        statement
      />
    ),
  },
];

function Sheet() {
  return (
    <div
      data-sheet=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 18,
        padding: 16,
        width: 460,
        background: "var(--color-surface-app)",
        fontFamily: "var(--font-family-mono)",
      }}
    >
      {CASES.map((c) => (
        <div key={c.id} data-case={c.id} style={{ width: c.width }}>
          {c.body}
        </div>
      ))}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("no root");
createRoot(rootEl).render(<Sheet />);
// Two frames: a stack of rows settles where its figures go after its first layout.
requestAnimationFrame(() =>
  requestAnimationFrame(() => rootEl.setAttribute("data-sheet-ready", "1")),
);
