import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { render } from "@ksp-gonogo/test-utils";
import { expect, it } from "vitest";
import { OrbitFigures } from "./OrbitFigures";

const AT = value("ut", 1_000);

/** A countdown observed at 90 s, with a model that puts it at `modelled`. */
const counting = (modelled: number): Reading<Value<"s">> => ({
  state: "observed",
  value: value("s", 90),
  atUt: AT,
  reckoning: {
    status: "available",
    atUt: AT,
    beyondReceived: true,
    modelled: value("s", modelled),
    basis: "live-run",
  },
});

const figures = (subject: string, modelled: number) => (
  <OrbitFigures
    subject={subject}
    bodyName="Kerbin"
    pill={null}
    ownFrameLabel={undefined}
    modelState={null}
    modelNote={undefined}
    noOrbit={null}
    withheld={null}
    grid={{
      tight: false,
      narrow: false,
      showInclinationRow: false,
      showApProgressRows: true,
      showEccentricityRows: false,
      apsides: "valid",
      noApsidesHere: false,
      apoapsisAltitude: 90_000,
      periapsisAltitude: 80_000,
      timeToAp: counting(modelled),
      timeToPe: counting(modelled),
      inclination: undefined,
      eccentricity: undefined,
      period: undefined,
    }}
  />
);

const marks = (container: HTMLElement) =>
  container.querySelectorAll("[data-held-mark]").length;

it("carries no mark from one craft or body to the next", () => {
  const { container, rerender } = render(figures("one/1", 95));
  expect(marks(container)).toBe(2);
  rerender(figures("one/1", 90));
  expect(marks(container)).toBe(2);
  rerender(figures("two/1", 90));
  expect(marks(container)).toBe(0);
});
