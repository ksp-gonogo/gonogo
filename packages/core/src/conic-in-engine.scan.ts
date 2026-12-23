import { join } from "node:path";
import ts from "typescript";
import type { AllowedConic } from "./conic-in-engine.allowed";

/**
 * The scan behind `conic-in-engine.test.ts`: where the prediction engine works
 * a two-body orbit out for itself. A game that integrates its paths answers
 * differently, so a state, a time or a turn ahead comes from the propagation
 * provider, and each use left here is listed with the reason it may stay.
 *
 * A request to the provider for its analytic answer is the provider's answer
 * and is no finding.
 *
 * Excluded from `tsconfig.build.json` with the other scans: this reaches for
 * `typescript`, which does not belong in core's published dist.
 */

export const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** The packages whose programs hold the engine, by the folder of their `tsconfig.json`. */
const PROGRAMS: readonly string[] = [
  "packages/prediction",
  "packages/core",
  "mod/sitrep-sdk",
];

/** The engine and the adapter that turns its runs into Topic values. */
export const ENGINE_FOLDERS: readonly string[] = [
  "packages/prediction/src/",
  "packages/core/src/liveRun/",
  "packages/core/src/planning/",
  "mod/sitrep-sdk/src/spine/live-run-reckoners.ts",
];

/** Tests, stand-ins, fixtures and benches fly nothing for the operator. */
const OUTSIDE =
  /(\.test\.tsx?$|\.test-d\.tsx?$|\.bench\.ts$|\/test\/|\/testing\/|__fixtures__|[fF]ixture\.ts$|\.d\.ts$)/;

const PREDICTION = "packages/prediction/src";
const SPINE = "mod/sitrep-sdk/src/spine";

/** The helpers that work out a two-body orbit, or carry a craft or body along one, by the module that declares them. */
export const CONIC_HELPERS: readonly {
  readonly name: string;
  readonly module: string;
}[] = [
  { name: "stateOn", module: `${PREDICTION}/conic` },
  { name: "timeToPeriapsis", module: `${PREDICTION}/conic` },
  { name: "periapsisRadius", module: `${PREDICTION}/conic` },
  { name: "secondsToTurn", module: `${PREDICTION}/conic` },
  { name: "keepsToItsConic", module: `${PREDICTION}/conic` },
  { name: "timesToApsides", module: `${PREDICTION}/orbit` },
  { name: "orbitOf", module: `${PREDICTION}/orbit` },
  { name: "fallFor", module: `${PREDICTION}/orbit` },
  { name: "conicOf", module: `${PREDICTION}/encounter` },
  { name: "signedPeriapsis", module: `${PREDICTION}/encounter` },
  { name: "orbitPeriod", module: `${PREDICTION}/bodyTransfer` },
  { name: "escapeTimeToSoi", module: `${PREDICTION}/bodyTransfer` },
  { name: "solveLambert", module: `${PREDICTION}/lambert` },
  { name: "solveMidCoursePlaneChange", module: `${PREDICTION}/lambert` },
  { name: "speedAtEnergy", module: `${PREDICTION}/pilot/aimBurn` },
  { name: "solve", module: `${SPINE}/kepler` },
  { name: "solveAnomalies", module: `${SPINE}/kepler` },
  { name: "solveConic", module: `${SPINE}/kepler` },
  { name: "meanAnomalyAt", module: `${SPINE}/kepler` },
  { name: "solveEccentricAnomaly", module: `${SPINE}/kepler` },
  { name: "solveHyperbolicAnomaly", module: `${SPINE}/kepler` },
  { name: "elementsFromState", module: `${SPINE}/elements-from-state` },
  { name: "conicApsides", module: `${SPINE}/orbital-solve` },
  { name: "orbitSpeedAt", module: `${SPINE}/orbit-speed` },
  { name: "propagateVesselOrbit", module: `${SPINE}/kepler-reckoning` },
  { name: "trySolve", module: `${SPINE}/kepler-reckoning` },
  { name: "trySolveAnomalies", module: `${SPINE}/kepler-reckoning` },
  { name: "predictImpactPoint", module: `${SPINE}/impact-point` },
  { name: "orbitTrajectory", module: `${SPINE}/orbit-trajectory` },
  { name: "bodyOrbitCurve", module: `${SPINE}/orbit-trajectory` },
  { name: "systemPosesAt", module: `${SPINE}/body-pose` },
  { name: "commsDelaySecondsAt", module: `${SPINE}/comms-delay-reckoning` },
];

/** The maths of a two-body orbit written out rather than called. */
export const BY_HAND = {
  period: "a period or mean motion written out",
  hyperbolic: "a hyperbolic anomaly written out",
  gravity: "one body's pull written out",
} as const;

export interface ConicUse {
  readonly file: string;
  readonly inside: string;
  readonly helper: string;
  readonly line: number;
}

export interface EngineScan {
  readonly files: string[];
  /** Names the checker resolved to a declaration. */
  readonly resolved: number;
  readonly uses: ConicUse[];
}

/** A declaration's module as a path in the source tree, whether it was read from the source or from what the package builds. */
function moduleOf(declaration: ts.Declaration): string {
  return declaration
    .getSourceFile()
    .fileName.replace(/\/dist\//, "/src/")
    .replace(/(\.d)?\.tsx?$/, "");
}

const named = (node: ts.Node): string | undefined => {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isFunctionExpression(node)) &&
    node.name
  )
    return node.name.getText();
  const holdsFunction =
    (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) &&
    node.initializer !== undefined &&
    (ts.isArrowFunction(node.initializer) ||
      ts.isFunctionExpression(node.initializer));
  return holdsFunction ? node.name.getText() : undefined;
};

const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? bare(node.expression) : node;

/** How many times over `node` is multiplied by itself: 3 for `a ** 3` and for `a * a * a`. */
function power(node: ts.Expression): number {
  const e = bare(node);
  if (!ts.isBinaryExpression(e)) return 1;
  if (e.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken)
    return Number(e.right.getText());
  const factors: string[] = [];
  const collect = (part: ts.Expression): void => {
    const p = bare(part);
    if (
      ts.isBinaryExpression(p) &&
      p.operatorToken.kind === ts.SyntaxKind.AsteriskToken
    ) {
      collect(p.left);
      collect(p.right);
      return;
    }
    factors.push(p.getText());
  };
  collect(e);
  const most = Math.max(
    ...factors.map((f) => factors.filter((g) => g === f).length),
  );
  return most;
}

const MU = /\b(mu|mu[A-Z]\w*|gravParameter)\b/;

function byHand(node: ts.Node): string | undefined {
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText();
    if (/^Math\.(sinh|asinh|acosh|atanh)$/.test(callee))
      return BY_HAND.hyperbolic;
    const [inner] = node.arguments;
    const under = inner && bare(inner);
    if (
      callee === "Math.sqrt" &&
      under &&
      ts.isBinaryExpression(under) &&
      under.operatorToken.kind === ts.SyntaxKind.SlashToken &&
      (power(under.left) === 3 || power(under.right) === 3)
    )
      return BY_HAND.period;
    return undefined;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.SlashToken &&
    power(node.right) >= 2 &&
    MU.test(node.left.getText()) &&
    byHand(node.parent) === undefined
  )
    return BY_HAND.gravity;
  return undefined;
}

/** Whether a name is where something is declared, brought in or passed on, rather than where it is used. */
function onlyNames(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isTypeQueryNode(parent) ||
    ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) &&
      parent.name === node)
  );
}

function helperNamed(
  checker: ts.TypeChecker,
  node: ts.Identifier,
  repoRoot: string,
): { resolved: boolean; helper?: string } {
  const at = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
  const symbol =
    at && at.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(at) : at;
  const declarations = symbol?.declarations ?? [];
  const helper = CONIC_HELPERS.find((h) =>
    declarations.some(
      (d) =>
        symbol?.name === h.name && moduleOf(d) === join(repoRoot, h.module),
    ),
  );
  return { resolved: declarations.length > 0, helper: helper?.name };
}

export function scanFile(
  checker: ts.TypeChecker,
  sf: ts.SourceFile,
  file: string,
  repoRoot = REPO_ROOT,
): { resolved: number; uses: ConicUse[] } {
  const uses: ConicUse[] = [];
  let resolved = 0;
  const visit = (node: ts.Node, inside: readonly string[]): void => {
    const name = named(node);
    const within = name === undefined ? inside : [...inside, name];
    const found = (helper: string) =>
      uses.push({
        file,
        inside: within.join(".") || "the module itself",
        helper,
        line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      });
    const written = byHand(node);
    if (written) found(written);
    if (ts.isIdentifier(node) && !onlyNames(node)) {
      const read = helperNamed(checker, node, repoRoot);
      if (read.resolved) resolved++;
      if (read.helper) found(read.helper);
    }
    ts.forEachChild(node, (child) => visit(child, within));
  };
  visit(sf, []);
  return { resolved, uses };
}

/** Whether a file is one of the engine's own, rather than a test, a type or a script beside it. */
export const inEngine = (file: string) =>
  ENGINE_FOLDERS.some((at) => file.startsWith(at)) && !OUTSIDE.test(file);

function programOf(root: string, extra?: { abs: string; source: string }) {
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(REPO_ROOT, root, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  );
  if (!parsed)
    throw new Error(
      `[conic-in-engine] ${root}/tsconfig.json would not parse, so nothing in it was scanned.`,
    );
  const options = { ...parsed.options, noEmit: true };
  if (!extra) return ts.createProgram({ rootNames: parsed.fileNames, options });
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, getSourceFile } = host;
  host.readFile = (name) =>
    name === extra.abs ? extra.source : readFile.call(host, name);
  host.fileExists = (name) => name === extra.abs || fileExists.call(host, name);
  host.getSourceFile = (name, language, ...rest) =>
    name === extra.abs
      ? ts.createSourceFile(name, extra.source, language, true)
      : getSourceFile.call(host, name, language, ...rest);
  return ts.createProgram({ rootNames: [extra.abs], options, host });
}

/** Every use of a conic in the engine's own files. */
export function scanEngine(): EngineScan {
  const files: string[] = [];
  const uses: ConicUse[] = [];
  let resolved = 0;
  for (const root of PROGRAMS) {
    const program = programOf(root);
    const checker = program.getTypeChecker();
    for (const sf of program.getSourceFiles()) {
      const file = sf.fileName.slice(REPO_ROOT.length + 1);
      if (!file.startsWith(`${root}/`) || !inEngine(file)) continue;
      const read = scanFile(checker, sf, file);
      files.push(file);
      uses.push(...read.uses);
      resolved += read.resolved;
    }
  }
  return { files, resolved, uses };
}

/** The scan of one source held in memory as `file` of the package at `root`, with the real tree behind its imports. */
export function scanPlanted(
  root: string,
  file: string,
  source: string,
): ConicUse[] {
  const abs = join(REPO_ROOT, file);
  const program = programOf(root, { abs, source });
  const sf = program.getSourceFile(abs);
  if (!sf || !inEngine(file)) return [];
  return scanFile(program.getTypeChecker(), sf, file).uses;
}

const keyOf = (u: { file: string; inside: string; helper: string }) =>
  `${u.file} > ${u.inside} > ${u.helper}`;

/** What differs between the uses found and the uses allowed, one line each. */
export function differences(
  uses: readonly ConicUse[],
  allowed: readonly AllowedConic[],
): string[] {
  const found = new Map<string, number[]>();
  for (const use of uses)
    found.set(keyOf(use), [...(found.get(keyOf(use)) ?? []), use.line]);
  const listed = new Map(allowed.map((a) => [keyOf(a), a.uses]));
  const more = [...found]
    .filter(([key, lines]) => lines.length > (listed.get(key) ?? 0))
    .map(
      ([key, lines]) =>
        `${key}: used ${lines.length} times (lines ${lines.join(", ")}), listed ${listed.get(key) ?? 0}. Ask the provider for the path instead.`,
    );
  const fewer = [...listed]
    .filter(([key, uses]) => (found.get(key)?.length ?? 0) < uses)
    .map(
      ([key, uses]) =>
        `${key}: listed ${uses}, used ${found.get(key)?.length ?? 0} times. Lower or delete its entry.`,
    );
  return [...more, ...fewer].sort();
}
