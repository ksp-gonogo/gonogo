import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * The scan behind `styleguide-provider-propagation.test.ts`: every call, in the
 * app's own source, of a function that moves an orbit through time by core's
 * own arithmetic rather than asking the elected propagation provider.
 *
 * Asking the provider for its analytic answer is never a hit: only core doing
 * the propagation itself is.
 */

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

export const ROOTS = [
  "packages/prediction/src",
  "packages/core/src",
  "packages/components/src",
  "packages/app/src",
  "mod/sitrep-sdk/src",
  ":(glob)mod/*Uplink/client/src/**",
];

/** Test code, the stock provider's stand-in, fixtures and emitted files are not the app propagating. */
export const OUTSIDE =
  /(\.test\.tsx?$|\.stories\.tsx?$|\.probe\.tsx?$|\.scan\.ts$|\.debt\.ts$|\/test\/|\/testing\/|__fixtures__|__generated__|\/dist\/|\.d\.ts$)/;

/**
 * The SDK's own two-body stepper. Calls inside it are the stepper's
 * implementation and its Kepler solver is the one every caller is counted
 * against.
 */
const STEPPER_IMPLEMENTATION = "mod/sitrep-sdk/src/spine/kepler.ts";

/** Where the SDK's steppers are reached from: its own files, its barrels and its package. */
const SDK_SOURCES =
  /^(\.{1,2}(\/index)?|(\.{1,2}\/)+(.*\/)?(kepler|kepler-reckoning|spine|maths)(\/index)?|@ksp-gonogo\/(sitrep-sdk|sitrep-client|core)(\/.*)?)$/;

/**
 * SDK exports that step an orbit by calling a stepper. Their callers outside
 * the SDK are hits; inside the SDK the stepper calls they wrap are the hits.
 */
const SDK_WRAPPERS: readonly [name: string, definedIn: string][] = [
  ["systemInstantAt", "mod/sitrep-sdk/src/spine/reference-frame.ts"],
  ["systemPosesAt", "mod/sitrep-sdk/src/spine/body-pose.ts"],
  ["solveOrbit", "mod/sitrep-sdk/src/spine/orbital-solve.ts"],
  ["patchStateAt", "mod/sitrep-sdk/src/spine/orbit-patches.ts"],
  ["patchArc", "mod/sitrep-sdk/src/spine/orbit-patches.ts"],
  ["deriveTrueAnomalyDeg", "mod/sitrep-sdk/src/spine/body-derivations.ts"],
  ["orbitTrajectory", "mod/sitrep-sdk/src/spine/orbit-trajectory.ts"],
  ["bodyOrbitCurve", "mod/sitrep-sdk/src/spine/orbit-trajectory.ts"],
  ["patchChain", "mod/sitrep-sdk/src/spine/patch-chain.ts"],
  ["groundTrackSamples", "mod/sitrep-sdk/src/spine/orbit-patches.ts"],
  ["findImpactPoint", "mod/sitrep-sdk/src/spine/impact-point.ts"],
  ["predictImpactPoint", "mod/sitrep-sdk/src/spine/impact-point.ts"],
];

const SDK_WRAPPER_NAMES = new Set(SDK_WRAPPERS.map(([name]) => name));

/** Every export of the SDK that moves elements from their epoch to another time. */
const SDK_STEPPERS: readonly [name: string, definedIn: string][] = [
  ["solve", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["solveAnomalies", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["solveConic", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["meanAnomalyAt", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["solveEccentricAnomaly", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["solveHyperbolicAnomaly", "mod/sitrep-sdk/src/spine/kepler.ts"],
  ["trySolve", "mod/sitrep-sdk/src/spine/kepler-reckoning.ts"],
  ["trySolveAnomalies", "mod/sitrep-sdk/src/spine/kepler-reckoning.ts"],
  ["propagateVesselOrbit", "mod/sitrep-sdk/src/spine/kepler-reckoning.ts"],
];

/**
 * Each function that moves an orbit through time, by name, with the import
 * sources it is reached through and the file it is defined in.
 */
export const PROPAGATORS: Readonly<
  Record<string, { from: RegExp; definedIn: string }>
> = {
  stateOn: {
    from: /^(\.{1,2}\/(.*\/)?conic|@ksp-gonogo\/prediction)$/,
    definedIn: "packages/prediction/src/conic.ts",
  },
  coast: {
    from: /^(\.{1,2}\/(.*\/)?conic|@ksp-gonogo\/prediction)$/,
    definedIn: "packages/prediction/src/conic.ts",
  },
  stateAt: {
    from: /^\.{1,2}\/(.*\/)?kepler$/,
    definedIn: "packages/components/src/Rendezvous/geometry/kepler.ts",
  },
  orbitPoints: {
    from: /^\.{1,2}\/(.*\/)?kepler$/,
    definedIn: "packages/components/src/Rendezvous/geometry/kepler.ts",
  },
  predictGroundTrack: {
    from: /^(\.{1,2}\/(.*\/)?(calc|trajectory)|@ksp-gonogo\/core)$/,
    definedIn: "packages/core/src/calc/trajectory.ts",
  },
  solveKepler: {
    from: /^(\.{1,2}\/(.*\/)?(calc|trajectory)|@ksp-gonogo\/core)$/,
    definedIn: "packages/core/src/calc/trajectory.ts",
  },
  ...Object.fromEntries(
    [...SDK_STEPPERS, ...SDK_WRAPPERS].map(([name, definedIn]) => [
      name,
      { from: SDK_SOURCES, definedIn },
    ]),
  ),
};

export interface PropagationHit {
  /** `<file>#<function>`, the key the allow-list and the debt list use. */
  key: string;
  line: number;
}

export interface PropagationScan {
  read: string[];
  hits: PropagationHit[];
}

/** Every call of a propagator in one source text, by the name it was imported or defined under. */
export function propagationIn(source: string, file: string): PropagationHit[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  if (file === STEPPER_IMPLEMENTATION) return [];
  const local = new Map<string, string>();
  const spaces = new Map<string, RegExp>();
  for (const [name, { definedIn }] of Object.entries(PROPAGATORS)) {
    if (file === definedIn) local.set(name, name);
  }
  for (const statement of sf.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.importClause?.namedBindings
    )
      continue;
    const from = statement.moduleSpecifier.text;
    const bindings = statement.importClause.namedBindings;
    if (ts.isNamespaceImport(bindings)) {
      if (SDK_SOURCES.test(from)) spaces.set(bindings.name.text, SDK_SOURCES);
      continue;
    }
    for (const element of bindings.elements) {
      const name = (element.propertyName ?? element.name).text;
      const known = PROPAGATORS[name];
      if (known?.from.test(from)) local.set(element.name.text, name);
    }
  }
  if (local.size === 0 && spaces.size === 0) return [];
  const hits: PropagationHit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const viaNamespace =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        spaces.has(callee.expression.text) &&
        PROPAGATORS[callee.name.text]?.from === SDK_SOURCES
          ? callee.name.text
          : undefined;
      const name = ts.isIdentifier(callee)
        ? local.get(callee.text)
        : viaNamespace;
      if (
        name !== undefined &&
        !(SDK_WRAPPER_NAMES.has(name) && file.startsWith("mod/sitrep-sdk/"))
      )
        hits.push({
          key: `${file}#${name}`,
          line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

const LOOPS = new Set([
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.ForInStatement,
]);

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

function functionName(fn: ts.FunctionLikeDeclaration): string {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  const parent = fn.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
    return parent.name.text;
  if (ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name))
    return parent.name.text;
  return "anonymous";
}

/** Whether `node` is `Math.sin(x)` or `Math.sinh(x)`, and the text of x. */
function sineOf(node: ts.Node, sf: ts.SourceFile): string | null {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    !ts.isIdentifier(node.expression.expression) ||
    node.expression.expression.text !== "Math" ||
    !/^sinh?$/.test(node.expression.name.text) ||
    node.arguments.length !== 1
  )
    return null;
  return node.arguments[0].getText(sf);
}

/** Whether `text` is one of the terms `node` adds or subtracts, looking through parentheses. */
function hasTerm(node: ts.Node, text: string, sf: ts.SourceFile): boolean {
  if (ts.isParenthesizedExpression(node))
    return hasTerm(node.expression, text, sf);
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.MinusToken ||
      node.operatorToken.kind === ts.SyntaxKind.PlusToken)
  )
    return hasTerm(node.left, text, sf) || hasTerm(node.right, text, sf);
  return node.getText(sf) === text;
}

/**
 * Whether `call`, a sine of an anomaly, sits in Kepler's equation: scaled by
 * an eccentricity and combined with that same anomaly, as in
 * `E - e * Math.sin(E)` or `e * Math.sinh(H) - H`, or in the fixed-point form
 * `E = M + e * Math.sin(E)`.
 */
function inKeplersEquation(
  call: ts.Node,
  anomaly: string,
  sf: ts.SourceFile,
): boolean {
  let scaled = call;
  while (ts.isParenthesizedExpression(scaled.parent)) scaled = scaled.parent;
  const product = scaled.parent;
  if (
    !ts.isBinaryExpression(product) ||
    product.operatorToken.kind !== ts.SyntaxKind.AsteriskToken
  )
    return false;
  let at: ts.Node = product;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    (ts.isBinaryExpression(at.parent) &&
      at.parent.operatorToken.kind === ts.SyntaxKind.AsteriskToken)
  )
    at = at.parent;
  const sum = at.parent;
  if (
    ts.isBinaryExpression(sum) &&
    (sum.operatorToken.kind === ts.SyntaxKind.MinusToken ||
      sum.operatorToken.kind === ts.SyntaxKind.PlusToken)
  ) {
    const other = sum.left === at ? sum.right : sum.left;
    if (hasTerm(other, anomaly, sf)) return true;
    let top: ts.Node = sum;
    while (
      ts.isParenthesizedExpression(top.parent) ||
      (ts.isBinaryExpression(top.parent) &&
        (top.parent.operatorToken.kind === ts.SyntaxKind.MinusToken ||
          top.parent.operatorToken.kind === ts.SyntaxKind.PlusToken))
    )
      top = top.parent;
    const holder = top.parent;
    if (
      ts.isBinaryExpression(holder) &&
      holder.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      holder.left.getText(sf) === anomaly
    )
      return true;
    if (ts.isVariableDeclaration(holder) && holder.name.getText(sf) === anomaly)
      return true;
  }
  return false;
}

/**
 * Every function in one source text that solves Kepler's equation by
 * iteration, found by its shape rather than its name: a loop in a function
 * that holds `M = E - e sin E` (or the hyperbolic `M = e sinh H - H`).
 */
export function keplerSolversIn(
  source: string,
  file: string,
): PropagationHit[] {
  if (file === STEPPER_IMPLEMENTATION) return [];
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: PropagationHit[] = [];
  const inspect = (fn: ts.FunctionLikeDeclaration): void => {
    let loops = false;
    let equation = false;
    const walk = (node: ts.Node): void => {
      if (node !== fn && isFunctionLike(node)) return;
      if (LOOPS.has(node.kind)) loops = true;
      const anomaly = sineOf(node, sf);
      if (anomaly !== null && inKeplersEquation(node, anomaly, sf))
        equation = true;
      ts.forEachChild(node, walk);
    };
    walk(fn);
    if (loops && equation)
      hits.push({
        key: `${file}#${functionName(fn)}`,
        line: sf.getLineAndCharacterOfPosition(fn.getStart()).line + 1,
      });
  };
  const visit = (node: ts.Node): void => {
    if (isFunctionLike(node)) inspect(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function listed(root: string): string[] {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...ROOTS],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter((file) => /\.tsx?$/.test(file) && !OUTSIDE.test(file));
}

/** Reads `files`, or every source file under the app's packages, from `root`. */
export function scanProviderPropagation(
  files?: readonly string[],
  root = REPO_ROOT,
): PropagationScan {
  const read: string[] = [];
  const hits: PropagationHit[] = [];
  for (const file of files ?? listed(root)) {
    let source: string;
    try {
      source = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    read.push(file);
    hits.push(...propagationIn(source, file), ...keplerSolversIn(source, file));
  }
  return { read, hits };
}

/**
 * Null when every hit is allowed or already a debt, else what is wrong: a new
 * propagation in core, or `BLIND` when the scan read nothing.
 */
export function providerPropagationVerdict(
  scan: PropagationScan,
  allowed: Readonly<Record<string, string>>,
  debt: Readonly<Record<string, string>>,
): string | null {
  if (scan.read.length === 0) return "BLIND: the scan read no source files";
  const fresh = new Map<string, number[]>();
  for (const hit of scan.hits) {
    if (hit.key in allowed || hit.key in debt) continue;
    fresh.set(hit.key, [...(fresh.get(hit.key) ?? []), hit.line]);
  }
  if (fresh.size === 0) return null;
  return [
    "The app moves an orbit through time itself, where it should ask the elected propagation provider:",
    ...[...fresh].map(
      ([key, lines]) =>
        `  ${key.split("#")[0]}:${lines.join(",")} ${key.split("#")[1]}`,
    ),
  ].join("\n");
}

/** Debt entries the tree no longer has a hit for, to be deleted. */
export function goneDebt(
  scan: PropagationScan,
  debt: Readonly<Record<string, string>>,
): string[] {
  const keys = new Set(scan.hits.map((hit) => hit.key));
  return Object.keys(debt).filter((key) => !keys.has(key));
}
