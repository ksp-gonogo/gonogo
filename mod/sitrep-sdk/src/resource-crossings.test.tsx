// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  resourceCrossingsOf,
  useResourceCrossings,
} from "./resource-crossings";
import { type LiveRun, setLiveRun } from "./spine/live-run";
import { act, renderHook } from "./testing";

const run = (events: NonNullable<LiveRun["events"]>, rest = {}): LiveRun => ({
  startUt: 100,
  endUt: 900,
  endReason: "test",
  gaps: [],
  stateAt: () => undefined,
  spreadAt: () => undefined,
  events,
  ...rest,
});

afterEach(() => setLiveRun(undefined));

describe("resourceCrossingsOf", () => {
  it("gives the first crossing of each resource, empty or full", () => {
    const got = resourceCrossingsOf(
      run([
        { kind: "resource-empty", ut: 300, resource: "Food" },
        { kind: "resource-full", ut: 200, resource: "ElectricCharge" },
        { kind: "resource-empty", ut: 500, resource: "Food" },
        { kind: "apex", ut: 250 },
      ]),
    );
    expect(got.map((c) => [c.resource, c.boundary, c.atUt.magnitude])).toEqual([
      ["Food", "empty", 300],
      ["ElectricCharge", "full", 200],
    ]);
  });

  it("is empty with no run or a run that could not be flown", () => {
    expect(resourceCrossingsOf(undefined)).toEqual([]);
    expect(
      resourceCrossingsOf(
        run([{ kind: "resource-empty", ut: 3, resource: "Food" }], {
          notKnown: "no readings",
        }),
      ),
    ).toEqual([]);
  });
});

describe("useResourceCrossings", () => {
  it("follows the live run as it is given and taken away", () => {
    const { result } = renderHook(() => useResourceCrossings());
    expect(result.current).toEqual([]);
    act(() =>
      setLiveRun(run([{ kind: "resource-empty", ut: 300, resource: "Water" }])),
    );
    expect(result.current[0]).toMatchObject({
      resource: "Water",
      boundary: "empty",
    });
    act(() => setLiveRun(undefined));
    expect(result.current).toEqual([]);
  });
});
