import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type * as TS from "typescript";
import type { CheckContext, FixableFinding, Rule } from "../../types";
import {
  type DetectorId,
  type Finding,
  LEDGER_KINDS,
  type LedgerKind,
  moduleIdOf,
  reckoningDetectors,
  type TypeScript,
} from "./detectors";

/** The ledger's file name, in the client package beside its package.json. */
export const RECKONING_LEDGER = "reckoning.ledger.json";

/**
 * The sdk calls that hand a model to the prediction engine. Code a model is
 * built from runs inside the engine, so the import closure of each call's
 * file is engine code and no finding.
 */
export const ENGINE_REGISTRATIONS: readonly string[] = [
  "registerPredictionModel",
  "registerPilot",
  "registerFlightSource",
  "registerWaitEnd",
  "registerAeroModel",
  "registerCommsModel",
];

const SDK_MODULE = "mod/sitrep-sdk/src/";

/** A widget's own file, which the engine closure never takes in even when a model module imports it. */
const WIDGET_REGISTRATIONS = new Set(["registerComponent"]);

const TEST_SOURCE =
  /(?:\.(?:test|spec|stories)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|tests|__tests__|testing|__fixtures__|__generated__)\/)/;

export interface ReckoningLedgerEntry {
  readonly detector: DetectorId;
  /** Relative to the client package, POSIX separators. */
  readonly file: string;
  /** The top-level declaration holding the construct, as the finding names it. */
  readonly symbol: string;
  readonly kind: LedgerKind;
  readonly note: string;
}

const DETECTORS: readonly DetectorId[] = ["R1", "R2", "R3", "R4", "R5"];

const keyOf = (e: { detector: string; file: string; symbol: string }) =>
  `${e.detector} ${e.file} ${e.symbol}`;

const slashed = (path: string) => path.replaceAll("\\", "/");

/** The ledger's entries, or the reason it cannot be read. An absent ledger is an empty one. */
export function readReckoningLedger(
  clientDir: string,
): { entries: ReckoningLedgerEntry[] } | { problem: string } {
  const path = join(clientDir, RECKONING_LEDGER);
  if (!existsSync(path)) return { entries: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      problem: `it is not JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("entries" in parsed) ||
    !Array.isArray(parsed.entries)
  ) {
    return { problem: 'it holds no "entries" array' };
  }
  const entries: ReckoningLedgerEntry[] = [];
  for (const raw of parsed.entries) {
    if (typeof raw !== "object" || raw === null) {
      return { problem: "an entry is not an object" };
    }
    const record: Record<string, unknown> = { ...raw };
    const detector = DETECTORS.find((d) => d === record.detector);
    const kind = LEDGER_KINDS.find((k) => k === record.kind);
    const { file, symbol, note } = record;
    if (
      !detector ||
      !kind ||
      typeof file !== "string" ||
      typeof symbol !== "string" ||
      typeof note !== "string" ||
      note.trim() === ""
    ) {
      return {
        problem: `the entry ${JSON.stringify(raw)} needs a detector (${DETECTORS.join(", ")}), a file, a symbol, a kind (${LEDGER_KINDS.join(", ")}) and a note`,
      };
    }
    entries.push({ detector, file, symbol, kind, note });
  }
  return { entries };
}

function calleeName(
  ts: TypeScript,
  checker: TS.TypeChecker,
  call: TS.CallExpression,
): { name: string; module: string } | undefined {
  const callee = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name
    : call.expression;
  let symbol = checker.getSymbolAtLocation(callee);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    symbol = checker.getAliasedSymbol(symbol);
  }
  const declaration = symbol?.declarations?.[0];
  if (!symbol || !declaration) return undefined;
  return {
    name: symbol.name,
    module: moduleIdOf(slashed(declaration.getSourceFile().fileName), ""),
  };
}

function callsAny(
  ts: TypeScript,
  checker: TS.TypeChecker,
  sf: TS.SourceFile,
  names: ReadonlySet<string> | readonly string[],
): boolean {
  const wanted = new Set(names);
  let found = false;
  const visit = (node: TS.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const callee = calleeName(ts, checker, node);
      if (
        callee &&
        wanted.has(callee.name) &&
        callee.module.startsWith(SDK_MODULE)
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** The client's own files an import or re-export in `sf` names. */
function importsOf(
  ts: TypeScript,
  checker: TS.TypeChecker,
  sf: TS.SourceFile,
): TS.SourceFile[] {
  const out: TS.SourceFile[] = [];
  for (const statement of sf.statements) {
    const specifier =
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier
        ? statement.moduleSpecifier
        : undefined;
    if (!specifier) continue;
    const declaration =
      checker.getSymbolAtLocation(specifier)?.valueDeclaration;
    if (declaration && ts.isSourceFile(declaration)) out.push(declaration);
  }
  return out;
}

/**
 * The client's engine code: every file that hands a model to the engine, and
 * every own file those import, transitively. A `.tsx` file or one that
 * registers a widget is never engine code, so a model that imports a widget's
 * helper does not take the widget in with it.
 */
export function engineClosure(
  ts: TypeScript,
  checker: TS.TypeChecker,
  own: readonly TS.SourceFile[],
): Set<string> {
  const ownNames = new Set(own.map((sf) => sf.fileName));
  const isWidget = (sf: TS.SourceFile) =>
    sf.fileName.endsWith(".tsx") ||
    callsAny(ts, checker, sf, WIDGET_REGISTRATIONS);
  const closure = new Set<string>();
  const queue = own.filter(
    (sf) => !isWidget(sf) && callsAny(ts, checker, sf, ENGINE_REGISTRATIONS),
  );
  for (let sf = queue.pop(); sf !== undefined; sf = queue.pop()) {
    if (closure.has(sf.fileName)) continue;
    closure.add(sf.fileName);
    for (const imported of importsOf(ts, checker, sf)) {
      if (!ownNames.has(imported.fileName) || closure.has(imported.fileName)) {
        continue;
      }
      if (!isWidget(imported)) queue.push(imported);
    }
  }
  return closure;
}

/** Every finding in the client's own source outside its engine code, keyed to the client package. */
export function reckoningFindings(
  ts: TypeScript,
  program: TS.Program,
  clientDir: string,
): { findings: Finding[]; read: number; engine: number } {
  const root = slashed(clientDir).replace(/\/$/, "");
  const checker = program.getTypeChecker();
  const own = program
    .getSourceFiles()
    .filter(
      (sf) =>
        !sf.isDeclarationFile &&
        !slashed(sf.fileName).includes("/node_modules/") &&
        slashed(sf.fileName).startsWith(`${root}/`) &&
        !TEST_SOURCE.test(slashed(sf.fileName).slice(root.length + 1)),
    );
  const engine = engineClosure(ts, checker, own);
  const detectors = reckoningDetectors(ts);
  const findings: Finding[] = [];
  for (const sf of own) {
    if (engine.has(sf.fileName)) continue;
    const file = slashed(relative(clientDir, sf.fileName));
    findings.push(
      ...detectors.callFindings(checker, sf, file, root),
      ...detectors.arithmeticFindings(checker, sf, file),
      ...detectors.keplerSolverFindings(sf, file),
      ...detectors.anomalyStepFindings(checker, sf, file),
    );
  }
  return { findings, read: own.length, engine: engine.size };
}

const FIX =
  "Read the value from the prediction engine's run, or move the maths into a model registered with registerPredictionModel. " +
  `While it moves, list it in ${RECKONING_LEDGER} as { "detector", "file", "symbol", "kind": "reckoning", "note" }. ` +
  'A place that only shows the propagation provider\'s answer is listed as "provider", one that reads a value at the instant its data states it as "same-instant", one that solves something nobody has flown as "what-if", and one that moves a clock as "clock".';

/**
 * The rule's verdict: every finding the ledger does not list, once per
 * declaration, and every entry no finding backs any longer.
 */
export function judgeAgainstLedger(
  findings: readonly Finding[],
  entries: readonly ReckoningLedgerEntry[],
  clientDir: string,
): FixableFinding[] {
  const ledgerPath = join(clientDir, RECKONING_LEDGER);
  const listed = new Set(entries.map(keyOf));
  const out: FixableFinding[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    const key = keyOf(finding);
    if (listed.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({
      rule: "reckoning/prediction-only",
      severity: "error",
      file: join(clientDir, finding.file),
      line: finding.line,
      message: `${finding.symbol} ${finding.what} (${finding.detector}). A value carried away from its last observation must come from the prediction engine.`,
      fixable: false,
      fix: FIX,
    });
  }
  const found = new Set(findings.map(keyOf));
  const gone = entries.filter((entry) => !found.has(keyOf(entry)));
  for (const entry of gone) {
    out.push({
      rule: "reckoning/ledger",
      severity: "error",
      file: ledgerPath,
      line: 1,
      message: `${RECKONING_LEDGER} lists ${keyOf(entry)}, which the client no longer does. The ledger only shrinks: delete the entry.`,
      fixable: true,
      fix: `Delete the entry from ${RECKONING_LEDGER}, or run check --fix.`,
      apply: () => {
        const current = readReckoningLedger(clientDir);
        if ("problem" in current) return;
        const keep = current.entries.filter((e) => found.has(keyOf(e)));
        writeFileSync(
          ledgerPath,
          `${JSON.stringify({ entries: keep }, null, 2)}\n`,
        );
      },
    });
  }
  return out;
}

export const reckoningRule: Rule = {
  id: "reckoning/prediction-only",
  group: "reckoning",
  check({ clientDir, scan, ts }: CheckContext): FixableFinding[] {
    if (!ts || !scan.program) return [];
    const ledgerPath = join(clientDir, RECKONING_LEDGER);
    const ledger = readReckoningLedger(clientDir);
    if ("problem" in ledger) {
      return [
        {
          rule: "reckoning/ledger",
          severity: "error",
          file: ledgerPath,
          line: 1,
          message: `${RECKONING_LEDGER} cannot be read: ${ledger.problem}.`,
          fixable: false,
          fix: `Give ${RECKONING_LEDGER} the shape { "entries": [ { "detector", "file", "symbol", "kind", "note" } ] }.`,
        },
      ];
    }
    const { findings } = reckoningFindings(ts, scan.program, clientDir);
    return judgeAgainstLedger(findings, ledger.entries, clientDir);
  },
};

export const reckoningRules: readonly Rule[] = [reckoningRule];
