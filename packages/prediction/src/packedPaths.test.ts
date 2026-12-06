import { readFileSync } from "node:fs";
import { parseServerMessage, type ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
/* The client's own decoder, so the run below is flown on what the app would read off the socket. */
import { readPackedReply } from "../../sitrep-client/src/packed-reply";
import { stockAero } from "./aero/stock";
import type { CoastAnswer, CoastSource } from "./flightPaths";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

interface Path {
  solved: boolean;
  refusal?: string;
  kind?: "integrated" | "analytic";
  centreBodyIndex?: number;
  states: Record<"ut" | "x" | "y" | "z" | "vx" | "vy" | "vz", number>[];
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isPath = (value: unknown): value is Path =>
  record(value) &&
  typeof value.solved === "boolean" &&
  Array.isArray(value.states);

function pathsOf(message: ServerMessage): Path[] {
  const result: unknown =
    message.type === "command-response" ? message.result : undefined;
  if (record(result) && Array.isArray(result.paths))
    if (result.paths.every(isPath)) return result.paths;
  throw new Error(`no paths in ${message.type}`);
}

const asWire = (answer: CoastAnswer | undefined): Path =>
  answer === undefined || answer.kind === "refused"
    ? { solved: false, refusal: answer?.refusal, states: [] }
    : {
        solved: true,
        kind: answer.kind,
        centreBodyIndex: answer.centreBodyIndex,
        states: answer.states.map(({ ut, pos, vel }) => ({
          ut,
          x: pos[0],
          y: pos[1],
          z: pos[2],
          vx: vel[0],
          vy: vel[1],
          vz: vel[2],
        })),
      };

const envelope = (paths: unknown[]) =>
  JSON.stringify({
    type: "command-response",
    requestId: "r",
    result: { paths, providerId: "stand-in" },
    meta: {},
  });

/* The mod's layout for a packed reply, which mod/golden-fixtures/packed-reply.json holds to the mod's own bytes. */
function packedFrame(paths: Path[]): Uint8Array {
  const packed = paths.filter((p) => p.states.length > 0);
  const json = new TextEncoder().encode(
    envelope(
      paths.map((p) =>
        p.states.length > 0
          ? { ...p, states: { packedStates: p.states.length } }
          : p,
      ),
    ),
  );
  const values = packed.flatMap((p) =>
    p.states.flatMap((s) => [s.ut, s.x, s.y, s.z, s.vx, s.vy, s.vz]),
  );
  const frame = new Uint8Array(6 + json.length + values.length * 8);
  const view = new DataView(frame.buffer);
  frame.set([0x9e, 0x03]);
  view.setUint32(2, json.length);
  frame.set(json, 6);
  values.forEach((v, i) => {
    view.setFloat64(6 + json.length + i * 8, v === 0 ? 0 : v, true);
  });
  return frame;
}

function answered(
  message: ServerMessage,
  asked: readonly (CoastAnswer | undefined)[],
): (CoastAnswer | undefined)[] {
  return pathsOf(message).map((path, i) =>
    path.solved && path.kind && path.centreBodyIndex !== undefined
      ? {
          kind: path.kind,
          centreBodyIndex: path.centreBodyIndex,
          states: path.states.map((s) => ({
            ut: s.ut,
            pos: [s.x, s.y, s.z],
            vel: [s.vx, s.vy, s.vz],
          })),
        }
      : asked[i],
  );
}

/* The stand-in provider with each reply sent over the wire in one form, counting its bytes. */
function overTheWire(form: "json" | "packed") {
  const sent = { bytes: 0, points: 0 };
  const source: CoastSource = {
    paths: async (asks) => {
      const answers = (await keplerPaths.paths(asks)) ?? [];
      const paths = answers.map(asWire);
      sent.points += paths.reduce((n, p) => n + p.states.length, 0);
      if (form === "json") {
        const text = envelope(paths);
        sent.bytes += text.length;
        return answered(parseServerMessage(text), answers);
      }
      const frame = packedFrame(paths);
      sent.bytes += frame.length;
      const read = readPackedReply(frame);
      if (!read.ok) throw new Error(read.reason);
      return answered(read.message, answers);
    },
  };
  return { sent, source };
}

describe("a transfer flown on packed paths", () => {
  const { ut, ...craft } = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  const input: PredictionInput = { ...craft, system: stockSystem(ut) };
  const flown = (source: CoastSource) =>
    simulate(input, {
      paths: source,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      record: "track",
    });

  it("is bit for bit the one flown on JSON paths, for under half the bytes", async () => {
    const json = overTheWire("json");
    const packed = overTheWire("packed");
    const fromJson = await flown(json.source);
    const fromPacked = await flown(packed.source);

    expect(fromJson.outcome).toMatchObject({ kind: "orbit", body: "Mun" });
    expect(fromPacked).toStrictEqual(fromJson);
    expect(packed.sent.points).toBe(json.sent.points);
    expect(packed.sent.bytes * 2).toBeLessThan(json.sent.bytes);
  });
});
