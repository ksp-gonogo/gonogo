import {
  TelemetryClient,
  TelemetryProvider,
  useCommand,
} from "@ksp-gonogo/sitrep-client";
import { PropagationCertification } from "@ksp-gonogo/sitrep-sdk";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import {
  answeredRead,
  bodyStatesReply,
  type LateAnswers,
  ReadRefused,
} from "./answeredRead";

const REPLY = { solved: true, states: [], providerId: "stock", refusal: null };

const useStatesAt = () =>
  useCommand("trackingStation.bodies.statesAt", { rail: false });

/* The game answers, but only after the client has called the ask lost. */
function lateGame() {
  const transport = new StubTransport();
  transport.setCommandHandler(() => REPLY);
  transport.holdCommands();
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const client = new TelemetryClient(transport, {
    now: () => now,
    schedule: (at, fn) => {
      const timer = { at, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  client.setDelaySource(() => 0);
  const handle: { current?: ReturnType<typeof useStatesAt> } = {};
  function Asker() {
    handle.current = useStatesAt();
    return null;
  }
  render(
    <TelemetryProvider client={client}>
      <Asker />
    </TelemetryProvider>,
  );
  const send = (args: typeof ARGS) =>
    handle.current?.dangerouslySendWithoutInput(args) ?? Promise.reject();
  const late = (): LateAnswers =>
    handle.current ?? { founds: [], dismiss: () => {} };
  const answerAfterTheMargin = () =>
    act(async () => {
      /* Past the client's wait for a command the game answers at once. */
      now = 36;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.fn();
      }
      transport.answerHeldCommands();
    });
  return { transport, send, late, answerAfterTheMargin };
}

const ARGS = {
  bodyIndex: 2,
  centreBodyIndex: 1,
  uts: [],
  certification: PropagationCertification.CertifiedOnly,
  alsoAccurate: false,
};

describe("a read the game answers after the client gave up on it", () => {
  it("is answered by the late reply, without being sent again", async () => {
    const game = lateGame();
    let read: ReturnType<typeof answeredRead> | undefined;
    act(() => {
      read = answeredRead(
        game.send,
        game.late,
        bodyStatesReply,
        { ...ARGS },
        10_000,
        50,
      );
    });
    await game.answerAfterTheMargin();
    await act(async () => {
      await read;
    });
    expect(await read).toMatchObject({ solved: true });
    expect(game.transport.sentCommands).toHaveLength(1);
  });

  it("is lost when sent on its own", async () => {
    const game = lateGame();
    let sent: Promise<unknown> | undefined;
    act(() => {
      sent = game.send({ ...ARGS }).catch((e: { code?: string }) => e.code);
    });
    await game.answerAfterTheMargin();
    await act(async () => {
      await sent;
    });
    expect(await sent).toBe("E_LOST");
  });
});

describe("a read the game refuses", () => {
  const refusing = (code: string) => {
    let sends = 0;
    const read = answeredRead(
      () => {
        sends++;
        return Promise.reject({ code, message: "no" });
      },
      () => ({ founds: [], dismiss: () => {} }),
      bodyStatesReply,
      ARGS,
    );
    return { read, sends: () => sends };
  };

  it.each([
    "invalidEnvelope",
    "unknownEnvelopeType",
    "unhandledEnvelope",
    "commandUnavailable",
    "E_REFUSED",
  ])("is thrown once as refused for %s, never sent again", async (code) => {
    const { read, sends } = refusing(code);
    await expect(read).rejects.toBeInstanceOf(ReadRefused);
    expect(sends()).toBe(1);
  });

  it("resolves not known for a failure that sending again may change", async () => {
    const { read, sends } = refusing("peerDisconnected");
    await expect(read).resolves.toBeUndefined();
    expect(sends()).toBe(1);
  });
});
