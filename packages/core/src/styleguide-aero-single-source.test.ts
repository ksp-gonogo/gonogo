// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  ALLOWED,
  scanAeroSingleSource,
  stockReadsIn,
} from "./aero-single-source.scan";
import { ratchetRepoRoot } from "./ratchetBaseRef";

/**
 * Stock aerodynamics is read in one place. Exactly one aero model flies a
 * craft, so the stock model's inputs (`stockAero`, `dragCube`,
 * `liftingSurface`) are read only by the stock provider and the adapters that
 * build the parts.
 *
 * `DEBT` is shrink-only: each entry is a read that predates the rule, with the
 * count it may not exceed. A count that falls fails until the entry is
 * lowered, so the list only ever gets shorter.
 */
const DEBT: Readonly<Record<string, number>> = {
  /* The gaps a stock craft carries: control surfaces that turn for pitch only, and parts with no drag figures. They move into the stock provider when it reports its own gaps. */
  "packages/prediction/src/predict.ts": 3,
};

const RESULT = scanAeroSingleSource();

describe("stock aerodynamics is read in one place", () => {
  it("actually scanned the packages", () => {
    console.info(
      `[aero-single-source] root ${ratchetRepoRoot()}, listed ${RESULT.enumerated} files, ${RESULT.hits.size} with reads outside the stock provider`,
    );
    expect(RESULT.enumerated).toBeGreaterThanOrEqual(1500);
    expect(ALLOWED.length).toBeGreaterThan(0);
  });

  it("sees a planted read of each stock input, and not one in a string or a comment", () => {
    const planted = [
      'import { stockAero } from "./aero/stock";',
      "const a = part.dragCube;",
      "const b = craft.parts[0].liftingSurface?.controlRange;",
      "// part.dragCube, in a comment",
      'const c = "stockAero.liftingSurface";',
    ].join("\n");
    expect(stockReadsIn(planted).map((h) => h.name)).toEqual([
      "stockAero",
      "dragCube",
      "liftingSurface",
    ]);
    expect(
      stockReadsIn("export const x = stockAero;").map((h) => h.name),
    ).toEqual(["stockAero"]);
  });

  it("finds no read outside the stock provider beyond the debt", () => {
    const over: string[] = [];
    for (const [file, hits] of RESULT.hits) {
      const allowed = DEBT[file] ?? 0;
      if (hits.length > allowed)
        over.push(
          `${file}: ${hits.length} reads, ${allowed} allowed (lines ${hits.map((h) => h.line).join(", ")})`,
        );
    }
    expect(over).toEqual([]);
  });

  it("holds no debt entry that has been paid", () => {
    const paid = Object.entries(DEBT).filter(
      ([file, count]) => (RESULT.hits.get(file)?.length ?? 0) < count,
    );
    expect(paid.map(([file]) => file)).toEqual([]);
  });
});
