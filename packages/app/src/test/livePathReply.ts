import { TelemetryClient, WebSocketTransport } from "@ksp-gonogo/sitrep-client";

/** One point of a path as the mod sends it: seven plain numbers. */
export type WirePoint = Record<
  "ut" | "x" | "y" | "z" | "vx" | "vy" | "vz",
  number
>;

/** A path as the mod answers `system.trajectory.fromState` with it. */
export interface WirePath {
  solved: boolean;
  kind?: number;
  centreBodyIndex?: number;
  states: WirePoint[];
  reachedUt?: number;
  stillWorking?: boolean;
  refusal?: string | null;
  knownFromUt?: number | null;
}

/** A solved path of `count` points, with every field the mod writes beside them. */
export function wirePath(count: number, from = 0): WirePath {
  return {
    solved: true,
    kind: 1,
    centreBodyIndex: 1,
    states: wirePoints(count, from),
    reachedUt: from + count * 1.25,
    stillWorking: false,
    refusal: null,
    knownFromUt: null,
  };
}

/** `count` points with no two numbers alike, the first at `from` seconds. */
export function wirePoints(count: number, from = 0): WirePoint[] {
  return Array.from({ length: count }, (_, n) => ({
    ut: from + n * 1.25,
    x: 700_000 + n * 3.5,
    y: -n * 0.75,
    z: n / 7,
    vx: 2200 - n,
    vy: n * 0.001,
    vz: -1e-9 * n,
  }));
}

/* The mod's layout for a packed reply, which mod/golden-fixtures/packed-reply.json holds to the mod's own bytes. */
function packedFrame(requestId: string, paths: WirePath[]): Uint8Array {
  const json = new TextEncoder().encode(
    JSON.stringify({
      type: "command-response",
      requestId,
      result: {
        paths: paths.map((path) =>
          path.states.length > 0
            ? { ...path, states: { packedStates: path.states.length } }
            : path,
        ),
        providerId: "stand-in",
      },
      meta: {},
    }),
  );
  const values = paths.flatMap((path) =>
    path.states.flatMap((s) => [s.ut, s.x, s.y, s.z, s.vx, s.vy, s.vz]),
  );
  const frame = new Uint8Array(6 + json.length + values.length * 8);
  const view = new DataView(frame.buffer);
  frame.set([0x9e, 0x03]);
  view.setUint32(2, json.length);
  frame.set(json, 6);
  values.forEach((value, i) => {
    view.setFloat64(6 + json.length + i * 8, value, true);
  });
  return frame;
}

type Listener = (event?: unknown) => void;

const isCommandRequest = (message: unknown): message is { requestId: string } =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "command-request" &&
  "requestId" in message &&
  typeof message.requestId === "string";

/**
 * The client a hosting screen holds, on the transport it holds it on, with a
 * stand-in for the socket alone. `answer` has the game answer the newest
 * command sent with `paths`, in the bytes the mod writes, so what the client
 * hands on is whatever the app's own decode makes of them.
 */
export function liveClient() {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    static readonly OPEN = 1;
    readyState = 0;
    binaryType = "blob";
    readonly sent: string[] = [];
    private readonly listeners = new Map<string, Listener[]>();
    constructor(_url: string) {
      sockets.push(this);
    }
    send(data: string): void {
      this.sent.push(data);
    }
    close(): void {
      this.readyState = 3;
    }
    addEventListener(type: string, listener: Listener): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    removeEventListener(): void {}
    fire(type: string, event?: unknown): void {
      if (type === "open") this.readyState = 1;
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
  }
  const transport = new WebSocketTransport({
    url: "ws://stand-in.invalid/",
    WebSocketImpl: FakeSocket as never,
  });
  const client = new TelemetryClient(transport as never);
  const socket = sockets[0];
  socket.fire("open");
  return {
    client,
    answer(paths: WirePath[]): void {
      const asked = socket.sent
        .map((text): unknown => JSON.parse(text))
        .filter(isCommandRequest)
        .at(-1);
      if (!asked) throw new Error("no command was sent to the game");
      socket.fire("message", {
        data: packedFrame(asked.requestId, paths).buffer,
      });
    },
    dispose(): void {
      client.dispose();
      transport.dispose();
    },
  };
}
