import { describe, expect, it } from "vitest";
import { inSpaceDv, inSpaceStageDv } from "./inSpaceDv";
import { LiveCraft } from "./liveCraft";
import { recordedCraft } from "./test/fixtures";
import { RAPIER_JET, RAPIER_ROCKET, withRapier } from "./test/rapier";
import type { PartEngine, PredictionCraft } from "./types";

const base = () => recordedCraft().craft;
/** The stage a craft is on before it has fired one. */
const unfired = (craft: PredictionCraft) =>
  Math.max(...craft.parts.map((p) => p.stage)) + 1;

/** `craft` with `engine` in place of each of its engines. */
const refit = (
  craft: PredictionCraft,
  engine: PartEngine,
  otherMode?: PartEngine,
): PredictionCraft => ({
  ...craft,
  parts: craft.parts.map((p) =>
    p.engine ? { ...p, engine, ...(otherMode ? { otherMode } : {}) } : p,
  ),
});

const vacuum = (craft: PredictionCraft) =>
  new LiveCraft(craft).remainingDv(0).reduce((sum, row) => sum + row.dvVac, 0);

describe("the Δv in space of a craft whose engines change mode by themselves", () => {
  it("counts an engine breathing air in the mode it has in space", () => {
    const craft = withRapier(base());
    const onRockets = vacuum(refit(base(), RAPIER_ROCKET));
    expect(onRockets).toBeGreaterThan(0);
    expect(inSpaceDv(craft, unfired(craft))).toBeCloseTo(onRockets, 6);
  });

  it("counts it stage by stage, under the craft's own stage numbers", () => {
    const craft = withRapier(base());
    const rows = new LiveCraft(refit(base(), RAPIER_ROCKET)).remainingDv(0);
    const stages = inSpaceStageDv(craft, unfired(craft));
    expect([...(stages?.keys() ?? [])]).toEqual(rows.map((r) => r.stage));
    for (const row of rows)
      expect(stages?.get(row.stage)).toBeCloseTo(row.dvVac, 6);
    expect(inSpaceStageDv(base(), unfired(base()))).toBeUndefined();
  });

  it("is silent on a craft with no engine that would change", () => {
    for (const craft of [
      base(),
      refit(base(), RAPIER_JET),
      refit(base(), RAPIER_ROCKET, RAPIER_JET),
      withRapier(base(), false),
    ])
      expect(inSpaceDv(craft, unfired(craft))).toBeUndefined();
  });
});
