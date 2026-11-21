import {
  type Finding,
  importedNames,
  lineOf,
  type SourceFile,
  stripComments,
} from "./one-home-modelling.scan";

interface ConstantSpec {
  readonly id: string;
  readonly name: string;
  readonly pattern: RegExp;
  /** Files allowed to carry the literal, or none when no home exists yet. */
  readonly homes: readonly string[];
}

const TEN_POW_MINUS_11 = String.raw`(?:e\s*-\s*0?11|\s*\*\s*10\s*\*\*\s*-\s*11|\s*\*\s*Math\.pow\(\s*10\s*,\s*-\s*11\s*\))`;

const CONSTANTS: readonly ConstantSpec[] = [
  {
    id: "g0",
    name: "standard gravity 9.80665",
    pattern: /(?<![\d.])9\.80665\d*(?![\d.])/g,
    homes: ["mod/sitrep-sdk/src/unit-system/definitions.ts"],
  },
  {
    id: "p0",
    name: "sea-level pressure 101.325 / 101325",
    pattern: /(?<![\d.])(?:101\.325\d*|101_?325(?:\.0+)?)(?![\d.])/g,
    homes: [],
  },
  {
    id: "G",
    name: "gravitational constant 6.674e-11",
    pattern: new RegExp(`(?<![\\d.])6\\.67\\d*${TEN_POW_MINUS_11}`, "gi"),
    homes: [],
  },
  {
    id: "R-air",
    name: "specific gas constant of air 287.05x",
    pattern: /(?<![\d.])287\.0\d*(?![\d.])/g,
    homes: [],
  },
  {
    id: "R-universal",
    name: "universal gas constant 8.314x",
    pattern: /(?<![\d.])(?:8\.314\d*|8314\.\d+)(?![\d.])/g,
    homes: [],
  },
];

export function scanConstants(sources: readonly SourceFile[]): Finding[] {
  const out: Finding[] = [];
  for (const file of sources) {
    const code = stripComments(file.text);
    for (const spec of CONSTANTS) {
      if (spec.homes.includes(file.path)) continue;
      for (const m of code.matchAll(spec.pattern)) {
        out.push({
          key: `${file.path}#${spec.id}`,
          where: `${file.path}:${lineOf(code, m.index ?? 0)}`,
          detail: `${spec.name} as the literal ${m[0]}`,
        });
      }
    }
  }
  return out;
}

export const HOMES: readonly RegExp[] = [
  /^mod\/sitrep-sdk\/src\/spine\//,
  /^mod\/sitrep-sdk\/src\/maths\//,
  /^mod\/sitrep-sdk\/src\/unit-system\//,
  /^packages\/core\/src\/calc\//,
  /^packages\/prediction\/src\/bodyTransfer\.ts$/,
  /^packages\/prediction\/src\/lambert\.ts$/,
  /^packages\/prediction\/src\/solveLanding\.ts$/,
];

const NAME_PATTERNS: readonly RegExp[] = [
  /kepler/i,
  /(true|mean|eccentric|hyperbolic)anomaly/i,
  /(true|mean|ecc|eccentric)to(true|mean|ecc|eccentric)/i,
  /orbit(al)?elements|elementsfrom|stateto(elements|orbit)|(cartesian|state)toelements|elementsto/i,
  /vis_?viva|orbitalspeed|circularspeed|escapespeed|escapevelocity|speedat(radius|altitude)/i,
  /(surface|local)?gravity(at|accel|from)|gravityacceleration|gravaccel|gravitationalacceleration/i,
  /(air|atmosphere|atmospheric|static|ambient)pressure|pressureat|barometric|pressurealt/i,
  /delta_?v|\bdv(from|at|for)|tsiolkovsky|rocketequation|burnduration/i,
  /orbitalperiod|periodfrom|semimajoraxis|apsides|periapsis(from|at)/i,
];

const NOT_A_COMPUTATION =
  /^(use|format|render|describe|label|is|has|on|set|with)[A-Z_]|Component$/;

const DEFINITION =
  /(?:function\s*\*?\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>))/g;

const INLINE_FORMULAS: readonly {
  readonly label: string;
  readonly pattern: RegExp;
}[] = [
  {
    label: "sqrt over mu",
    pattern: /Math\.sqrt\([^;\n]*\b(?:mu|gravParameter|mu[A-Z]\w*)\b/,
  },
  {
    label: "log with standard gravity",
    pattern:
      /Math\.log\([^\n]*\b(?:STANDARD_GRAVITY|g0|G0)\b|\b(?:STANDARD_GRAVITY|g0|G0)\b[^\n]*Math\.log\(/,
  },
];

const CONSTANT_LITERAL =
  /(?<![\d.])(?:9\.80665|101\.325|101_?325|6\.67\d*e-?11|287\.0\d*|8\.314\d*)(?![\d.])/i;

function isHome(path: string): boolean {
  return HOMES.some((re) => re.test(path));
}

export function scanFlightMaths(sources: readonly SourceFile[]): Finding[] {
  const out: Finding[] = [];
  for (const file of sources) {
    if (isHome(file.path)) continue;
    const code = stripComments(file.text);
    const signals: string[] = [];

    const names = new Set<string>();
    for (const m of code.matchAll(DEFINITION)) {
      const name = m[1] ?? m[2];
      if (!name || NOT_A_COMPUTATION.test(name)) continue;
      if (NAME_PATTERNS.some((re) => re.test(name))) names.add(name);
    }
    if (names.size > 0) signals.push(`defines ${[...names].join(", ")}`);

    for (const f of INLINE_FORMULAS) {
      if (f.pattern.test(code)) signals.push(`inline: ${f.label}`);
    }
    if (CONSTANT_LITERAL.test(code)) signals.push("physical-constant literal");
    if (signals.length === 0) continue;

    const importsHome =
      /from\s+["'](?:@ksp-gonogo\/sitrep-sdk[^"']*|[^"']*\/calc\/[^"']*)["']/.test(
        file.text,
      );
    out.push({
      key: file.path,
      where: file.path,
      detail: `${signals.join("; ")} (${importsHome ? "imports the sdk or calc" : "imports no home"})`,
    });
  }
  return out;
}

const PRODUCER_PATH =
  /(Feeder|predictedFrames|editorAdapter|Synthetic|fixtureBuilders|stream-fixture|stub-transport)/;

/** The store and client are the pipeline the producers write into, not producers. */
const PIPELINE = new Set([
  "mod/sitrep-sdk/src/spine/client.ts",
  "mod/sitrep-sdk/src/spine/timeline-store.ts",
]);

const LOOSE: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "Partial<...>", pattern: /\bPartial</ },
  { label: "as unknown as", pattern: /\bas\s+unknown\s+as\b/ },
  { label: "as any / : any", pattern: /\bas\s+any\b|:\s*any\b/ },
  {
    label: "Record<string, unknown>",
    pattern: /Record<\s*string\s*,\s*unknown\s*>/,
  },
  {
    label: "`as Name` cast",
    pattern: /\bas\s+(?!const\b|unknown\b|any\b)[A-Z]\w*/,
  },
];

function producerSignals(path: string, code: string): string[] {
  const out: string[] = [];
  if (/\btype:\s*"stream-data"(?!\s*\|)/.test(code))
    out.push("builds a stream-data frame");
  if (/\.ingest\s*(?:<[^>]*>)?\s*\(/.test(code)) out.push("calls store.ingest");
  if (PRODUCER_PATH.test(path)) out.push("producer-named path");
  return out;
}

export function scanTopicValues(
  sources: readonly SourceFile[],
  contract: ReadonlySet<string>,
): Finding[] {
  const out: Finding[] = [];
  for (const file of sources) {
    if (PIPELINE.has(file.path)) continue;
    const code = stripComments(file.text);
    const signals = producerSignals(file.path, code);
    if (signals.length === 0) continue;
    const problems: string[] = [];
    const imported = importedNames(code);
    if (![...imported].some((n) => contract.has(n))) {
      problems.push("imports no contract type");
    }
    for (const loose of LOOSE) {
      if (loose.pattern.test(code)) problems.push(loose.label);
    }
    if (problems.length === 0) continue;
    out.push({
      key: file.path,
      where: file.path,
      detail: `[${signals.join(", ")}] ${problems.join(", ")}`,
    });
  }
  return out;
}
