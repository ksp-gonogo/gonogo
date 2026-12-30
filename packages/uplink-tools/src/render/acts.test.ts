import { describe, expect, it } from "vitest";
import type { UplinkInventory } from "../render-probe";
import { type FixtureScene, payloadFor, sceneFromFixture } from "./sceneModel";

const INVENTORY: UplinkInventory = {
  id: "example",
  name: "Example",
  version: "1.2.3",
  compat: { apiVersion: "1.0.0", contractMajor: 12, contractMinor: 22 },
  declaredClients: ["example"],
  widgets: [
    {
      id: "editor",
      name: "Editor",
      description: "An editor.",
      tags: [],
      channels: [],
      optionalChannels: [],
      commands: [],
      channelFamilies: [],
      optionalChannelFamilies: [],
      readsFromConfig: false,
      dataRequirements: [],
      actions: [],
      augmentSlots: [],
      contributionSlots: [],
      requires: [],
      pushable: false,
      fields: [],
      replaces: null,
      defaultSize: null,
      minSize: null,
      tiny: false,
      modes: [{ name: "default", w: 4, h: 4, pxW: 200, pxH: 200 }],
    },
  ],
  augments: [],
  contributions: [],
  processors: [],
  processorTopicDeps: {},
  reckonedTopics: [],
  reckonerExemptions: [],
  publishedTopics: [],
  hosts: [],
};

const sceneOf = (scene: Partial<FixtureScene>) =>
  sceneFromFixture(
    "f.json",
    "f.json",
    { _scene: { widget: "editor", ...scene } },
    INVENTORY,
  );

describe("the acts of a scene", () => {
  it("gives a typing step a frame a letter, and the time those frames play for", () => {
    const scene = sceneOf({
      motion: { fps: 10 },
      steps: [{ acts: [{ type: "stage." }] }],
    });
    expect(scene.steps?.[0]).toMatchObject({ frames: 6, waitMs: 600 });
  });

  it("keeps the length a step states", () => {
    const scene = sceneOf({
      steps: [{ acts: [{ type: "stage." }], frames: 2, waitMs: 90 }],
    });
    expect(scene.steps?.[0]).toMatchObject({ frames: 2, waitMs: 90 });
  });

  it("leaves a step with no acts as it was written", () => {
    expect(sceneOf({ steps: [{ frames: 3 }] }).steps).toEqual([{ frames: 3 }]);
  });

  it("runs a still on the scene clock when an act of it waits", () => {
    const scene = sceneOf({ before: [{ press: "Open" }, { waitMs: 500 }] });
    expect(payloadFor(scene, scene.modes[0], false).sceneClock).toBe(true);
    const plain = sceneOf({ before: [{ press: "Open" }] });
    expect(payloadFor(plain, plain.modes[0], false).sceneClock).toBeUndefined();
  });

  it.each<[string, Partial<FixtureScene>, RegExp]>([
    [
      "two things at once",
      { before: [{ press: "A", type: "b" }] },
      /exactly one/,
    ],
    ["nothing", { before: [{}] }, /exactly one/],
    [
      "a screen the scene has not named",
      { before: [{ press: "A", as: "Flight" }] },
      /"as" names a screen/,
    ],
    ["a box to press in", { before: [{ press: "A", into: "box" }] }, /"into"/],
    [
      "a pointer on a screen that is not drawn",
      { screens: ["FIDO", "Flight"], before: [{ hover: "p", as: "Flight" }] },
      /only the drawn screen/,
    ],
    [
      "a wait inside a step",
      { steps: [{ acts: [{ waitMs: 5 }] }] },
      /on the step/,
    ],
    [
      "two texts on one screen in one step",
      {
        screens: ["FIDO"],
        steps: [{ acts: [{ type: "a" }, { type: "b", as: "FIDO" }] }],
      },
      /two "type" acts/,
    ],
    [
      "the same screen twice",
      { screens: ["FIDO", "FIDO"] },
      /different screen names/,
    ],
  ])("refuses an act that does %s", (_, scene, why) => {
    expect(() => sceneOf(scene)).toThrow(why);
  });
});
