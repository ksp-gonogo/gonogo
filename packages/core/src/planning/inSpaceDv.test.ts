import type { VesselFlightModel, VesselParts } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { editorReadings } from "./editorFixture";
import { inSpaceDv } from "./inSpaceDv";
import { withPlainJets, withRapiers } from "./jetFixture";

const editor = editorReadings();
const meta = { source: "vessel:pad" };
const parts: VesselParts = { parts: editor.parts.parts, meta };
const model: VesselFlightModel = {
  rootPartId: editor.physics.rootPartId,
  aerodynamics: "stock",
  parts: editor.physics.parts,
  bodyName: "Kerbin",
  atmosphere: editor.launch.atmosphere,
  meta,
};
/* The stage a craft whole on the pad is at, one above its first to fire */
const stage =
  Math.max(...editor.parts.parts.map((p) => p.inverseStage ?? 0)) + 1;

describe("the Δv in space of a flying craft, read off the wire", () => {
  it("counts an engine breathing air in the mode it has in space", () => {
    const dv = inSpaceDv(parts, withRapiers(model, "jet"), stage);
    expect(Number(dv)).toBeGreaterThan(0);
  });

  it("leaves the game's figure to stand for a craft it already counts in space", () => {
    for (const craft of [
      model,
      withRapiers(model, "closed"),
      withRapiers(model, "jet", false),
      withPlainJets(model),
    ])
      expect(inSpaceDv(parts, craft, stage)).toBeUndefined();
  });

  it("answers nothing while the two readings list different parts", () => {
    const craft = withRapiers(model, "jet");
    const short = { ...craft, parts: craft.parts.slice(1) };
    expect(inSpaceDv(parts, short, stage)).toBeUndefined();
  });
});
