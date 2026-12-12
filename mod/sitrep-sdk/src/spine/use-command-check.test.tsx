// @vitest-environment jsdom

import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateOutcome } from "../__generated__/contract";
import { act, render, screen } from "../testing";
import { StubTransport } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import { GATE_CHECK_COMMAND, GATE_CHECK_DEBOUNCE_MS } from "./gate-check";
import { useCommand } from "./use-command";

const FAR = {
  success: true,
  payload: {
    outcome: GateOutcome.Fail,
    errorCode: "outOfReach",
    detail: "the far centre is outside the pad's system",
  },
};

function Probe({ site }: { site: string }) {
  const launch = useCommand("ksp.launch", { rail: false });
  const args = { site } as never;
  const { check } = launch;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice is the trigger
  useEffect(() => void check?.(args), [check, site]);
  const gate = launch.gateFor(args);
  return <p>{gate?.blocked ? `blocked: ${gate.detail}` : "live"}</p>;
}

describe("useCommand(...).check", () => {
  let dispatch: ReturnType<typeof vi.spyOn>;
  let client: TelemetryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    client = new TelemetryClient(new StubTransport());
    dispatch = vi.spyOn(client, "dispatch").mockImplementation(
      () =>
        ({
          requestId: "r1",
          result: Promise.resolve(FAR),
        }) as never,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mount(site: string) {
    return (
      <TelemetryProvider client={client}>
        <Probe site={site} />
      </TelemetryProvider>
    );
  }

  it("asks the mod once the choice has settled and draws the verdict's own reason", async () => {
    render(mount("LaunchPad"));
    expect(screen.getByText("live")).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toBe(GATE_CHECK_COMMAND);
    expect(dispatch.mock.calls[0]?.[1]).toEqual({
      command: "ksp.launch",
      args: { site: "LaunchPad" },
    });
    expect(
      screen.getByText("blocked: the far centre is outside the pad's system"),
    ).toBeTruthy();
  });

  it("asks once for a burst of changes, about the last one", async () => {
    const { rerender } = render(mount("A"));
    rerender(mount("B"));
    rerender(mount("C"));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[1]).toEqual({
      command: "ksp.launch",
      args: { site: "C" },
    });
  });

  it("draws a verdict only for the choice it was asked about", async () => {
    const { rerender } = render(mount("LaunchPad"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });
    expect(screen.getByText(/^blocked/)).toBeTruthy();

    rerender(mount("Runway"));

    expect(screen.getByText("live")).toBeTruthy();
  });
});

describe("useCommand(...).check answered with advice", () => {
  const ADVISED = {
    success: true,
    payload: {
      outcome: GateOutcome.Advise,
      errorCode: "notClearToProceed",
      detail: "Jebediah Kerman has no proficiency training for the Mk1 Pod",
    },
  };

  function AdvisedProbe({ crew }: { crew: string }) {
    const launch = useCommand("ksp.launch", { rail: false });
    const args = { shipName: "Kerbal X", crew: [crew] } as never;
    const { check } = launch;
    // biome-ignore lint/correctness/useExhaustiveDependencies: the choice is the trigger
    useEffect(() => void check?.(args), [check, crew]);
    const gate = launch.gateFor(args);
    return (
      <p>
        {gate?.blocked
          ? "blocked"
          : gate?.advisory
            ? `advised: ${gate.detail}`
            : "live"}
      </p>
    );
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("draws the advice over the command's own Abstain, live and not blocked", async () => {
    vi.useFakeTimers();
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    vi.spyOn(client, "dispatch").mockImplementation(
      () => ({ requestId: "r1", result: Promise.resolve(ADVISED) }) as never,
    );
    render(
      <TelemetryProvider client={client}>
        <AdvisedProbe crew="Jebediah Kerman" />
      </TelemetryProvider>,
    );
    await act(async () => {
      transport.emit("system.uplink.gates", {
        gates: [
          {
            command: "ksp.launch",
            verdict: { outcome: GateOutcome.Abstain, detail: "" },
            itemSets: [],
          },
        ],
        channels: [],
      });
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });

    expect(
      screen.getByText(
        "advised: Jebediah Kerman has no proficiency training for the Mk1 Pod",
      ),
    ).toBeTruthy();
  });

  /** One published report holding a verdict for the craft alone, as a gate that lists its craft publishes it. */
  function craftReport(outcome: GateOutcome, detail = "") {
    return {
      gates: [
        {
          command: "ksp.launch",
          verdict: { outcome: GateOutcome.Abstain, detail: "" },
          itemSets: [
            {
              argument: "shipName",
              items: [{ value: "Kerbal X", verdict: { outcome, detail } }],
            },
          ],
        },
      ],
      channels: [],
    };
  }

  async function advisedThenPublished(report: unknown) {
    vi.useFakeTimers();
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    vi.spyOn(client, "dispatch").mockImplementation(
      () => ({ requestId: "r1", result: Promise.resolve(ADVISED) }) as never,
    );
    render(
      <TelemetryProvider client={client}>
        <AdvisedProbe crew="Jebediah Kerman" />
      </TelemetryProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });
    expect(screen.getByText(/^advised/)).toBeTruthy();
    await act(async () => {
      transport.emit("system.uplink.gates", report);
    });
  }

  it("keeps the advice about a crew when the craft's own verdict is published after it", async () => {
    await advisedThenPublished(craftReport(GateOutcome.Pass));

    expect(
      screen.getByText(
        "advised: Jebediah Kerman has no proficiency training for the Mk1 Pod",
      ),
    ).toBeTruthy();
  });

  it("gives way to a refusal of the craft published after the advice", async () => {
    await advisedThenPublished(
      craftReport(GateOutcome.Fail, "Kerbal X is not rolled out"),
    );

    expect(screen.getByText("blocked")).toBeTruthy();
  });
});

describe("useCommand(...).check across a rollout", () => {
  const ARGS = {
    shipName: "WAC-Corporal",
    facility: "VAB",
    site: "LaunchPad",
    crew: [],
  } as never;

  function reply(outcome: GateOutcome, detail = "") {
    return { success: true, payload: { outcome, detail } };
  }

  /** A report as the engine publishes it: the craft is listed while it refuses and absent once it passes. */
  function report(detail?: string) {
    return {
      gates: [
        {
          command: "ksp.launch",
          verdict: { outcome: GateOutcome.Abstain, detail: "" },
          itemSets: [
            {
              argument: "shipName",
              items: detail
                ? [
                    {
                      value: "WAC-Corporal",
                      verdict: { outcome: GateOutcome.Fail, detail },
                    },
                  ]
                : [],
            },
          ],
        },
      ],
      channels: [],
    };
  }

  function RolloutProbe() {
    const launch = useCommand("ksp.launch", { rail: false });
    const { check } = launch;
    // biome-ignore lint/correctness/useExhaustiveDependencies: mount is the trigger
    useEffect(() => void check?.(ARGS), [check]);
    const gate = launch.gateFor(ARGS);
    return <p>{gate?.blocked ? `blocked: ${gate.detail}` : "live"}</p>;
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("clears a refusal once the craft has been rolled out and the engine stops listing it", async () => {
    vi.useFakeTimers();
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const replies = [
      reply(GateOutcome.Fail, "in the warehouse and not rolled out"),
      reply(GateOutcome.Pass),
    ];
    const dispatch = vi.spyOn(client, "dispatch").mockImplementation(
      () =>
        ({
          requestId: "r",
          result: Promise.resolve(replies.shift() ?? reply(GateOutcome.Pass)),
        }) as never,
    );
    render(
      <TelemetryProvider client={client}>
        <RolloutProbe />
      </TelemetryProvider>,
    );

    await act(async () => {
      transport.emit("system.uplink.gates", report("not rolled out"));
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });
    expect(screen.getByText("blocked: not rolled out")).toBeTruthy();

    await act(async () => {
      transport.emit("system.uplink.gates", report("still rolling out"));
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText("blocked: still rolling out")).toBeTruthy();
    expect(dispatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      transport.emit("system.uplink.gates", report());
    });
    expect(
      screen.getByText("blocked: in the warehouse and not rolled out"),
    ).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(screen.getByText("live")).toBeTruthy();
  });

  it("does not ask again while the report still names the craft", async () => {
    vi.useFakeTimers();
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const dispatch = vi.spyOn(client, "dispatch").mockImplementation(
      () =>
        ({
          requestId: "r",
          result: Promise.resolve(reply(GateOutcome.Fail, "not rolled out")),
        }) as never,
    );
    render(
      <TelemetryProvider client={client}>
        <RolloutProbe />
      </TelemetryProvider>,
    );

    await act(async () => {
      transport.emit("system.uplink.gates", report("not rolled out"));
      await vi.advanceTimersByTimeAsync(GATE_CHECK_DEBOUNCE_MS);
    });
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        transport.emit("system.uplink.gates", report("not rolled out"));
        await vi.advanceTimersByTimeAsync(10_000);
      });
    }

    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
