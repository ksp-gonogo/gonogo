import { setPathSource } from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { Button } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { PlanResult } from "./planning";
import { useNodeCommands } from "./useNodeCommands";
import { usePlan } from "./usePlan";
import type { PlannerInputs } from "./usePlannerInputs";
import { usePlannerTelemetry } from "./usePlannerTelemetry";

/** The craft's present, and the light time a command crosses to reach it. */
const UT_NOW = 1_000_000;
const OWLT = 240;

function burnIn(seconds: number): PlannerInputs {
  return {
    preset: "custom-ut",
    prograde: 10,
    normal: 0,
    radial: 0,
    burnInSeconds: seconds,
    utMode: "relative",
    burnAtUT: 0,
    targetInclination: 0,
    targetAltitudeKm: 100,
    standoffMeters: 500,
    captureAltitudeKm: null,
    captureCircularise: true,
    transferBody: "",
  };
}

/** The planner's own hooks with the Add control they feed, whose latest values the test reads from `out`. */
function Harness({
  inputs,
  out,
}: {
  inputs: PlannerInputs;
  out: { current: { plan: PlanResult | null; commands: Commands } | null };
}) {
  const telemetry = usePlannerTelemetry();
  const { plan } = usePlan(inputs, telemetry);
  const commands = useNodeCommands([], plan, telemetry.burnContext);
  out.current = { plan, commands };
  return commands.commitCommand === null ? null : (
    <Button command={commands.commitCommand}>Add node</Button>
  );
}

type Commands = ReturnType<typeof useNodeCommands>;

function pressAdd() {
  fireEvent.click(screen.getByRole("button", { name: /Add node/ }));
}

function mountPlanner(inputs: PlannerInputs) {
  const fixture = setupStreamFixture({
    delaySeconds: OWLT,
    suspendFrames: true,
  });
  const out: Parameters<typeof Harness>[0]["out"] = { current: null };
  const view = render(
    <fixture.Provider>
      <Harness inputs={inputs} out={out} />
    </fixture.Provider>,
  );
  const result = {
    get current() {
      return out.current as NonNullable<typeof out.current>;
    },
  };
  const meta = { validAt: UT_NOW - OWLT, deliveredAt: UT_NOW };
  act(() => {
    fixture.emit(
      "trackingStation.bodies",
      { bodies: [{ index: 1, name: "Kerbin", radius: 600_000 }] },
      meta,
    );
    fixture.emit("comms.delay", { source: 1, oneWaySeconds: OWLT }, meta);
    fixture.emit("system.uplink.delays", {
      activeVessel: ["vessel.maneuver.add", "vessel.maneuver.update"],
      elsewhere: [],
    });
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: UT_NOW - OWLT,
        mu: 3.5316e12,
        horizon: ANALYTIC_UNBOUNDED_HORIZON,
      },
      meta,
    );
    fixture.emitFrame();
  });
  return { fixture, ...view, result };
}

function addedNodes(fixture: ReturnType<typeof mountPlanner>["fixture"]) {
  return fixture.transport.sentCommands.filter(
    (sent) => sent.command === "vessel.maneuver.add",
  );
}

beforeEach(() => {
  setPathSource(keplerSource);
  setLiveRun(
    orbitLiveRun({
      referenceBodyIndex: 1,
      sma: 700_000,
      ecc: 0.01,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: UT_NOW - OWLT,
      mu: 3.5316e12,
    }),
  );
});
afterEach(() => {
  setPathSource(undefined);
  setLiveRun(undefined);
});

describe("sending a maneuver plan under signal delay", () => {
  it("states the one-way light time the node crosses", async () => {
    const { result } = mountPlanner(burnIn(1_000));
    await waitFor(() =>
      expect(result.current.commands.sendDelay.oneWaySeconds).toBe(OWLT),
    );
    expect(result.current.commands.sendDelay.reading?.state).toBe("observed");
  });

  it("advises on a node that would reach the craft after its own time, and still sends it", async () => {
    const { fixture, result } = mountPlanner(burnIn(60));
    await waitFor(() => expect(result.current.plan).not.toBeNull());

    const add = screen.getByRole("button", { name: /Add node/ });
    await waitFor(() =>
      expect(add).toHaveAttribute("data-predicted", "at-risk"),
    );
    expect(add).toHaveAccessibleDescription(
      /likely to be refused: .*would reach the craft at or after the time it acts at/,
    );

    await act(async () => {
      pressAdd();
    });

    await waitFor(() => expect(addedNodes(fixture)).toHaveLength(1));
  });

  it("sends a node that lands before its own time, with no margin asked beyond that", async () => {
    const { fixture, result } = mountPlanner(burnIn(1_000));
    await waitFor(() => expect(result.current.plan).not.toBeNull());

    await act(async () => {
      pressAdd();
    });

    await waitFor(() => expect(addedNodes(fixture)).toHaveLength(1));
  });

  it("keeps Add busy in a widget mounted after the press, while the node is still on its way", async () => {
    const { fixture, result } = mountPlanner(burnIn(1_000));
    await waitFor(() => expect(result.current.plan).not.toBeNull());
    // The reply is a delay away, so the press is still unanswered when the second widget mounts.
    fixture.transport.holdCommands();
    await act(async () => {
      pressAdd();
    });
    await waitFor(() => expect(addedNodes(fixture)).toHaveLength(1));
    const [sent] = addedNodes(fixture);
    act(() => {
      fixture.emit("system.uplink.pending", {
        pending: [
          {
            id: "engine-1",
            clientRequestId: sent.requestId,
            command: "vessel.maneuver.add",
            label: "Add maneuver node",
            topic: "",
            vantage: "ground:Kerbin: KSC",
            dispatchedAt: UT_NOW,
            oneWaySeconds: OWLT,
          },
        ],
      });
    });

    const remounted = renderHook(
      () => useNodeCommands([], null, usePlannerTelemetry().burnContext),
      { wrapper: fixture.Provider },
    );
    await waitFor(() => expect(remounted.result.current.committing).toBe(true));
  });
});
