import { getModes, modeOnSeat } from "@ksp-gonogo/core";
import type { ModeDefinition } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { enterableBy, type ScreenEnteredMode } from "./screenModes";

const entry = { answers: "craft", modelled: true, scenes: ["Flight"] } as const;
const base: ModeDefinition = {
  id: "planning",
  name: "X",
  order: 1,
  tone: "info",
  useActive: () => false,
};
const everywhere = { ...base, screenEntry: entry } as ScreenEnteredMode;
const noPilot = {
  ...base,
  screenEntry: { ...entry, notOnSeats: ["pilot"] },
} as ScreenEnteredMode;

describe("the seats a mode is offered on", () => {
  it("offers a mode with no opt-out list on every seat", () => {
    for (const seat of ["mission-control", "pilot"] as const) {
      expect(modeOnSeat(everywhere, seat)).toBe(true);
      expect(enterableBy(everywhere, "Flight", seat)).toBe(true);
    }
  });

  it("refuses a listed seat and no other, and still asks for the scene", () => {
    expect(modeOnSeat(noPilot, "pilot")).toBe(false);
    expect(enterableBy(noPilot, "Flight", "pilot")).toBe(false);
    expect(enterableBy(noPilot, "Flight", "mission-control")).toBe(true);
    expect(enterableBy(noPilot, "Editor", "mission-control")).toBe(false);
  });

  it("does not restrict a mode that has no screen entry", () => {
    expect(modeOnSeat(base, "pilot")).toBe(true);
    expect(modeOnSeat(undefined, "pilot")).toBe(true);
  });

  it("has Planning opt out of the pilot seat alone, which every gate reads", () => {
    const planning = getModes().find((m) => m.id === "planning");
    expect(modeOnSeat(planning, "pilot")).toBe(false);
    expect(modeOnSeat(planning, "mission-control")).toBe(true);
  });
});
