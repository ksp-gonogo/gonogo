import { describe, expect, it } from "vitest";
import { CommsDelaySource } from "../__generated__/contract";
import { value } from "../unit-system/value";
import { DelayAuthority } from "./delay-authority";

const craft = { vesselId: "a", name: "Orbiter" };
const reports = (oneWaySeconds: number | null) => ({
  oneWaySeconds: oneWaySeconds === null ? null : value("s", oneWaySeconds),
  source: CommsDelaySource.SignalDelay,
  meta: { source: "vessel:a" },
});

describe("DelayAuthority before any delay has been heard", () => {
  it("does not know the delay of a craft that is active", () => {
    const authority = new DelayAuthority();
    authority.observeActiveCraft(craft);
    expect(authority.delaySeconds()).toBe(Number.POSITIVE_INFINITY);
  });

  it("starts the view afresh at the first figure", () => {
    const authority = new DelayAuthority();
    authority.observeActiveCraft(craft);
    const before = authority.delayEpoch();
    authority.observe(reports(60));
    expect(authority.delaySeconds()).toBe(60);
    expect(authority.delayEpoch()).toBe(before + 1);
  });

  it("has nothing to wait for once the craft reports no path home", () => {
    const authority = new DelayAuthority();
    authority.observeActiveCraft(craft);
    authority.observe(reports(null));
    expect(authority.delaySeconds()).toBe(0);
    authority.observeActiveCraft(craft);
    expect(authority.delaySeconds()).toBe(0);
  });

  it("has nothing to wait for with no craft active", () => {
    const authority = new DelayAuthority();
    authority.observeActiveCraft(craft);
    authority.observeActiveCraft(null);
    expect(authority.delaySeconds()).toBe(0);
  });

  it("keeps a delay that was heard before the craft was named", () => {
    const authority = new DelayAuthority();
    authority.observe(reports(60));
    authority.observeActiveCraft(craft);
    expect(authority.delaySeconds()).toBe(60);
  });

  it("comes up at once where the delay is switched off or the save has no network", () => {
    for (const source of [
      CommsDelaySource.None,
      CommsDelaySource.NoCommsModel,
    ]) {
      const authority = new DelayAuthority();
      authority.observeActiveCraft(craft);
      authority.observe({ ...reports(0), source });
      expect(authority.delaySeconds()).toBe(0);
    }
  });
});
