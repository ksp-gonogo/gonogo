// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sceneFromCapture, worldEmitOptions } from "./capture";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../core/src/planning/__fixtures__/editor-two-stage.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const world = JSON.parse(
  readFileSync(new URL("./planning-mode-world.json", import.meta.url), "utf8"),
);

const frame = (topic: string, payload: unknown) => ({
  type: "stream-data",
  topic,
  payload,
});
const enveloped = (f: object, ms = 0) => JSON.stringify({ ms, frame: f });

/** What the planning source reads, written as a recording of the wire. */
const recording = (extra: string[] = []) =>
  [
    enveloped(frame("editor.craft", fixture.craft)),
    enveloped(frame("editor.parts", fixture.parts)),
    enveloped(frame("editor.physics", fixture.physics)),
    JSON.stringify(frame("editor.launch", fixture.launch)),
    ...Object.entries(world).map(([topic, payload]) =>
      enveloped(frame(topic, payload)),
    ),
    ...extra,
  ].join("\n");

describe("a capture of a game's wire", () => {
  it("gives back the editor's Topics and the world as the game sent them, bare or enveloped", () => {
    const scene = sceneFromCapture(recording());
    expect(scene.editor).toEqual({
      craft: fixture.craft,
      parts: fixture.parts,
      physics: fixture.physics,
      launch: fixture.launch,
    });
    expect(scene.world).toEqual(world);
  });

  it("reads the rig recorder's lines, which hold the frame as `msg` beside the instant it arrived", () => {
    const text = recording()
      .split("\n")
      .map((l) => {
        const f = JSON.parse(l);
        return JSON.stringify({ recvMs: 1, msg: f.frame ?? f });
      })
      .join("\n");
    expect(sceneFromCapture(text).editor).toEqual({
      craft: fixture.craft,
      parts: fixture.parts,
      physics: fixture.physics,
      launch: fixture.launch,
    });
  });

  it("keeps the newest payload of a Topic, and takes out one the mod withdrew", () => {
    const scene = sceneFromCapture(
      recording([
        enveloped(frame("demo.panel", { units: [] }), 1),
        enveloped(frame("demo.panel", { units: [{ partId: "1" }] }), 2),
        enveloped(frame("demo.flag", true), 3),
        enveloped(frame("demo.flag", null), 4),
      ]),
    );
    expect(scene.world["demo.panel"]).toEqual({
      units: [{ partId: "1" }],
    });
    expect(scene.world).not.toHaveProperty("demo.flag");
  });

  it("reads the editor's Topics as they stood when the recording ran on past leaving the editor and the mod withdrew them", () => {
    const scene = sceneFromCapture(
      recording([
        enveloped(frame("editor.craft", null), 5),
        enveloped(frame("editor.parts", null), 5),
        enveloped(frame("editor.physics", null), 5),
        enveloped(frame("editor.launch", null), 5),
        enveloped(frame("demo.panel", { units: [{ partId: "1" }] }), 3),
        enveloped(frame("demo.panel", null), 5),
      ]),
    );
    expect(scene.world["demo.panel"]).toEqual({
      units: [{ partId: "1" }],
    });
    expect(scene.editor.craft).toEqual(fixture.craft);
    expect(scene.editor.parts).toEqual(fixture.parts);
  });

  it("leaves out frames that are not stream data", () => {
    const scene = sceneFromCapture(
      recording([enveloped({ type: "hello", topic: "x", payload: 1 })]),
    );
    expect(scene.world).not.toHaveProperty("x");
  });

  it("says which editor Topic is missing", () => {
    const text = recording()
      .split("\n")
      .filter((l) => !l.includes('"editor.physics"'))
      .join("\n");
    expect(() => sceneFromCapture(text)).toThrow(/no editor\.physics/);
  });

  it("refuses editor Topics of different edits, as the planning source does", () => {
    const other = {
      ...fixture.parts,
      revision: { magnitude: 99, unit: "count" },
    };
    expect(() =>
      sceneFromCapture(
        `${recording()}\n${enveloped(frame("editor.parts", other))}`,
      ),
    ).toThrow(/different edits/);
  });

  it("needs the bodies, which the craft is predicted against", () => {
    const text = recording()
      .split("\n")
      .filter((l) => !l.includes("trackingStation.bodies"))
      .join("\n");
    expect(() => sceneFromCapture(text)).toThrow(/trackingStation\.bodies/);
  });

  it("names the line that is not JSON", () => {
    expect(() => sceneFromCapture(`${recording()}\n{nope`)).toThrow(
      /line \d+ is not JSON/,
    );
  });
});

describe("the time a world Topic is emitted with", () => {
  it("keeps a recording's own times", () => {
    expect(worldEmitOptions(true, 637_000_000)).toBeUndefined();
  });

  it("stamps the stock world with the scene's time", () => {
    expect(worldEmitOptions(false, 637_000_000)).toEqual({
      validAt: 637_000_000,
    });
  });
});
