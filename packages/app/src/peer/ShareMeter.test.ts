import { logger } from "@ksp-gonogo/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ShareMeter } from "./ShareMeter";

describe("ShareMeter", () => {
  let wasEnabled = false;
  beforeEach(() => {
    wasEnabled = logger.isEnabled();
    logger.setEnabled(true);
    logger.clearBuffer();
  });
  afterEach(() => logger.setEnabled(wasEnabled));

  const lines = () => logger.getBuffer().filter((e) => e.tag === "peer:share");

  it("logs zero sends for a window in which a shared run did not move", () => {
    let t = 0;
    const meter = new ShareMeter(
      () => true,
      60_000,
      () => t,
    );
    meter.start();
    t = 60_000;
    meter.flush();
    meter.stop();
    expect(lines().map((e) => [e.level, e.context])).toEqual([
      ["debug", { windowSeconds: 60, sends: 0, bytes: 0, kinds: [] }],
    ]);
  });

  it("logs nothing while no run is shared", () => {
    const meter = new ShareMeter(() => false);
    meter.flush();
    expect(lines()).toEqual([]);
  });

  it("adds up the sends of one kind", () => {
    const meter = new ShareMeter(() => true);
    const delta = {
      state: { set: { simulating: {} } },
      runs: { length: 2, changed: [[1, {}] as [number, object]], rest: {} },
    };
    meter.record({ via: "sendLatestShare" }, delta, 100);
    meter.record({ via: "sendLatestShare" }, delta, 50);
    expect(meter.flush().kinds).toEqual([
      {
        via: "sendLatestShare",
        fields: "runs,state.simulating",
        sends: 2,
        runs: 2,
        bytes: 150,
      },
    ]);
  });
});
