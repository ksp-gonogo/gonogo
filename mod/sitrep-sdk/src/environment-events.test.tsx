// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  environmentEventsOf,
  useEnvironmentEvents,
} from "./environment-events";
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

const storm = (kind: string, ut: number) => ({
  kind: "environment" as const,
  ut,
  environment: { id: "storm-0", kind },
});

afterEach(() => setLiveRun(undefined));

describe("environmentEventsOf", () => {
  it("lists the environment events, one that has happened included", () => {
    const got = environmentEventsOf(
      run([
        storm("storm-departs", 40),
        { kind: "apex", ut: 250 },
        storm("storm-arrives", 500),
      ]),
    );
    expect(got.map((e) => [e.kind, e.atUt.magnitude])).toEqual([
      ["storm-departs", 40],
      ["storm-arrives", 500],
    ]);
  });

  it("is empty with no run or a run that could not be flown", () => {
    expect(environmentEventsOf(undefined)).toEqual([]);
    expect(
      environmentEventsOf(
        run([storm("storm-arrives", 5)], { notKnown: "no readings" }),
      ),
    ).toEqual([]);
  });
});

describe("useEnvironmentEvents", () => {
  it("follows the live run as it is given and taken away", () => {
    const { result } = renderHook(() => useEnvironmentEvents());
    expect(result.current).toEqual([]);
    act(() => setLiveRun(run([storm("storm-arrives", 500)])));
    expect(result.current[0]).toMatchObject({ kind: "storm-arrives" });
    act(() => setLiveRun(undefined));
    expect(result.current).toEqual([]);
  });
});
