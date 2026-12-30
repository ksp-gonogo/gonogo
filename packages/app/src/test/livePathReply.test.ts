import { isValue } from "@ksp-gonogo/sitrep-sdk";
import { expect, it } from "vitest";
import { liveClient, wirePoints } from "./livePathReply";

it("hands on a path answer the way a hosting screen's client does, each number of a point in its unit", async () => {
  const live = liveClient();
  const { result } = live.client.dispatch("system.trajectory.fromState", {});
  live.answer([{ solved: true, states: wirePoints(3) }]);
  const [, second] = Object(await result).paths[0].states;
  expect(Object.values(second).every(isValue)).toBe(true);
  expect(JSON.parse(JSON.stringify(second))).toEqual({
    ut: { magnitude: 1.25, unit: "ut" },
    x: { magnitude: 700003.5, unit: "m" },
    y: { magnitude: -0.75, unit: "m" },
    z: { magnitude: 1 / 7, unit: "m" },
    vx: { magnitude: 2199, unit: "m/s" },
    vy: { magnitude: 0.001, unit: "m/s" },
    vz: { magnitude: -1e-9, unit: "m/s" },
  });
  live.dispose();
});
