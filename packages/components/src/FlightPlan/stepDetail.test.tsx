import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import "./coreFigures";
import { StepDetail } from "./stepDetail";

const phase = {
  stepId: "s1",
  kind: "launch",
  label: "Launch",
  from: 0,
  to: 60,
};

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-life-support-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: ["launch", "transfer"],
      source: "Life support",
      label: "Oxygen left",
      value: "99%",
    },
    {
      step: "land",
      source: "Life support",
      label: "Touchdown air",
      value: "8%",
    },
    { step: "*", label: "Reserve", value: "10%" },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-scan-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: "scan",
      source: "Scanner",
      label: "Body",
      value: "",
      valueForStep: (step, stretch) =>
        `${String(step.inputs.body)} after ${stretch.to - stretch.from}`,
    },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-hinted-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: "hinted",
      label: "Time",
      value: "",
      valueForStep: () => "1d",
      hintForStep: (_step, stretch) => `${stretch.to - stretch.from} s whole`,
    },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-empty-group-meters",
  contributes: "flight-plan.step-meters",
  compute: () => [
    {
      step: "silent",
      source: "Silent mod",
      label: "Nothing",
      value: "",
      valueForStep: () => undefined,
    },
  ],
});

describe("a group with nothing to draw", () => {
  it("leaves out its heading", () => {
    render(
      <StepDetail
        kind="silent"
        step={{ id: "q", kind: "silent", inputs: {} }}
        phase={{ ...phase, kind: "silent" }}
      />,
    );
    expect(screen.queryByText("Silent mod")).toBeNull();
  });
});

describe("a reading with a hint", () => {
  it("has a screen reader read the hint after the reading, with no tab stop", () => {
    const { container } = render(
      <StepDetail
        kind="hinted"
        step={{ id: "h", kind: "hinted", inputs: {} }}
        phase={{ ...phase, kind: "hinted" }}
      />,
    );
    expect(screen.getByText("1d").getAttribute("data-tooltip")).toBe(
      "60 s whole",
    );
    expect(screen.getByText(", 60 s whole")).toBeInTheDocument();
    expect(container.querySelectorAll("span[tabindex]")).toHaveLength(0);
  });
});

describe("a reading that depends on the step it is shown on", () => {
  it("is written from the step's own inputs and its stretch of the prediction", () => {
    render(
      <StepDetail
        kind="scan"
        step={{ id: "s2", kind: "scan", inputs: { body: "Mun" } }}
        phase={{ ...phase, kind: "scan" }}
      />,
    );
    expect(screen.getByText("Mun after 60")).not.toBeNull();
  });

  it("shows nothing for a step the prediction did not reach", () => {
    render(
      <StepDetail
        kind="scan"
        step={{ id: "s2", kind: "scan", inputs: { body: "Mun" } }}
        phase={undefined}
      />,
    );
    expect(screen.queryByText(/Mun after/)).toBeNull();
  });
});

describe("a step opened to what is contributed to it", () => {
  it("shows a mod's readings under its name, for the step kinds they are addressed to", () => {
    render(<StepDetail kind="launch" phase={phase} />);
    expect(screen.getByText("Life support")).not.toBeNull();
    expect(screen.getByText("Oxygen left")).not.toBeNull();
    expect(screen.queryByText("Touchdown air")).toBeNull();
  });

  it("shows a reading addressed to every step with no heading over it", () => {
    render(<StepDetail kind="reach-orbit" phase={phase} />);
    expect(screen.getByText("Reserve")).not.toBeNull();
    expect(screen.queryByText("Life support")).toBeNull();
  });

  it("says a step the prediction did not reach was not, and still gives its readings", () => {
    render(<StepDetail kind="launch" phase={undefined} />);
    expect(screen.getByText("Not reached in the prediction")).not.toBeNull();
    expect(screen.getByText("Oxygen left")).not.toBeNull();
  });

  it("says a step the run ended in without meeting was not reached, though the run drew a stretch for it", () => {
    render(<StepDetail kind="launch" phase={{ ...phase, unmet: true }} />);
    expect(screen.getByText("Not reached in the prediction")).not.toBeNull();
  });

  it("gives a step kind with nothing of its own the readings addressed to every step", () => {
    render(<StepDetail kind="nothing.here" phase={phase} />);
    expect(screen.getByText("Reserve")).not.toBeNull();
  });

  it("draws what a step shows of its own ahead of what is contributed to it", () => {
    render(
      <StepDetail
        kind="launch"
        phase={phase}
        lead={<div data-testid="lead">Lift-off</div>}
      />,
    );
    const lead = screen.getByTestId("lead");
    const reading = screen.getByText("Oxygen left");
    expect(
      lead.compareDocumentPosition(reading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
