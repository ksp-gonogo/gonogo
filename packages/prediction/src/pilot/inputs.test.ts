import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { PlanStep } from "../types";
import { amount, count, text } from "./inputs";

const step: PlanStep = {
  id: "s",
  kind: "x",
  inputs: {
    periapsis: value("km", 80),
    heading: value("°", 90),
    node: 2,
    body: "Mun",
  },
};

describe("the plan pilot's reads of a step's inputs", () => {
  it("converts a quantity to the unit the pilot works in", () => {
    expect(amount(step, "periapsis", "m")).toBe(80_000);
  });

  it("reads a quantity that crossed a worker as plain JSON", () => {
    const cloned: PlanStep = JSON.parse(JSON.stringify(step));
    expect(amount(cloned, "periapsis", "m")).toBe(80_000);
  });

  it("keeps a quantity given in the unit asked for exactly", () => {
    expect(amount(step, "heading", "°")).toBe(90);
  });

  it("does not read a bare number as a quantity", () => {
    expect(amount(step, "node", "m")).toBeUndefined();
    expect(count(step, "node")).toBe(2);
    expect(text(step, "body")).toBe("Mun");
  });
});
