import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { styleguideScanRoots } from "./styleguideScanRoots";

/**
 * Three checks on how a quantity reaches the operator in a widget's source,
 * for the ways the hand-typed-unit scan cannot see (see
 * `styleguide-unit-adoption.test.ts`, which only matches a unit symbol written
 * as a literal straight after a `${...}`).
 *
 * 1. Text that reads a unit variable into a string, such as
 *    `${label} (${input.unit})`: the symbol is a variable, so the literal
 *    scan never saw it.
 * 2. A `TextField` or `<input>` whose props mention a unit: a value with a
 *    unit is typed through `UnitInput`.
 * 3. Card text that puts a number straight after a short capital label,
 *    such as `UT ${Math.round(ut)}`: a raw number of seconds that reads as a
 *    value with no unit.
 *
 * Each has a debt list keyed by file with a count, which may not grow, and a
 * file below its entry fails so the entry is lowered. A new entry is a
 * regression: convert the site to `<Unit>`, `writeQuantity` or `UnitInput`.
 */

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: dirname(fileURLToPath(import.meta.url)),
  encoding: "utf8",
}).trim();

/** A line that reads a variable named `unit`, whole, into a template string: the unit is the text, not an argument to a writer. */
const UNIT_IN_TEXT = /\$\{\s*[\w.?!]*\bunit\b\s*(\?\?[^}]*)?\}/;
/** A short capital label, a space, then a raw rounded or fixed number. */
const LABEL_THEN_NUMBER = /\b[A-Z]{2,4} \$\{\s*(Math\.\w+\(|[\w.]+\.toFixed\()/;
/** A text or number field's opening tag. */
const FIELD_TAG = /<(TextField|input)\b[^>]*?\/?>/gs;

/**
 * Files whose own job is to write units, so reading a `unit` into text is the
 * point: the kit's unit layer and its refusal sentences, which the unit
 * scans already treat as the implementation.
 */
const IMPLEMENTS_UNITS: readonly string[] = [
  "ui-kit/src/units.ts",
  "ui-kit/src/UnitInput.tsx",
  "ui-kit/src/CommandDelay/commandRefusalSentence.ts",
  "core/src/published-review-aid.scan.ts",
  "uplink-tools/src/page-check.ts",
  "uplink-tools/src/render/wire.ts",
  "app/src/uplinks/StationUplinkLoader.tsx",
];

/** `unit` as a plain number of pixels in an SVG dash pattern, not a unit of measure. */
const NOT_A_QUANTITY = /strokeDasharray=/;

interface Hit {
  file: string;
  line: number;
  source: string;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!["node_modules", "dist", "build", "coverage"].includes(entry))
        sourceFiles(full, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry) && !/\.(test|spec)\./.test(entry))
      out.push(full);
  }
  return out;
}

/** The three checks on one file's text. */
function findUnitInputBreaches(
  file: string,
  text: string,
): { text: Hit[]; field: Hit[]; label: Hit[] } {
  const lines = text.split("\n");
  const hit = (i: number): Hit => ({
    file,
    line: i + 1,
    source: lines[i].trim(),
  });
  const found = { text: [] as Hit[], field: [] as Hit[], label: [] as Hit[] };
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    if (
      UNIT_IN_TEXT.test(line) &&
      !NOT_A_QUANTITY.test(line) &&
      !IMPLEMENTS_UNITS.some((f) => file.endsWith(f))
    )
      found.text.push(hit(i));
    if (LABEL_THEN_NUMBER.test(line)) found.label.push(hit(i));
  });
  for (const m of text.matchAll(FIELD_TAG)) {
    if (!/\bunit\b/.test(m[0])) continue;
    const at = text.slice(0, m.index).split("\n").length - 1;
    found.field.push(hit(at));
  }
  return found;
}

/**
 * Existing sites the checks found when they were added, each a place that
 * builds a unit into text by hand. Shrink-only: convert the site and lower or
 * remove its entry.
 */
const TEXT_DEBT: Record<string, number> = {};
const FIELD_DEBT: Record<string, number> = {};
const LABEL_DEBT: Record<string, number> = {};

function ratchet(
  found: Hit[],
  debt: Record<string, number>,
  what: string,
): void {
  const counts: Record<string, number> = {};
  for (const h of found) counts[h.file] = (counts[h.file] ?? 0) + 1;
  const grown = found.filter(
    (h) => (counts[h.file] ?? 0) > (debt[h.file] ?? 0),
  );
  expect(
    grown.map((h) => `${h.file}:${h.line}  ${h.source}`),
    `${what}: convert the site, or it is a new hand-built unit`,
  ).toEqual([]);
  const stale = Object.keys(debt).filter((f) => (counts[f] ?? 0) < debt[f]);
  expect(stale, `${what}: below its entry, lower or remove it`).toEqual([]);
}

describe("design-system: a quantity is typed and read through the unit layer", () => {
  const all = styleguideScanRoots(root).flatMap((rel) =>
    sourceFiles(join(root, rel)).map((full) => ({
      file: relative(root, full).split("\\").join("/"),
      text: readFileSync(full, "utf8"),
    })),
  );
  const found = all.map(({ file, text }) => findUnitInputBreaches(file, text));

  it("scans a real tree", () => {
    expect(all.length).toBeGreaterThan(500);
  });

  it("builds no text from a unit variable", () => {
    ratchet(
      found.flatMap((f) => f.text),
      TEXT_DEBT,
      "unit read into text",
    );
  });

  it("types no value with a unit in a text field", () => {
    ratchet(
      found.flatMap((f) => f.field),
      FIELD_DEBT,
      "unit in a text field",
    );
  });

  it("writes no number straight after a short label", () => {
    ratchet(
      found.flatMap((f) => f.label),
      LABEL_DEBT,
      "number after a label",
    );
  });

  it("sees a planted breach of each kind", () => {
    const planted = findUnitInputBreaches(
      "x.tsx",
      [
        `const a = \`$\{label} ($\{input.unit})\`;`,
        'const b = <TextField label="Time" unit="s" />;',
        `const c = \`UT $\{Math.round(ut)}\`;`,
      ].join("\n"),
    );
    expect(planted.text).toHaveLength(1);
    expect(planted.field).toHaveLength(1);
    expect(planted.label).toHaveLength(1);
  });
});
