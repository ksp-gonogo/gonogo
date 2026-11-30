import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";

describe("the paths the game is asked for", () => {
  it("says an unanswered ask for the bodies is worth asking again", async () => {
    const transport = new StubTransport();
    transport.setCommandHandler(() => {
      throw new Error("the link dropped");
    });
    const client = new TelemetryClient(transport);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );

    const answer = await act(async () =>
      getPathSource()?.bodies({
        bodyIndex: 2,
        centreBodyIndex: 1,
        uts: [0],
        answer: "analytic",
      }),
    );

    expect(answer).toMatchObject({ kind: "refused", stillWorking: true });
  });
});
