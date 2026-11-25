import {
  type CommsConfiguration,
  type CommsFrames,
  type CommsModel,
  clearCommsModels,
  registerCommsModel,
} from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stockCommsBuiltin } from "../planning/stockComms";
import { followCommsModel } from "./commsModel";

type Listener = (
  payload: unknown,
  validAt: number | undefined,
  current: boolean,
) => void;

function bus() {
  const listeners = new Map<string, Listener[]>();
  return {
    watch: (topic: string, on: Listener) => {
      listeners.set(topic, [...(listeners.get(topic) ?? []), on]);
      return () => {};
    },
    emit: (topic: string, payload: unknown) => {
      for (const on of listeners.get(topic) ?? []) on(payload, 0, true);
    },
    watched: () => [...listeners.keys()],
  };
}

const stockPayload = (range: number) => ({
  pairs: [
    {
      first: "ground:KSC",
      second: "vessel:a",
      relayRelayRange: range,
      firstRelaySecondTransmitRange: null,
      secondRelayFirstTransmitRange: null,
      signalMultiplier: 1,
    },
  ],
  nodes: [
    {
      id: "ground:KSC",
      distanceOffset: 0,
      relayCurve: [
        { time: 0, value: 0, inTangent: 0, outTangent: 0 },
        { time: 1, value: 1, inTangent: 0, outTangent: 0 },
      ],
      transmitCurve: null,
    },
    {
      id: "vessel:a",
      distanceOffset: 0,
      relayCurve: [
        { time: 0, value: 0, inTangent: 0, outTangent: 0 },
        { time: 1, value: 1, inTangent: 0, outTangent: 0 },
      ],
      transmitCurve: null,
    },
  ],
  occluders: [],
});

const frames: CommsFrames = {
  bodyPosition: () => [0, 0, 0],
  bodyOrientation: () => undefined,
  bodyRadius: () => undefined,
};

const answer = (configuration: CommsConfiguration | undefined) =>
  configuration?.linkAt(
    { id: "ground:KSC", position: [0, 0, 0], isGroundStation: true },
    { id: "vessel:a", position: [1_000, 0, 0], isGroundStation: false },
    0,
    frames,
  );

afterEach(() => clearCommsModels());

describe("followCommsModel with the stock model as the default", () => {
  it("has no configuration until the stock model has said something", () => {
    const b = bus();
    const onChange = vi.fn();
    const follow = followCommsModel(b.watch, onChange, undefined, [
      stockCommsBuiltin,
    ]);
    expect(b.watched()).toEqual(["comms.stockModel"]);
    expect(follow.current()).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    follow.stop();
  });

  it("configures the stock model from the Topic and reconfigures when it changes", () => {
    const b = bus();
    const onChange = vi.fn();
    const follow = followCommsModel(b.watch, onChange, undefined, [
      stockCommsBuiltin,
    ]);
    b.emit("comms.stockModel", stockPayload(10_000));
    expect(answer(follow.current())?.connected).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    b.emit("comms.stockModel", stockPayload(10_000));
    expect(onChange).toHaveBeenCalledTimes(1);
    b.emit("comms.stockModel", stockPayload(500));
    expect(answer(follow.current())?.connected).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(2);
    follow.stop();
  });
});

describe("followCommsModel with a registered model", () => {
  const registered = (requires?: string) => {
    const configure = vi.fn(
      (): CommsConfiguration => ({
        linkAt: () => ({
          known: true,
          connected: true,
          rateBitsPerSecond: 1200,
          strength: 0.5,
        }),
      }),
    );
    const model: CommsModel = { id: "mod", configure };
    registerCommsModel({
      id: "mod",
      ...(requires ? { requires } : {}),
      module: { url: "stub:mod", export: "model" },
      deps: ["comms.stockModel"],
      data: (topics) =>
        topics["comms.stockModel"] ? { value: { fromTopic: true } } : null,
    });
    return { configure, load: async () => ({ model }) };
  };

  it("uses the registered model over the default when its input is ready", async () => {
    const { configure, load } = registered();
    const b = bus();
    const onChange = vi.fn();
    const follow = followCommsModel(b.watch, onChange, load, [
      stockCommsBuiltin,
    ]);
    b.emit("comms.stockModel", stockPayload(10_000));
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(configure).toHaveBeenCalledWith({ fromTopic: true });
    expect(answer(follow.current())?.rateBitsPerSecond).toBe(1200);
    follow.stop();
  });

  it("leaves a model whose Domain is absent to the default until the Domain is present", async () => {
    const { configure, load } = registered("radiomod");
    const b = bus();
    const onChange = vi.fn();
    const follow = followCommsModel(b.watch, onChange, load, [
      stockCommsBuiltin,
    ]);
    expect(b.watched()).toContain("radiomod.available");
    b.emit("comms.stockModel", stockPayload(10_000));
    expect(configure).not.toHaveBeenCalled();
    expect(answer(follow.current())?.rateBitsPerSecond).toBeNull();
    b.emit("radiomod.available", true);
    await vi.waitFor(() =>
      expect(answer(follow.current())?.rateBitsPerSecond).toBe(1200),
    );
    expect(configure).toHaveBeenCalledTimes(1);
    follow.stop();
  });

  it("gives up the registered model's configuration when its Domain goes", async () => {
    const { load } = registered("radiomod");
    const b = bus();
    const follow = followCommsModel(b.watch, () => {}, load, [
      stockCommsBuiltin,
    ]);
    b.emit("comms.stockModel", stockPayload(10_000));
    b.emit("radiomod.available", true);
    await vi.waitFor(() =>
      expect(answer(follow.current())?.rateBitsPerSecond).toBe(1200),
    );
    b.emit("radiomod.available", false);
    expect(answer(follow.current())?.rateBitsPerSecond).toBeNull();
    follow.stop();
  });
});
