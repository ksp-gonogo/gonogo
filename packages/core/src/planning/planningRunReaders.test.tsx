import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetPlanningRun,
  setPlanningCentre,
  setPlanningFrom,
  usePlanningContacts,
  usePlanningFrom,
} from "./planningRun";

afterEach(() => resetPlanningRun());

describe("a reader of one part of planning mode", () => {
  it("is not drawn again when another part changes", () => {
    let contactDraws = 0;
    let fromDraws = 0;
    function Contacts() {
      usePlanningContacts();
      contactDraws++;
      return null;
    }
    function From() {
      usePlanningFrom();
      fromDraws++;
      return null;
    }
    render(
      <>
        <Contacts />
        <From />
      </>,
    );
    const before = contactDraws;
    act(() => setPlanningFrom(500));
    act(() => setPlanningCentre(4));
    expect(fromDraws).toBeGreaterThan(1);
    expect(contactDraws).toBe(before);
  });
});
