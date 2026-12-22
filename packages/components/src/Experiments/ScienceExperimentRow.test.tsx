import {
  bindCommand,
  bindValue,
  CommandErrorCode,
  type CommandReply,
  railTagsForCommand,
  type UseCommandResult,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { render, screen, within } from "@ksp-gonogo/sitrep-sdk/testing";
import type { CommandButtonHandle, CommandReplyLike } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  unannouncedHeldMarks,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TitledInstrument } from "./instrument";
import { ScienceExperimentRow } from "./ScienceExperimentRow";

const OK: CommandReplyLike = { success: true };

// Read off the real command so the fixture tracks its declaration.
const TRANSMIT_TAGS = railTagsForCommand("science.experiment.transmit");

/** A structural command handle, the shape `useCommand` returns. */
function handle<Reply extends CommandReplyLike = CommandReplyLike>(
  send: CommandButtonHandle<Reply>["dangerouslySendWithoutInput"],
): CommandButtonHandle<Reply> {
  const self: CommandButtonHandle<Reply> = {
    dangerouslySendWithoutInput: send,
    inFlight: [],
    tags: TRANSMIT_TAGS,
    effectiveDelaySeconds: 0,
    with(args, options) {
      return bindCommand(this, args, options);
    },
    toArgs(toArgs, options) {
      return bindValue(this, toArgs, options);
    },
  };
  return self;
}

type TransmitReply = CommandReply<"science.experiment.transmit">;

const TRANSMITTED: TransmitReply = {
  success: true,
  payload: {
    subjectId: "mysteryGoo@KerbinSrfLandedLaunchPad",
    title: "Mystery Goo Observation from LaunchPad",
    startedAt: value("ut", 1000),
    streamSeconds: value("s", 4),
    dataAmount: value("Mit", 10),
  },
};

// A row is an `<li>` and needs its list parent to be valid.
function renderRow(ui: ReactElement) {
  return render(<ul>{ui}</ul>);
}

function instrument(
  overrides: Partial<TitledInstrument> = {},
): TitledInstrument {
  return {
    partId: "1",
    partTitle: "Mystery Goo",
    expId: "mysteryGoo",
    deployed: false,
    hasData: false,
    rerunnable: true,
    inoperable: false,
    ...overrides,
  };
}

describe("ScienceExperimentRow", () => {
  it("draws no empty badge line for an instrument with no state to badge", () => {
    const { container, rerender } = renderRow(
      <ScienceExperimentRow instrument={instrument({ hasData: true })} />,
    );
    // The control: a row with a badge keeps its badge line.
    expect(container.querySelector("[data-badges]")).not.toBeNull();

    rerender(
      <ul>
        <ScienceExperimentRow instrument={instrument()} />
      </ul>,
    );
    expect(container.querySelector("[data-badges]")).toBeNull();
  });

  it("names the grade on every held badge, a running instrument's included", () => {
    const { container } = renderRow(
      <ScienceExperimentRow
        instrument={instrument({
          continuous: true,
          running: true,
          hasData: true,
          inoperable: true,
        })}
        heldGrade="held"
      />,
    );
    expect(container.querySelectorAll("[data-held-mark]").length).toBe(3);
    expect(unannouncedHeldMarks(container)).toEqual([]);
  });

  it("marks a held instrument with no badge on its data line", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ dataKnown: true })}
        heldGrade="held"
      />,
    );
    expect(
      screen.getByText(/No data/).querySelector("[data-held-mark]"),
    ).not.toBeNull();
  });

  it("does not call an instrument one-shot when the wire never said whether it reruns", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ rerunnable: false, rerunnableKnown: false })}
      />,
    );
    expect(screen.queryByText("ONE-SHOT")).toBeNull();
  });

  it("titles the card by its experiment, not the part, when listed under a part", () => {
    renderRow(
      <ScienceExperimentRow
        underPart
        instrument={instrument({
          partTitle: "Probodobodyne Stayputnik",
          expId: "seismicScan",
          expTitle: "Seismic Scan",
        })}
      />,
    );
    expect(screen.getByText("Seismic Scan")).toBeInTheDocument();
    expect(screen.queryByText("Probodobodyne Stayputnik")).toBeNull();
  });

  it("labels each experiment of one part's Deploy by experiment and part", async () => {
    const user = userEvent.setup();
    const send = vi.fn(() => Promise.resolve(OK));
    const part = { partId: "7", partTitle: "Probodobodyne OKTO" };
    renderRow(
      <>
        <ScienceExperimentRow
          underPart
          instrument={instrument({
            ...part,
            expId: "temperatureScan",
            expTitle: "Temperature Scan",
          })}
          deployCmd={handle(send)}
        />
        <ScienceExperimentRow
          underPart
          instrument={instrument({
            ...part,
            expId: "barometerScan",
            expTitle: "Atmospheric Pressure Scan",
          })}
          deployCmd={handle(send)}
        />
      </>,
    );
    for (const button of screen.getAllByRole("button", { name: "Deploy" }))
      await user.click(button);
    expect(send.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { label: "Deploy Temperature Scan on Probodobodyne OKTO" },
      { label: "Deploy Atmospheric Pressure Scan on Probodobodyne OKTO" },
    ]);
  });

  it("names the second experiment of a two-experiment part on Deploy and Transmit", async () => {
    const user = userEvent.setup();
    const deploy = vi.fn(() => Promise.resolve(OK));
    const transmit = vi.fn(() => Promise.resolve(TRANSMITTED));
    const part = { partId: "7", partTitle: "Probodobodyne OKTO" };
    renderRow(
      <>
        <ScienceExperimentRow
          underPart
          instrument={instrument({
            ...part,
            expId: "temperatureScan",
            expTitle: "Temperature Scan",
          })}
        />
        <ScienceExperimentRow
          underPart
          instrument={instrument({
            ...part,
            expId: "barometerScan",
            expTitle: "Atmospheric Pressure Scan",
          })}
          deployCmd={handle(deploy)}
        />
        <ScienceExperimentRow
          underPart
          instrument={instrument({
            ...part,
            expId: "barometerScan",
            expTitle: "Atmospheric Pressure Scan",
            hasData: true,
          })}
          transmitCmd={handle<TransmitReply>(transmit)}
        />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Deploy" }));
    await user.click(screen.getByRole("button", { name: "Transmit" }));
    await user.click(screen.getByRole("button", { name: /Confirm transmit/i }));
    expect(deploy).toHaveBeenCalledWith(
      { partId: "7", experimentId: "barometerScan" },
      expect.anything(),
    );
    expect(transmit).toHaveBeenCalledWith(
      { partId: "7", experimentId: "barometerScan" },
      expect.anything(),
    );
  });

  it("renders the instrument's name", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ partTitle: "Thermometer" })}
      />,
    );
    expect(screen.getByText("Thermometer")).toBeInTheDocument();
  });

  it("shows DATA/DEPLOYED/ONE-SHOT/INOPERABLE badges per the instrument's state", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({
          hasData: true,
          deployed: true,
          rerunnable: false,
          inoperable: true,
        })}
      />,
    );
    expect(screen.getByText("DATA")).toBeInTheDocument();
    expect(screen.getByText("DEPLOYED")).toBeInTheDocument();
    expect(screen.getByText("ONE-SHOT")).toBeInTheDocument();
    expect(screen.getByText("INOPERABLE")).toBeInTheDocument();
  });

  it("dispatches deploy with the partId when Deploy is clicked", async () => {
    const user = userEvent.setup();
    const send = vi.fn(() => Promise.resolve(OK));
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ partId: "42" })}
        deployCmd={handle(send)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Deploy" }));
    expect(send).toHaveBeenCalledWith(
      { partId: "42", experimentId: "mysteryGoo" },
      { label: "Deploy mysteryGoo on Mystery Goo" },
    );
  });

  it("requires arm-then-confirm before dispatching transmit", async () => {
    const user = userEvent.setup();
    const send = vi.fn(() => Promise.resolve(TRANSMITTED));
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ partId: "99", hasData: true })}
        transmitCmd={handle<TransmitReply>(send)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Transmit" }));
    expect(send).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Confirm transmit/i }));
    expect(send).toHaveBeenCalledWith(
      { partId: "99", experimentId: "mysteryGoo" },
      { label: "Transmit mysteryGoo on Mystery Goo" },
    );
  });

  it("hands a confirmed transmit's transmission on, so the rail can carry it home", async () => {
    const user = userEvent.setup();
    const onTransmitted = vi.fn();
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ partId: "99", hasData: true })}
        transmitCmd={handle<TransmitReply>(() => Promise.resolve(TRANSMITTED))}
        onTransmitted={onTransmitted}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Transmit" }));
    await user.click(screen.getByRole("button", { name: /Confirm transmit/i }));
    expect(onTransmitted).toHaveBeenCalledWith(TRANSMITTED.payload);
  });

  it("renders no controls at all for a read-only listing", () => {
    renderRow(
      <ScienceExperimentRow instrument={instrument({ hasData: true })} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("hides the action cluster for an inoperable instrument", () => {
    renderRow(
      <ScienceExperimentRow instrument={instrument({ inoperable: true })} />,
    );
    expect(screen.queryByText("Deploy")).not.toBeInTheDocument();
    expect(screen.queryByText("Transmit")).not.toBeInTheDocument();
  });

  it("does not render Deploy for a one-shot instrument that is already deployed", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ deployed: true, rerunnable: false })}
        deployCmd={handle(() => Promise.resolve(OK))}
      />,
    );
    expect(screen.queryByText("Deploy")).not.toBeInTheDocument();
  });

  it("says a held result can be collected on EVA only when the part's config allows it", () => {
    const { rerender } = renderRow(
      <ScienceExperimentRow
        instrument={instrument({ hasData: true, evaCollectable: true })}
      />,
    );
    expect(
      screen.getByText(/Holds data · EVA collectable/),
    ).toBeInTheDocument();

    rerender(
      <ul>
        <ScienceExperimentRow
          instrument={instrument({ hasData: true, evaCollectable: false })}
        />
      </ul>,
    );
    expect(screen.queryByText(/EVA collectable/)).toBeNull();
    expect(screen.getByText(/Holds data/)).toBeInTheDocument();
  });

  it("offers Deploy again on a deployed instrument that can be rerun", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ deployed: true, rerunnable: true })}
        deployCmd={handle(() => Promise.resolve(OK))}
      />,
    );
    expect(screen.getByRole("button", { name: "Deploy" })).toBeInTheDocument();
  });

  it("advises on Deploy with the mod's reason, and still sends it, when the gate for this experiment blocks it", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({
          deployed: true,
          rerunnable: true,
          hasData: true,
        })}
        deployCmd={{
          ...handle(send),
          gateFor: (args) =>
            typeof args === "object" &&
            args !== null &&
            "partId" in args &&
            args.partId === "1"
              ? {
                  blocked: true,
                  errorCode: CommandErrorCode.WrongState,
                  detail: "the experiment has already been run",
                }
              : undefined,
        }}
      />,
    );

    const deploy = screen.getByText("Deploy").closest("button") as HTMLElement;
    expect(deploy).toHaveAttribute("data-gate", "advised");
    expect(deploy).not.toHaveAttribute("aria-disabled");
    expect(deploy).toHaveAccessibleDescription(
      /the experiment has already been run/,
    );
    expect(
      screen.queryByText(/the experiment has already been run/),
    ).toBeNull();
    await userEvent.click(deploy);
    expect(send).toHaveBeenCalled();
  });

  it("leaves Deploy live when the gate has nothing to say about this experiment", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ deployed: true, rerunnable: true })}
        deployCmd={{
          ...handle(() => Promise.resolve(OK)),
          gateFor: () => undefined,
        }}
      />,
    );

    expect(screen.getByRole("button", { name: "Deploy" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("offers Transmit and not Deploy for a one-shot instrument holding data", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({
          deployed: true,
          rerunnable: false,
          hasData: true,
        })}
        deployCmd={handle(() => Promise.resolve(OK))}
        transmitCmd={handle<TransmitReply>(() => Promise.resolve(TRANSMITTED))}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Transmit" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
  });

  // The full badge set is wider than the row, so the cluster must wrap rather than crush the name.
  it("wraps the badge cluster, and says what each badge means", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({
          partTitle: "Mystery Goo™ Containment Unit",
          hasData: true,
          deployed: true,
          rerunnable: false,
          inoperable: true,
        })}
      />,
    );
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "Mystery Goo™ Containment Unit",
    );
    const badges = screen.getByText("INOPERABLE").parentElement;
    expect(badges).not.toBeNull();
    expect(getComputedStyle(badges as Element).flexWrap).toBe("wrap");
    for (const badge of ["DATA", "DEPLOYED", "ONE-SHOT", "INOPERABLE"]) {
      expect(screen.getByText(badge)).toHaveAttribute("data-tooltip");
    }
  });
  it("has no axe violations across instrument states", async () => {
    const { container } = renderRow(
      <>
        <ScienceExperimentRow instrument={instrument()} />
        <ScienceExperimentRow
          instrument={instrument({
            partId: "2",
            partTitle: "Thermometer",
            expId: "temperatureScan",
            deployed: true,
            hasData: true,
            rerunnable: false,
          })}
        />
        <ScienceExperimentRow
          instrument={instrument({
            partId: "3",
            partTitle: "Burned Sensor",
            expId: "x",
            rerunnable: false,
            inoperable: true,
          })}
        />
      </>,
    );
    await expectNoA11yViolations(container);
  });

  it("draws the same slots whatever the instrument has: the experiment's title, a data line and a reserved action row", () => {
    const { container } = renderRow(
      <>
        <ScienceExperimentRow
          instrument={{ ...instrument(), expTitle: "Mystery Goo Observation" }}
        />
        <ScienceExperimentRow
          instrument={instrument({
            partId: "2",
            expId: "",
            inoperable: true,
            hasData: false,
          })}
        />
      </>,
    );
    const cards = container.querySelectorAll("li");
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent("Mystery Goo Observation · No data");
    // An absent experiment keeps its slot and says so; it is not a made-up id.
    expect(cards[1]).toHaveTextContent("Unknown experiment · No data");
    for (const card of cards) {
      expect(card.querySelector('[style*="min-height"]')).not.toBeNull();
    }
  });

  it("says nothing about data where the wire did not state it", () => {
    const { container } = renderRow(
      <ScienceExperimentRow
        instrument={{ ...instrument(), hasData: false, dataKnown: false }}
      />,
    );
    const card = container.querySelector("li");
    expect(card).not.toHaveTextContent("No data");
    expect(card).not.toHaveTextContent("Holds data");
  });
});

describe("ScienceExperimentRow: a continuous instrument", () => {
  type RunReply = CommandReply<"science.experiment.start">;

  const CHANGED: RunReply = {
    success: true,
    payload: { changed: true, running: true },
  };
  const UNCHANGED: RunReply = {
    success: true,
    payload: { changed: false, running: true },
  };

  function continuous(
    overrides: Partial<TitledInstrument> = {},
  ): TitledInstrument {
    return instrument({
      expId: "seismicScan",
      expTitle: "Seismic Scan",
      continuous: true,
      running: false,
      producing: false,
      ...overrides,
    });
  }

  /** The row's running or stopped switch, by its two sides. */
  function runSwitch() {
    const group = screen.getByRole("group", { name: /^Run / });
    return {
      running: within(group).getByRole("button", { name: "Running" }),
      stopped: within(group).getByRole("button", { name: "Stopped" }),
    };
  }

  it("lights Stopped, with no Deploy, while stopped", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={continuous()}
        deployCmd={handle(() => Promise.resolve(OK))}
        startCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
        stopCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
      />,
    );
    expect(runSwitch().stopped).toHaveAttribute("aria-pressed", "true");
    expect(runSwitch().running).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
    expect(screen.queryByText("STOPPED")).toBeNull();
  });

  it("lights Running while running, with no Deploy, Transmit or DEPLOYED", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={continuous({
          running: true,
          producing: true,
          hasData: true,
        })}
        deployCmd={handle(() => Promise.resolve(OK))}
        transmitCmd={handle<TransmitReply>(() => Promise.resolve(TRANSMITTED))}
        startCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
        stopCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
      />,
    );
    expect(runSwitch().running).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("RUNNING")).toBeNull();
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Transmit" })).toBeNull();
    expect(screen.queryByText("DEPLOYED")).toBeNull();
    expect(screen.queryByText("ONE-SHOT")).toBeNull();
  });

  it("says why a running instrument is not producing", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={continuous({
          running: true,
          producing: false,
          runIssue: "No electric charge",
        })}
      />,
    );
    expect(screen.getByText("WAITING")).toBeInTheDocument();
    expect(screen.queryByText("RUNNING")).toBeNull();
    expect(screen.getByText("No electric charge")).toBeInTheDocument();
  });

  it("does not show the issue of a stopped instrument", () => {
    renderRow(
      <ScienceExperimentRow
        instrument={continuous({ runIssue: "No electric charge" })}
      />,
    );
    expect(screen.queryByText("No electric charge")).toBeNull();
  });

  it("lights neither side when the provider did not say whether it runs, and sends nothing", async () => {
    const user = userEvent.setup();
    const send = vi.fn(() => Promise.resolve(CHANGED));
    renderRow(
      <ScienceExperimentRow
        instrument={continuous({ running: undefined, producing: undefined })}
        startCmd={handle<RunReply>(send)}
        stopCmd={handle<RunReply>(send)}
      />,
    );
    for (const side of Object.values(runSwitch())) {
      expect(side).not.toHaveAttribute("aria-pressed");
      await user.click(side);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("dispatches start naming the part and the experiment, since a part can hold several", async () => {
    const user = userEvent.setup();
    const send = vi.fn(() => Promise.resolve(CHANGED));
    renderRow(
      <ScienceExperimentRow
        instrument={continuous({ partId: "42" })}
        startCmd={handle<RunReply>(send)}
        stopCmd={handle<RunReply>(send)}
      />,
    );
    await user.click(runSwitch().running);
    expect(send).toHaveBeenCalledWith(
      { partId: "42", experimentId: "seismicScan" },
      { label: "Start Seismic Scan" },
    );
  });

  it("tells the operator when a start found the instrument already running", async () => {
    const user = userEvent.setup();
    const { rerender } = renderRow(
      <ScienceExperimentRow
        instrument={continuous()}
        startCmd={handle<RunReply>(() => Promise.resolve(UNCHANGED))}
        stopCmd={handle<RunReply>(() => Promise.resolve(UNCHANGED))}
      />,
    );
    await user.click(runSwitch().running);
    // The reading catches up with the instrument, as the next sample would.
    rerender(
      <ul>
        <ScienceExperimentRow
          instrument={continuous({ running: true, producing: true })}
          startCmd={handle<RunReply>(() => Promise.resolve(UNCHANGED))}
          stopCmd={handle<RunReply>(() => Promise.resolve(UNCHANGED))}
        />
      </ul>,
    );
    expect(await screen.findByText("Already running")).toBeInTheDocument();
  });

  it("says on the card why the game refused a Deploy", async () => {
    const user = userEvent.setup();
    const refusal = Object.assign(new Error("refused"), {
      code: "E_REFUSED",
      errorCode: "wrongState",
      detail: "the experiment has already been run",
    });
    renderRow(
      <ScienceExperimentRow
        instrument={instrument({ deployed: true, hasData: true })}
        deployCmd={handle(() => Promise.reject(refusal))}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Deploy" }));
    const shown = (
      await screen.findAllByText(/the experiment has already been run/)
    ).filter((el) => !el.closest("[data-live-region]"));
    expect(shown).toHaveLength(1);
  });

  it("has no accessibility violations", async () => {
    const { container } = renderRow(
      <ScienceExperimentRow
        instrument={continuous({
          running: true,
          producing: false,
          runIssue: "No electric charge",
        })}
        startCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
        stopCmd={handle<RunReply>(() => Promise.resolve(CHANGED))}
      />,
    );
    await expectNoA11yViolations(container);
  });
});
