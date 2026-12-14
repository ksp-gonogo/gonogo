import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { StepStrip } from "./figures";

/** Steps end to end from the start of a 335 minute axis, `minutes` long each. */
function renderStrip(...minutes: number[]) {
  let at = 0;
  const phases = minutes.map((length, i) => {
    const from = at;
    at += length * 60;
    return {
      stepId: `s${i}`,
      kind: "reach",
      label: "Reach orbit",
      from,
      to: at,
    };
  });
  render(
    <StepStrip
      phases={phases}
      domain={[0, 335]}
      startUt={0}
      insets={{ left: 64, right: 15, width: 293 }}
    />,
  );
  return screen.getAllByRole("listitem");
}

describe("StepStrip", () => {
  it("lets a last step too short for its name print the whole name", () => {
    const [only] = renderStrip(30);
    expect(only).toHaveStyle({ overflow: "visible" });
  });

  it("keeps a name inside its own step where another follows", () => {
    const [first] = renderStrip(150, 150);
    expect(first).toHaveStyle({ overflow: "hidden" });
  });
});
