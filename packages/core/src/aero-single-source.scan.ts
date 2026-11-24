import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * The scan behind `styleguide-aero-single-source.test.ts`: where the stock
 * model's own inputs are read. `stockAero`, a part's `dragCube` and a part's
 * `liftingSurface` describe the game's stock aerodynamics, so reading them
 * anywhere but the stock provider and the adapters that build the parts makes
 * the prediction fly a craft with stock figures whatever model the game flies
 * it with.
 *
 * It parses, so a word in a string or a comment is never a hit.
 */

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** The stock provider and the adapters that turn the game's parts into the model's parts. */
export const ALLOWED = [
  /^packages\/prediction\/src\/aero\/stock(Physics)?\.ts$/,
  /^packages\/prediction\/src\/types\.ts$/,
  /^packages\/core\/src\/planning\/(editorAdapter|flightAdapter)\.ts$/,
  /* Names the stock model as the default and as the answer for "stock", which is its job. */
  /^packages\/prediction\/src\/(aero\/resolve|balance|index)\.ts$/,
];

const READS = new Set(["stockAero", "dragCube", "liftingSurface"]);

export interface AeroRead {
  line: number;
  name: string;
}

/** Every identifier or property read of a stock input in one source text. */
export function stockReadsIn(source: string, file = "planted.ts"): AeroRead[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: AeroRead[] = [];
  const visit = (node: ts.Node): void => {
    const name = ts.isPropertyAccessExpression(node)
      ? node.name
      : ts.isIdentifier(node) && node.text === "stockAero"
        ? node
        : undefined;
    if (name && READS.has(name.text))
      hits.push({
        line: sf.getLineAndCharacterOfPosition(name.getStart(sf)).line + 1,
        name: name.text,
      });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

/** Tracked source files of the packages, outside tests, fixtures and generated output. */
export function enumerate(): string[] {
  const out = execFileSync("git", ["ls-files", "--", "packages"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split("\n")
    .filter(
      (f) =>
        /^packages\/[^/]+\/src\/.*\.tsx?$/.test(f) &&
        !/__generated__|__fixtures__|\.test\.tsx?$|\.scan\.ts$|\/test\//.test(
          f,
        ),
    );
}

/** Reads of a stock input outside the allowed files, by file, for the files that have any. */
export function scanAeroSingleSource(): {
  enumerated: number;
  hits: Map<string, AeroRead[]>;
} {
  const files = enumerate();
  const hits = new Map<string, AeroRead[]>();
  for (const rel of files) {
    if (ALLOWED.some((a) => a.test(rel))) continue;
    const text = readFileSync(join(REPO_ROOT, rel), "utf8");
    if (!/stockAero|dragCube|liftingSurface/.test(text)) continue;
    const found = stockReadsIn(text, rel);
    if (found.length > 0) hits.set(rel, found);
  }
  return { enumerated: files.length, hits };
}
