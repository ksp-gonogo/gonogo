import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";
import {
  arithmeticFindings,
  callFindings,
  type DetectorId,
  type Finding,
  type ForwardPrimitive,
  keplerSolverFindings,
  unlistedForwardExports,
} from "../../uplink-tools/src/check/rules/reckoning/detectors";
import { unknownCastScanRoots } from "./unknown-cast.scan";

/**
 * The scan behind `prediction-only.test.ts`: every value carried away from its
 * last observation comes from the prediction engine. Each finding is keyed
 * `(detector, file, symbol)` and must sit in `prediction-only.ledger.json`,
 * which only shrinks.
 *
 * Excluded from `tsconfig.build.json` with the other scans: this reaches for
 * `typescript`, which does not belong in core's published dist.
 */

export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** The engine and the one adapter that turns its runs into Topic values. Nothing in them is a finding. */
export const ENGINE_ROOTS: readonly string[] = [
  "packages/prediction/",
  "packages/core/src/liveRun/",
  "packages/core/src/planning/",
  "mod/sitrep-sdk/src/spine/live-run-reckoners.ts",
];

/** Files that are the registration mechanism itself rather than a use of it, each with the reason. */
export const MECHANISM: Readonly<Record<string, string>> = {
  "mod/sitrep-sdk/src/spine/uplink-clients.ts":
    "The handle's registerReckoner forwards an Uplink's own call, and that call is the finding",
};

const C = "packages/components/src";

/**
 * This tree's own forward helpers, added to the shared list so that every
 * caller of one is a finding. Each goes when the model it belongs to does.
 */
export const LOCAL_PRIMITIVES: readonly ForwardPrimitive[] = [
  { name: "predictGroundTrack", module: "packages/core/src/calc/trajectory" },
  { name: "solveKepler", module: "packages/core/src/calc/trajectory" },
  {
    name: "useLastKnownTrajectory",
    module: `${C}/shared/useLastKnownTrajectory`,
  },
  { name: "carryForward", module: `${C}/shared/dockAngles` },
  { name: "timeToPeriapsis", module: `${C}/Rendezvous/geometry/encounter` },
  { name: "trueAnomalyAt", module: `${C}/Rendezvous/geometry/encounter` },
  { name: "craftOnPatch", module: `${C}/Rendezvous/geometry/encounter` },
  {
    name: "recordedFlownCraft",
    module: `${C}/TrackingStation/recordedFlownCraft`,
  },
  { name: "useBodyRotation", module: `${C}/TrackingStation/useBodyRotation` },
  { name: "carriedAltitude", module: `${C}/LandingStatus/CarriedAltitude` },
  { name: "predictionOnRail", module: `${C}/LandingStatus/CarriedAltitude` },
  { name: "groundSpread", module: `${C}/GroundTrack/modelledSpread` },
  {
    name: "useModelledPosition",
    module: `${C}/GroundTrack/useModelledPosition`,
  },
  { name: "lerpFieldValue", module: "mod/sitrep-sdk/src/spine/timeline-store" },
  { name: "lerpPayload", module: "mod/sitrep-sdk/src/spine/timeline-store" },
  {
    name: "interpolateCaptureUt",
    module: "mod/sitrep-sdk/src/media/capture-clock",
  },
  { name: "modeCursorUt", module: "mod/sitrep-sdk/src/spine/mode-view" },
  { name: "positionOf", module: "mod/sitrep-sdk/src/spine/mode-view" },
];

/** Test code, stand-ins, fixtures and emitted files are not the app reckoning. */
const OUTSIDE =
  /(\.test\.tsx?$|\.test-d\.tsx?$|\.stories\.tsx?$|\.probe\.tsx?$|\.scan\.ts$|\.debt\.ts$|\/test\/|\/testing\/|__fixtures__|__generated__|\/dist\/|\.d\.ts$|\/scripts\/|^packages\/(test-utils|storybook)\/)/;

/**
 * What a ledger entry is. `reckoning` is a value carried outside the engine,
 * removed by the subtask it names. `what-if` solves something nobody has
 * flown and is listed so a new one shows. `clock` moves a clock rather than a
 * game value and stays.
 */
export type LedgerKind = "reckoning" | "what-if" | "clock";

/** The kinds a ledger entry may take. A kind is added here and nowhere else. */
export const LEDGER_KINDS: readonly LedgerKind[] = [
  "reckoning",
  "what-if",
  "clock",
];

export interface LedgerEntry {
  readonly detector: DetectorId;
  readonly file: string;
  readonly symbol: string;
  readonly kind: LedgerKind;
  /** The audit row the entry belongs to. */
  readonly row: string;
  /** The subtask that removes it, or `none`. */
  readonly subtask: string;
  readonly note: string;
  /** Set while the entry's kind waits on a question it cannot settle itself. */
  readonly pending?: string;
}

export interface Ledger {
  readonly entries: readonly LedgerEntry[];
}

export const LEDGER_PATH = join(
  import.meta.dirname,
  "prediction-only.ledger.json",
);

const DETECTORS: readonly DetectorId[] = ["R1", "R2", "R3", "R4", "R5"];

function text(record: Record<string, unknown>, field: string): string {
  const v = record[field];
  if (typeof v !== "string") {
    throw new Error(
      `[prediction-only] a ledger entry has no string "${field}"`,
    );
  }
  return v;
}

/** The ledger, with every entry's fields checked as it is read. */
export function readLedger(path = LEDGER_PATH): Ledger {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("entries" in parsed) ||
    !Array.isArray(parsed.entries)
  ) {
    throw new Error("[prediction-only] the ledger holds no entries array");
  }
  return {
    entries: parsed.entries.map((raw: unknown): LedgerEntry => {
      if (typeof raw !== "object" || raw === null) {
        throw new Error("[prediction-only] a ledger entry is not an object");
      }
      const record: Record<string, unknown> = { ...raw };
      const detector = DETECTORS.find((d) => d === record.detector);
      const kind = LEDGER_KINDS.find((k) => k === record.kind);
      if (!detector || !kind) {
        throw new Error(
          `[prediction-only] a ledger entry names an unknown detector or kind: ${JSON.stringify(raw)}`,
        );
      }
      const pending =
        typeof record.pending === "string" ? record.pending : undefined;
      return {
        detector,
        file: text(record, "file"),
        symbol: text(record, "symbol"),
        kind,
        row: text(record, "row"),
        subtask: text(record, "subtask"),
        note: text(record, "note"),
        ...(pending === undefined ? {} : { pending }),
      };
    }),
  };
}

export function keyOf(f: {
  detector: string;
  file: string;
  symbol: string;
}): string {
  return `${f.detector} ${f.file} ${f.symbol}`;
}

export interface RootScan {
  readonly root: string;
  readonly files: string[];
  /** Calls whose callee the checker resolved to a declaration. */
  readonly resolvedCalls: number;
  readonly findings: Finding[];
  /** Engine or sdk exports named as forward and on neither list. */
  readonly unlisted: string[];
}

function inEngine(file: string): boolean {
  return ENGINE_ROOTS.some((root) =>
    root.endsWith("/") ? file.startsWith(root) : file === root,
  );
}

function countResolvedCalls(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
): number {
  let n = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      checker.getResolvedSignature(node)?.declaration
    ) {
      n++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return n;
}

/** Run every static detector over one program's own files under `root`. */
export function scanProgram(
  program: ts.Program,
  root: string,
  repoRoot = REPO_ROOT,
): RootScan {
  const checker = program.getTypeChecker();
  const prefix = `${join(repoRoot, root)}/`;
  const scan: RootScan = {
    root,
    files: [],
    resolvedCalls: 0,
    findings: [],
    unlisted: [],
  };
  let resolvedCalls = 0;
  for (const sf of program.getSourceFiles()) {
    if (!sf.fileName.startsWith(prefix) || sf.isDeclarationFile) continue;
    const file = sf.fileName.slice(repoRoot.length + 1);
    if (file.includes("/node_modules/") || OUTSIDE.test(file)) continue;
    scan.files.push(file);
    if (
      file.startsWith("packages/prediction/src/") ||
      file.startsWith("mod/sitrep-sdk/src/")
    ) {
      scan.unlisted.push(...unlistedForwardExports(checker, sf, repoRoot));
    }
    if (inEngine(file) || file in MECHANISM) continue;
    resolvedCalls += countResolvedCalls(checker, sf);
    scan.findings.push(
      ...callFindings(checker, sf, file, repoRoot, LOCAL_PRIMITIVES),
      ...arithmeticFindings(checker, sf, file),
      ...keplerSolverFindings(sf, file),
    );
  }
  return { ...scan, resolvedCalls };
}

/** One root's program, built from its own `tsconfig.json`. */
export function scanRoot(root: string, repoRoot = REPO_ROOT): RootScan {
  const configPath = join(repoRoot, root, "tsconfig.json");
  const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {},
  } as ts.ParseConfigFileHost);
  if (!parsed) {
    throw new Error(
      `[prediction-only] ${root}/tsconfig.json would not parse, so nothing in it was scanned.`,
    );
  }
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true },
  });
  return scanProgram(program, root, repoRoot);
}

export function scanRoots(
  roots: readonly string[] = unknownCastScanRoots(REPO_ROOT),
): RootScan[] {
  return roots.map((root) => scanRoot(root));
}

/**
 * A program over the real tree plus one file held in memory, so a planted
 * violation resolves its imports against the real modules and nothing is
 * written to disk.
 */
function plantedProgram(
  abs: string,
  source: string,
): { program: ts.Program; sf: ts.SourceFile | undefined } {
  const options: ts.CompilerOptions = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  const exists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => (name === abs ? source : read(name));
  host.fileExists = (name) => name === abs || exists(name);
  host.getSourceFile = (name, language, onError, create) =>
    name === abs
      ? ts.createSourceFile(name, source, language, true)
      : getSourceFile(name, language, onError, create);
  const program = ts.createProgram({ rootNames: [abs], options, host });
  return { program, sf: program.getSourceFile(abs) };
}

/** Run the static detectors over one planted file, with the real tree behind it. */
export function scanPlanted(
  file: string,
  source: string,
  repoRoot = REPO_ROOT,
): RootScan {
  const { program } = plantedProgram(join(repoRoot, file), source);
  return scanProgram(program, dirname(file), repoRoot);
}

/** Every named import in a planted file the checker could not resolve to a declaration. */
export function unresolvedImports(
  file: string,
  source: string,
  repoRoot = REPO_ROOT,
): string[] {
  const { program, sf } = plantedProgram(join(repoRoot, file), source);
  if (!sf) return ["<the planted file itself>"];
  const checker = program.getTypeChecker();
  const missing: string[] = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const symbol = checker.getSymbolAtLocation(element.name);
      const target =
        symbol && symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      if (
        !target?.declarations?.length ||
        target.flags & ts.SymbolFlags.Alias
      ) {
        missing.push((element.propertyName ?? element.name).text);
      }
    }
  }
  return missing;
}

/**
 * Whether `module` still declares `name` at its top level, and whether it
 * exports it. `undefined` when the module or the name is gone.
 */
export function declarationOf(
  module: string,
  name: string,
  repoRoot = REPO_ROOT,
): { exported: boolean } | undefined {
  const path = [".ts", ".tsx", "/index.ts"]
    .map((ext) => join(repoRoot, `${module}${ext}`))
    .find((candidate) => existsSync(candidate));
  if (!path) return undefined;
  const sf = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of sf.statements) {
    const exported =
      ts.canHaveModifiers(statement) &&
      (ts.getModifiers(statement) ?? []).some(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword,
      );
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name?.text === name
    ) {
      return { exported };
    }
    if (
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        (d) => ts.isIdentifier(d.name) && d.name.text === name,
      )
    ) {
      return { exported };
    }
  }
  return undefined;
}

/** Findings not in the ledger, and ledger entries no finding backs. */
export function gradeAgainstLedger(
  findings: readonly Finding[],
  ledger: Ledger,
): { added: Finding[]; gone: LedgerEntry[] } {
  const keys = new Set(ledger.entries.map(keyOf));
  const found = new Set(findings.map(keyOf));
  return {
    added: findings.filter((f) => !keys.has(keyOf(f))),
    gone: ledger.entries.filter((e) => !found.has(keyOf(e))),
  };
}

/** The failure message for a grading against the ledger, or `null` when it is clean. */
export function verdict(
  findings: readonly Finding[],
  ledger: Ledger,
): string | null {
  const { added, gone } = gradeAgainstLedger(findings, ledger);
  if (added.length === 0 && gone.length === 0) return null;
  const lines: string[] = [];
  if (added.length > 0) {
    lines.push(
      "A value carried forward outside the prediction engine. Read it from the engine's run instead; the ledger only shrinks:",
    );
    const byKey = new Map<string, Finding[]>();
    for (const f of added)
      byKey.set(keyOf(f), [...(byKey.get(keyOf(f)) ?? []), f]);
    for (const group of byKey.values()) {
      const f = group[0];
      lines.push(
        `  ${f.detector} ${f.file}:${group.map((g) => g.line).join(",")} ${f.symbol}: ${[...new Set(group.map((g) => g.what))].join("; ")}`,
      );
    }
  }
  if (gone.length > 0) {
    lines.push(
      "Ledger entries whose finding is gone. Delete them from prediction-only.ledger.json:",
    );
    for (const e of gone) lines.push(`  ${e.row} ${keyOf(e)}`);
  }
  return lines.join("\n");
}
