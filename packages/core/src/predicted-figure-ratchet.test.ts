import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  listSources,
  type SourceFile,
  scanRoot,
} from "./one-home-modelling.scan";
import { scanPredictedFigures } from "./predicted-figure.scan";
import { ratchetRepoRoot } from "./ratchetBaseRef";

/**
 * Ratchet over figures a widget takes from a prediction's events or outcome:
 * each is drawn with `PredictedEvent` or under an unconditional modelled mark,
 * so every predicted figure carries the same triangle. A widget folder that
 * reads them without either fails unless `predicted-figure.debt.json` names
 * it. The list only shrinks: an entry whose finding has gone fails until it
 * is removed with `PREDICTED_FIGURE_UPDATE_ONLY=<substring>`.
 */

const DEBT_FILE = new URL("./predicted-figure.debt.json", import.meta.url);
const debt: Record<string, string> = JSON.parse(
  readFileSync(DEBT_FILE, "utf8"),
);

const found = scanPredictedFigures(listSources(scanRoot(ratchetRepoRoot())));
const keys = new Set(found.map((f) => f.key));

const only = process.env.PREDICTED_FIGURE_UPDATE_ONLY;
if (only) {
  for (const key of Object.keys(debt)) {
    if (key.includes(only) && !keys.has(key)) delete debt[key];
  }
  writeFileSync(DEBT_FILE, `${JSON.stringify(debt, null, 2)}\n`);
}

const reader = (dir: string): SourceFile => ({
  path: `packages/components/src/${dir}/usePlanted.ts`,
  text: "export const next = (run: LiveRun) => run.events?.[0]?.ut;",
});

describe("figures taken from a prediction carry the modelled mark", () => {
  it("is not BLIND: fails on a widget drawing a predicted figure bare or under a conditional mark", () => {
    const planted: SourceFile[] = [
      reader("PlantedBare"),
      {
        path: "packages/components/src/PlantedBare/index.tsx",
        text: "export const View = ({ t }) => <span>in {t}</span>;",
      },
      reader("PlantedSometimes"),
      {
        path: "packages/components/src/PlantedSometimes/index.tsx",
        text: 'export const View = ({ held, t }) => held ? (<HeldFigure kind="modelled" caption="x">{t}</HeldFigure>) : t;',
      },
    ];
    expect(scanPredictedFigures(planted).map((f) => f.key)).toEqual([
      "packages/components/src/PlantedBare",
      "packages/components/src/PlantedSometimes",
    ]);
  });

  it("passes a widget drawing the field or an unconditional modelled mark", () => {
    const planted: SourceFile[] = [
      reader("PlantedField"),
      {
        path: "packages/components/src/PlantedField/index.tsx",
        text: 'export const View = ({ t }) => <PredictedEvent label="Overheating risk" subject="Pod" in={t} />;',
      },
      reader("PlantedMark"),
      {
        path: "packages/components/src/PlantedMark/index.tsx",
        text: 'export const View = ({ t }) => <HeldFigure kind="modelled" caption="predicted">{t}</HeldFigure>;',
      },
    ];
    expect(scanPredictedFigures(planted)).toEqual([]);
  });

  it("has a one-line reason on every entry", () => {
    const unexplained = Object.entries(debt)
      .filter(([, note]) => !note.trim() || note.includes("\n"))
      .map(([key]) => key);
    expect(unexplained).toEqual([]);
  });

  it("finds nothing the debt list does not name", () => {
    const added = found
      .filter((f) => !(f.key in debt))
      .map((f) => `${f.where}: ${f.detail}`);
    expect(
      added,
      "Draw the figure with PredictedEvent from @ksp-gonogo/ui-kit, or under a modelled mark that is always there",
    ).toEqual([]);
  });

  it("names nothing that has gone", () => {
    const gone = Object.keys(debt).filter((key) => !keys.has(key));
    expect(
      gone,
      "Remove each with PREDICTED_FIGURE_UPDATE_ONLY=<substring> on this test",
    ).toEqual([]);
  });
});
