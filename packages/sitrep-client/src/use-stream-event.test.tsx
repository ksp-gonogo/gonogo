import { type TransportStatus, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it, vi } from "vitest";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import { makeMeta, StubTransport } from "./stub-transport";
import { useStreamEvent } from "./use-stream-event";

interface Crash {
  vesselName: string;
  ut: number;
}

function CrashListener({ onCrash }: { onCrash: (c: Crash) => void }) {
  useStreamEvent<Crash>("crash.lastCrash", onCrash);
  return null;
}

describe("useStreamEvent", () => {
  it("fires the handler for each event delivered on the topic", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();

    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    expect(onCrash).not.toHaveBeenCalled();

    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal X", ut: 100 });
    });
    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal Y", ut: 200 });
    });

    // The ReliableOrdered lane delivers every crash: both fire, in order, and the second is not coalesced away by the store's per-frame batching.
    expect(onCrash).toHaveBeenCalledTimes(2);
    // `ut` arrives wrapped: `crash.lastCrash` declares it in seconds and the transport wraps on the way out, same as the wire decode.
    expect(onCrash).toHaveBeenNthCalledWith(
      1,
      {
        vesselName: "Kerbal X",
        ut: value("ut", 100),
      },
      expect.anything(),
    );
    expect(onCrash).toHaveBeenNthCalledWith(
      2,
      {
        vesselName: "Kerbal Y",
        ut: value("ut", 200),
      },
      expect.anything(),
    );
  });

  it("does not re-fire the sticky last event when a later subscriber mounts", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const first = vi.fn();
    const second = vi.fn();

    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={first} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal A", ut: 1 });
    });
    expect(first).toHaveBeenCalledTimes(1);

    // A second widget mounts after a crash already sits in the sticky cache.
    // Its handler must NOT fire for that replayed value, the crash already
    // happened; only a NEW crash is an event for it.
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={second} />
      </TelemetryProvider>,
    );
    expect(second).not.toHaveBeenCalled();

    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal B", ut: 2 });
    });
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(
      {
        vesselName: "Kerbal B",
        ut: value("ut", 2),
      },
      expect.anything(),
    );
    expect(first).toHaveBeenCalledTimes(2);
  });

  it("does not fire again when the mod sends the same event after a reconnect", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 100, seq: 7 },
      );
    });
    expect(onCrash).toHaveBeenCalledTimes(1);

    // The mod answers a resubscribe with its last sample, stamped as a new frame.
    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 460, seq: 31 },
      );
    });
    expect(onCrash).toHaveBeenCalledTimes(1);

    // A second crash in the same instant is still its own event.
    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal Y", ut: 100 },
        { validAt: 100, deliveredAt: 460, seq: 32 },
      );
    });
    expect(onCrash).toHaveBeenCalledTimes(2);
  });

  it("does not fire for an event it mounted after, when the mod sends it again", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const early = vi.fn();
    const late = vi.fn();
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={early} />
      </TelemetryProvider>,
    );
    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 100, seq: 7 },
      );
    });
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={late} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 460, seq: 31 },
      );
    });

    expect(late).not.toHaveBeenCalled();
  });

  it("fires for each of two identical events at one instant, told apart by their sample ids", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 100, seq: 7, sampleId: 40 },
      );
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 100, seq: 8, sampleId: 41 },
      );
    });
    expect(onCrash).toHaveBeenCalledTimes(2);

    // The mod's answer to a resubscribe is the last of them again.
    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 460, seq: 31, sampleId: 41 },
      );
    });
    expect(onCrash).toHaveBeenCalledTimes(2);
  });

  it("does not fire for a sample that reached the client before anything subscribed, when the mod sends it again", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();
    // A frame still in flight when the last subscriber let go.
    act(() => {
      transport.emitRaw({
        type: "stream-data",
        topic: "crash.lastCrash",
        payload: { vesselName: "Kerbal X", ut: 100 },
        meta: makeMeta({
          validAt: 100,
          deliveredAt: 100,
          seq: 7,
          sampleId: 40,
        }),
      });
    });
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 460, seq: 31, sampleId: 40 },
      );
    });

    expect(onCrash).not.toHaveBeenCalled();
  });

  it("fires for a new event that reuses an id after the game restarted, since its instant differs", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();
    render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal X", ut: 100 },
        { validAt: 100, deliveredAt: 100, seq: 7, sampleId: 40 },
      );
    });
    // A restarted game numbers its samples from the start again, on the same timeline epoch.
    act(() => {
      transport.emit(
        "crash.lastCrash",
        { vesselName: "Kerbal Y", ut: 900 },
        { validAt: 900, deliveredAt: 900, seq: 2, sampleId: 40 },
      );
    });

    expect(onCrash).toHaveBeenCalledTimes(2);
  });

  describe("when events arrive out of the order they happened in", () => {
    const TOPIC = "crash.lastCrash";
    function listen() {
      const transport = new StubTransport();
      const statusListeners = new Set<(status: TransportStatus) => void>();
      transport.onStatusChange = (listener) => {
        statusListeners.add(listener);
        return () => statusListeners.delete(listener);
      };
      const setStatus = (status: TransportStatus) =>
        act(() => {
          for (const listener of statusListeners) listener(status);
        });
      const client = new TelemetryClient(transport);
      const names: string[] = [];
      const view = render(
        <TelemetryProvider client={client}>
          <CrashListener onCrash={(c) => c && names.push(c.vesselName)} />
        </TelemetryProvider>,
      );
      const send = (
        vesselName: string | null,
        validAt: number,
        deliveredAt: number,
        sampleId: number,
      ) =>
        act(() =>
          transport.emit(
            TOPIC,
            vesselName === null ? null : { vesselName, ut: validAt },
            { validAt, deliveredAt, sampleId },
          ),
        );
      const answer = () => act(() => transport.ackSubscribe(TOPIC));
      return { send, answer, setStatus, names, view };
    }

    it("fires for a far craft's event that lands after a later one from a near craft", () => {
      const { send, names } = listen();
      send("Near", 200, 200, 2);
      send("Far", 100, 400, 1);
      send("Near again", 500, 500, 3);
      expect(names).toEqual(["Near", "Far", "Near again"]);
    });

    it("fires for an event overtaken by word that the Topic holds nothing", () => {
      const { send, names } = listen();
      send(null, 101, 101, 2);
      send("Far", 100, 300, 1);
      expect(names).toEqual(["Far"]);
    });

    it("does not fire for an old event the mod hands over as a dropped connection returns", () => {
      const { send, answer, setStatus, names } = listen();
      send("Far", 100, 300, 1);
      send("Near", 400, 400, 2);
      setStatus("reconnecting");
      setStatus("connected");
      send("Far", 100, 600, 1);
      answer();
      expect(names).toEqual(["Far", "Near"]);

      send("Very far", 200, 700, 3);
      expect(names).toEqual(["Far", "Near", "Very far"]);
    });

    it("does not fire for an older event a station is given after the newest", () => {
      const { send, names } = listen();
      send("Near", 400, 400, 2);
      send("Far", 100, 300, 1);
      expect(names).toEqual(["Near"]);
    });

    it("does not fire for a late event once unmounted", () => {
      const { send, names, view } = listen();
      send("Near", 200, 200, 2);
      view.unmount();
      send("Far", 100, 400, 1);
      expect(names).toEqual(["Near"]);
    });
  });

  it("stops firing after the subscriber unmounts", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const onCrash = vi.fn();

    const view = render(
      <TelemetryProvider client={client}>
        <CrashListener onCrash={onCrash} />
      </TelemetryProvider>,
    );

    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal A", ut: 1 });
    });
    expect(onCrash).toHaveBeenCalledTimes(1);

    view.unmount();

    // Last subscriber gone: the client sends `unsubscribe`, so the transport no longer delivers this topic and the handler never fires again.
    act(() => {
      transport.emit("crash.lastCrash", { vesselName: "Kerbal B", ut: 2 });
    });
    expect(onCrash).toHaveBeenCalledTimes(1);
  });
});
