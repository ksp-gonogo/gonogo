import {
  CORE_STEPS,
  quantityInput,
  type StepVocabulary,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import "./coreSteps";
import { stepKind, useStepKinds } from "./stepKinds";

/** Every step the pilot flies that the core offers: a device switch is flown for an Uplink's own step kind, never offered by the core. */
const vocabulary: readonly StepVocabulary[] = Object.values(CORE_STEPS).filter(
  (s) => s.id !== CORE_STEPS.switchDevice.id,
);

describe("the Flight Plan's core step kinds", () => {
  it("offers exactly the steps the pilot flies, in the vocabulary's order", () => {
    const { result } = renderHook(() => useStepKinds());
    expect(result.current.map((k) => k.id)).toEqual(
      vocabulary.map((s) => s.id),
    );
  });

  it.each(
    vocabulary,
  )("gives $id the pilot's input keys and defaults", (step) => {
    const defaults = Object.fromEntries(
      Object.entries(stepKind(step.id)?.inputs ?? {}).map(([key, input]) => [
        key,
        input.default,
      ]),
    );
    expect(defaults).toEqual(step.inputs);
  });

  it("states the default arrival periapsis once, as the pilot reads it", () => {
    expect(
      stepKind(CORE_STEPS.transfer.id)?.inputs.arrivalPeriapsis.default,
    ).toBe(CORE_STEPS.transfer.inputs.arrivalPeriapsis);
  });

  it("refuses an input key the step does not have", () => {
    const step = { inputs: { arrivalPeriapsis: value("km", 20) } };
    expect(
      quantityInput(step, CORE_STEPS.transfer, "arrivalPeriapsis", "m"),
    ).toBe(20_000);
    expect(
      // @ts-expect-error: not an input of the transfer step.
      quantityInput(step, CORE_STEPS.transfer, "arrival", "m"),
    ).toBeUndefined();
  });

  it.each([
    ["reach-orbit", { body: "Kerbin", periapsis: value("m", 80_000) }],
    ["transfer", { to: "Mun" }],
    ["land", { on: "Mun" }],
  ])("gives a %s step no Δv of its own, which only a prediction can say", (id, inputs) => {
    expect(stepKind(id)?.needsDv?.(inputs)).toBeUndefined();
  });
});
