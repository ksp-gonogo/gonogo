import {
  bindCommand,
  bindValue,
  railTagsForCommand,
} from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  createFakeCommand,
  type FakeCommand,
  render,
  screen,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReckoningMarking } from "../readingCurrency";
import { CommandedPaddle } from "./CommandedPaddle";
import {
  type CommandButtonHandle,
  type CommandReplyLike,
  useCommandControl,
} from "./commandControl";

const OK: CommandReplyLike = { success: true };

/** The refusal shape `classifyCommandRejection` reads, structurally. */
function refusalError(errorCode: number) {
  return Object.assign(new Error("refused"), { code: "E_REFUSED", errorCode });
}

function handle(
  send: CommandButtonHandle["dangerouslySendWithoutInput"],
  over: Partial<CommandButtonHandle> = {},
): CommandButtonHandle {
  const self: CommandButtonHandle = {
    dangerouslySendWithoutInput: send,
    inFlight: [],
    tags: railTagsForCommand("vessel.control.setRcs"),
    effectiveDelaySeconds: 8,
    with(args, options) {
      return bindCommand(this, args, options);
    },
    toArgs(toArgs, options) {
      return bindValue(this, toArgs, options);
    },
    ...over,
  };
  return self;
}

function Paddle({
  h,
  state,
  unavailable,
  advise,
  marking,
}: {
  h: CommandButtonHandle;
  state: boolean | null;
  unavailable?: string | null;
  advise?: string | null;
  marking?: ReckoningMarking | null;
}) {
  const control = useCommandControl({
    command: h.with(undefined, { label: "Toggle RCS" }),
    toggle: {
      state,
      name: "RCS",
      word: (shown) => (shown === true ? "ON" : shown === false ? "OFF" : "-"),
      words: ["ON", "OFF"],
      args: (base) =>
        typeof base === "boolean" ? { enabled: !base } : undefined,
      unavailable,
      marking,
    },
    advise,
  });
  return (
    <CommandedPaddle
      control={control}
      on={h.with({ enabled: true }, { label: "Toggle RCS" })}
      off={h.with({ enabled: false }, { label: "Toggle RCS" })}
      aria-label="Toggle RCS"
    />
  );
}

const sideOn = () => screen.getByRole("button", { name: "ON" });
const sideOff = () => screen.getByRole("button", { name: "OFF" });

describe("CommandedPaddle", () => {
  it("lights the side the state names, and neither side when it is not known", () => {
    const h = handle(() => Promise.resolve(OK));
    const { rerender } = render(<Paddle h={h} state={true} />);
    expect(sideOn()).toHaveAttribute("aria-pressed", "true");
    expect(sideOff()).toHaveAttribute("aria-pressed", "false");
    rerender(<Paddle h={h} state={null} />);
    expect(sideOn()).not.toHaveAttribute("aria-pressed");
    expect(sideOff()).not.toHaveAttribute("aria-pressed");
    expect(screen.getByRole("group", { name: "Toggle RCS" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("names the lit side with what its held mark means, so a screen reader hears it", () => {
    const h = handle(() => Promise.resolve(OK));
    render(
      <Paddle
        h={h}
        state={true}
        marking={{ kind: "held", caption: "Last heard 2 min ago" }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "ON, Last heard 2 min ago" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(sideOff()).toHaveAttribute("aria-pressed", "false");
  });

  it("sends nothing from either side while the state is not known", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    render(<Paddle h={handle(send)} state={null} />);
    await userEvent.click(sideOn());
    await userEvent.click(sideOff());
    expect(send).not.toHaveBeenCalled();
  });

  it("each side sends its own value: pressing ON twice sends ON twice", async () => {
    const send = vi.fn(() => new Promise<CommandReplyLike>(() => {}));
    render(<Paddle h={handle(send)} state={true} />);
    await userEvent.click(sideOn());
    await userEvent.click(sideOn());
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { enabled: true },
      { enabled: true },
    ]);
    await userEvent.click(sideOff());
    expect(send).toHaveBeenLastCalledWith(
      { enabled: false },
      expect.anything(),
    );
  });

  it("does not stop a press while another is in flight", async () => {
    const send = vi.fn(() => new Promise<CommandReplyLike>(() => {}));
    render(<Paddle h={handle(send)} state={false} />);
    await userEvent.click(sideOn());
    await userEvent.click(sideOff());
    await userEvent.click(sideOn());
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("reads SENT on the side being turned to, and keeps both sides' width", async () => {
    const send = vi.fn(() => new Promise<CommandReplyLike>(() => {}));
    render(<Paddle h={handle(send)} state={false} />);
    await userEvent.click(sideOn());
    expect(sideOn()).toHaveTextContent("SENT");
    expect(sideOff()).toHaveTextContent("OFF");
  });

  it("stops a press when the game's fresh verdict says it will be refused, and advises otherwise", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    const blocked = {
      blocked: true,
      errorCode: "mode_unavailable",
    } as never;
    const { unmount } = render(
      <Paddle
        h={handle(send, { gate: blocked, gateStopsPress: true })}
        state={true}
      />,
    );
    await userEvent.click(sideOff());
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("group")).toHaveAttribute(
      "data-command-edge",
      "blocked",
    );
    unmount();
    render(<Paddle h={handle(send, { gate: blocked })} state={true} />);
    await userEvent.click(sideOff());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stops a press when the stream is down, edged dotted", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    render(
      <Paddle
        h={handle(send, { streamDown: true })}
        state={true}
        unavailable="Not connected to the mod. Nothing can be sent"
      />,
    );
    await userEvent.click(sideOff());
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("group")).toHaveAttribute("data-stream", "down");
  });

  it("marks a risky press with the at-risk edge and still sends it", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    render(<Paddle h={handle(send)} state={true} advise="No signal" />);
    expect(screen.getByRole("group")).toHaveAttribute(
      "data-predicted",
      "at-risk",
    );
    await userEvent.click(sideOff());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("edges the pair in warning after the game refuses a press", async () => {
    const send = vi.fn(() => Promise.reject(refusalError(9)));
    render(<Paddle h={handle(send)} state={true} />);
    await userEvent.click(sideOff());
    await act(async () => {});
    expect(screen.getByRole("group")).toHaveAttribute(
      "data-command-edge",
      "warn",
    );
  });

  it("is two real buttons that take the keyboard", async () => {
    const send = vi.fn(() => Promise.resolve(OK));
    const { container } = render(<Paddle h={handle(send)} state={true} />);
    await userEvent.tab();
    expect(sideOn()).toHaveFocus();
    await userEvent.tab();
    expect(sideOff()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(send).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
  });
});

describe("CommandedPaddle given one command and the state it sets", () => {
  const motor = (fake: FakeCommand<{ enabled: boolean }>) =>
    fake.handle.toArgs((on: boolean) => ({ enabled: on }), {
      label: "Toggle Motor",
    });

  it("lights the side the state names and sends the command given true or false", async () => {
    const fake = createFakeCommand<{ enabled: boolean }>({ answer: "hold" });
    render(
      <CommandedPaddle
        command={motor(fake)}
        state={true}
        name="Motor"
        aria-label="Toggle Motor"
      />,
    );
    expect(sideOn()).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(sideOff());
    await userEvent.click(sideOn());
    expect(fake.sent.map((s) => s.args)).toEqual([
      { enabled: false },
      { enabled: true },
    ]);
  });

  it("lights neither side and sends nothing while the state is not read", async () => {
    const fake = createFakeCommand<{ enabled: boolean }>();
    render(
      <CommandedPaddle
        command={motor(fake)}
        state={undefined}
        name="Motor"
        aria-label="Toggle Motor"
      />,
    );
    expect(sideOn()).not.toHaveAttribute("aria-pressed");
    await userEvent.click(sideOn());
    expect(fake.sent).toEqual([]);
  });

  it("stops both sides with the caller's reason while it is unavailable", async () => {
    const fake = createFakeCommand<{ enabled: boolean }>();
    render(
      <CommandedPaddle
        command={motor(fake)}
        state={false}
        name="Motor"
        unavailable="Motor has no power"
        aria-label="Toggle Motor"
      />,
    );
    expect(screen.getByRole("group", { name: "Toggle Motor" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(sideOn());
    expect(fake.sent).toEqual([]);
  });

  it("keeps SENT on the side pressed when the paddle is drawn again", async () => {
    const send = vi.fn(() => new Promise<CommandReplyLike>(() => {}));
    const h = handle(send);
    function Host({ shown }: { shown: boolean }) {
      const control = useCommandControl({
        command: h.with({ enabled: true }, { label: "Toggle RCS" }),
        toggle: {
          state: false,
          name: "RCS",
          word: (v) => (v === true ? "ON" : v === false ? "OFF" : "-"),
          words: ["ON", "OFF"],
          args: (base) =>
            typeof base === "boolean" ? { enabled: !base } : undefined,
        },
      });
      return shown ? (
        <CommandedPaddle
          control={control}
          on={h.with({ enabled: true }, { label: "Toggle RCS" })}
          off={h.with({ enabled: false }, { label: "Toggle RCS" })}
          aria-label="Toggle RCS"
        />
      ) : null;
    }
    const { rerender } = render(<Host shown />);
    await userEvent.click(sideOn());
    rerender(<Host shown={false} />);
    rerender(<Host shown />);
    expect(sideOn()).toHaveTextContent("SENT");
    expect(sideOff()).toHaveTextContent("OFF");
    await act(async () => {});
  });
});
