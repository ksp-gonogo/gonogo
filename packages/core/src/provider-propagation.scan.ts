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

const ROOTS = [
  "packages/prediction/src",
  "packages/core/src",
  "packages/components/src",
  "packages/app/src",
];

/** Test code, the stock provider's stand-in, fixtures and emitted files are not the app propagating. */
const OUTSIDE =
  /(\.test\.tsx?$|\.scan\.ts$|\.debt\.ts$|\/test\/|\/testing\/|__fixtures__|__generated__|\/dist\/|\.d\.ts$)/;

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
  const local = new Map<string, string>();
  for (const [name, { definedIn }] of Object.entries(PROPAGATORS)) {
    if (file === definedIn) local.set(name, name);
  }
  for (const statement of sf.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.importClause?.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    )
      continue;
    const from = statement.moduleSpecifier.text;
    for (const element of statement.importClause.namedBindings.elements) {
      const name = (element.propertyName ?? element.name).text;
      const known = PROPAGATORS[name];
      if (known?.from.test(from)) local.set(element.name.text, name);
    }
  }
  if (local.size === 0) return [];
  const hits: PropagationHit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = local.get(node.expression.text);
      if (name !== undefined)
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
    hits.push(...propagationIn(source, file));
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
    "Core moves an orbit through time itself, where it should ask the elected propagation provider:",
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
