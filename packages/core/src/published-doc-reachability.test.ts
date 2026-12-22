// @vitest-environment node
//
// Node realm rather than the package's jsdom default, matching
// `uplink-isolation.test.ts`: the shrink-only check transpiles the allowlist at
// a git ref through esbuild, which asserts a real TextEncoder/Uint8Array realm,
// and the barrel scan builds a TypeScript program over `ts.sys`.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  AUTHOR_SUBPATH_ENTRIES,
  CS_CAPABILITY_ELECTION_PATTERNS,
  CS_CAPABILITY_SEAM_DEBT,
  CS_PRIVATE_ASSEMBLIES,
  CS_QUALIFIER_PATTERNS,
  DOC_DEBT,
  GLOBAL_IDENTIFIERS,
  HOST_ONLY_ENTRIES,
  PRIVATE_NPM_PACKAGES,
  PUBLISHED_PACKAGES,
  QUALIFY_WINDOW,
  RECONSTRUCTION,
  TIERS,
  type Tier,
  TS_QUALIFIER_PATTERNS,
} from "./published-doc-reachability.allowlist";
import {
  baseCounts,
  baseMapOf,
  baseStrings,
  ratchetBaseRef,
  readJsonObject,
  sourceAtRatchetBase,
} from "./ratchetBaseRef";

/**
 * Published-doc reachability: a doc comment on a published barrel's export may
 * not point a third-party author at a symbol no published barrel exports.
 *
 * Read `published-doc-reachability.allowlist.ts` for the five predicates, the
 * tier definitions, and the lexical discriminator that was built, measured and
 * rejected. This file is the machinery only.
 *
 * It lives in `packages/core` beside the other cross-package ratchets for the
 * same reason `uplink-isolation` does: the rule spans `mod/sitrep-sdk` and
 * `packages/ui-kit`, so it cannot live in either, and core is the package
 * neither of them may depend on.
 *
 * This gate sees what the other two cannot. `uplink-isolation` checks imports
 * and `uplink-boundary` checks the outward direction; a doc comment is neither.
 * `ITargetApproachSolver` advertised a capability seam out of an unpublished
 * assembly with the C# isolation gate's debt list at zero throughout, because
 * that gate reads ProjectReferences and this is a `<c>` tag.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");
const ALLOWLIST_PATH =
  "packages/core/src/published-doc-reachability.allowlist.ts";

/**
 * Compiled global, because predicate 5 needs every occurrence of a qualifier in
 * a block and its position, not the yes/no a single `test` gives. `matchAll`
 * builds its own iterator regex, so the shared `lastIndex` never leaks between
 * blocks.
 */
const compile = (patterns: readonly (readonly [string, string])[]) =>
  patterns.map(
    ([source, flags]) =>
      new RegExp(source, flags.includes("g") ? flags : `${flags}g`),
  );
const TS_QUALIFIERS = compile(TS_QUALIFIER_PATTERNS);
const CS_QUALIFIERS = compile(CS_QUALIFIER_PATTERNS);
const GLOBALS = new Set<string>(GLOBAL_IDENTIFIERS);
const PRIVATE_NPM = new Set<string>(PRIVATE_NPM_PACKAGES);
const CS_PRIVATE = new Set<string>(CS_PRIVATE_ASSEMBLIES);
// `Set<string>`, not the literal union `PUBLISHED_PACKAGES` infers: the names tested against it are read out of the tree, so they are plain strings.
const PUBLISHED_NAMES = new Set<string>(PUBLISHED_PACKAGES.map((p) => p.name));

/**
 * `--cached --others --exclude-standard`, so a new file that has not been staged
 * yet is visible to the scan. Every other discovery mechanism here is
 * git-driven, and an untracked file is exactly where a fresh violation appears:
 * a `readdirSync` walk would see it and a `git ls-files` without `--others`
 * would not, which is the worse of the two failure modes because it reports
 * clean.
 */
function gitFiles(dir: string): string[] {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", dir],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  )
    .split("\n")
    .filter(Boolean);
}

const isTestFile = (f: string) =>
  /\.(test|test-d|spec)\.tsx?$/.test(f) ||
  /(^|\/)(test|tests|__tests__)\//.test(f);
const isTs = (f: string) => /\.tsx?$/.test(f);
/**
 * Each file read once per run. The declaration index and the TypeScript scan
 * both read the published sources, and the C# index and the C# scan both read
 * every contract; opening a file is what a walk costs on the fleet's machine.
 */
const texts = new Map<string, string>();
const read = (rel: string): string => {
  let text = texts.get(rel);
  if (text === undefined) {
    text = readFileSync(join(REPO_ROOT, rel), "utf8");
    texts.set(rel, text);
  }
  return text;
};

function parse(rel: string, text?: string): ts.SourceFile {
  return ts.createSourceFile(
    rel,
    text ?? read(rel),
    ts.ScriptTarget.Latest,
    true,
    rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

/**
 * The declared identifier of a statement that has one, or undefined.
 *
 * Not written inline as `"name" in st && ts.isIdentifier(st.name)`: the `in`
 * check narrows the property to `unknown`, and `ts.isIdentifier` takes a
 * `Node`. Declaring the shape once is what lets the call typecheck.
 */
function statementName(st: ts.Statement): string | undefined {
  const named = st as ts.Statement & { name?: ts.Node };
  return named.name && ts.isIdentifier(named.name)
    ? named.name.text
    : undefined;
}

/* ------------------------------------------------------------------ *
 * Predicate 3, half one: what each published barrel actually exports.
 * ------------------------------------------------------------------ */

/**
 * Computed with the checker rather than by reading `export` statements, so a
 * re-export chain (`export * from "./spine"`, `export { x } from "./y"`) is
 * followed. Guessing this is what makes a reachability check untrustworthy in
 * both directions at once: under-collect and the gate manufactures findings,
 * over-collect and it masks the one it exists to catch.
 */
function barrelExports(
  packages: readonly {
    name: string;
    dir: string;
    entries: readonly string[];
  }[] = PUBLISHED_PACKAGES,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const pkg of packages) {
    const configPath = join(REPO_ROOT, pkg.dir, "tsconfig.json");
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
      },
    } as ts.ParseConfigFileHost);
    const entries = pkg.entries
      .map((e) => join(REPO_ROOT, pkg.dir, e))
      .filter((f) => existsSync(f));
    const program = ts.createProgram(entries, {
      ...parsed?.options,
      noEmit: true,
    });
    const checker = program.getTypeChecker();
    const names = new Set<string>();
    for (const file of entries) {
      const sf = program.getSourceFile(file);
      const symbol = sf && checker.getSymbolAtLocation(sf);
      if (!symbol) continue;
      for (const ex of checker.getExportsOfModule(symbol))
        names.add(ex.getName());
    }
    out.set(pkg.name, names);
  }
  return out;
}

/* ------------------------------------------------------------------- *
 * Predicate 4: where every repo symbol lives, so a hit can be tiered.
 * ------------------------------------------------------------------- */

/** Exported top-level TS declaration name -> the workspace packages declaring it. */
function declarationIndex(): Map<string, Set<string>> {
  const manifests = [...gitFiles("packages"), ...gitFiles("mod")].filter((f) =>
    f.endsWith("package.json"),
  );
  const pkgDirs: { dir: string; name: string }[] = [];
  for (const manifest of manifests) {
    try {
      const name = readJsonObject(join(REPO_ROOT, manifest)).name;
      if (typeof name === "string" && name.startsWith("@ksp-gonogo/")) {
        pkgDirs.push({
          dir: manifest.replace(/package\.json$/, ""),
          name,
        });
      }
    } catch {
      // A manifest we cannot parse is not a package boundary. Ignored rather
      // than fatal: the floor assertions catch a parse failure broad enough to
      // matter, and one bad file should not take the gate offline.
    }
  }
  // Longest directory first, so a nested package wins over its parent.
  pkgDirs.sort((a, b) => b.dir.length - a.dir.length);

  const index = new Map<string, Set<string>>();
  const sources = [...gitFiles("packages"), ...gitFiles("mod")].filter(
    (f) => isTs(f) && !isTestFile(f),
  );
  for (const file of sources) {
    const owner = pkgDirs.find((p) => file.startsWith(p.dir));
    if (!owner) continue;
    for (const st of parse(file).statements) {
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
      if (!mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const add = (name: string) => {
        if (!index.has(name)) index.set(name, new Set());
        index.get(name)?.add(owner.name);
      };
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) add(d.name.text);
        }
      } else {
        const name = statementName(st);
        if (name) add(name);
      }
    }
  }
  return index;
}

/**
 * Public C# type name -> the assemblies declaring it. A doc naming a C# host
 * type is tier T3 and ungated on the TypeScript side; the index exists so those
 * references are recognised and therefore excluded, rather than falling through
 * predicate 3 as unresolved and vanishing.
 */
function csharpTypeIndex(): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const file of gitFiles("mod").filter((f) => f.endsWith(".cs"))) {
    const assembly = file.split("/")[1];
    for (const m of read(file).matchAll(CS_TYPE_DECL)) {
      const name = m[3];
      if (!index.has(name)) index.set(name, new Set());
      index.get(name)?.add(assembly);
    }
  }
  return index;
}

const CS_TYPE_DECL =
  /^\s*public\s+((?:sealed\s+|abstract\s+|static\s+|partial\s+|readonly\s+|ref\s+)*)(class|interface|struct|enum|record(?:\s+struct)?)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?\s*(?::\s*([^\r\n{]+))?/gm;

/* --------------------------------------------------------- *
 * Predicates 1 and 2: doc blocks on the published surface.
 * --------------------------------------------------------- */

/**
 * Doc-comment ranges attached to a barrel-exported declaration or to one of its
 * members. Members matter: the `useViewUt` sentence is in the doc for
 * `CountdownProps.durationS`, not for `CountdownProps`, and a check that only
 * looked at top-level declarations would miss the case it was built for.
 */
function publishedDocRanges(
  rel: string,
  text: string,
  barrel: Set<string>,
): [number, number][] {
  const sf = parse(rel, text);
  const ranges: [number, number][] = [];
  const walk = (node: ts.Node, inside: boolean) => {
    if (inside) {
      for (const doc of ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc)) {
        ranges.push([doc.pos, doc.end]);
      }
    }
    ts.forEachChild(node, (child) => walk(child, inside));
  };
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) : undefined;
    const exported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const names = ts.isVariableStatement(st)
      ? st.declarationList.declarations.map((d) =>
          ts.isIdentifier(d.name) ? d.name.text : "",
        )
      : [statementName(st) ?? ""];
    walk(st, !!exported && names.some((n) => barrel.has(n)));
  }
  return ranges;
}

/**
 * One code-form reference and the span it occupies in the flattened block.
 * `at`/`end` bracket the whole written form (backticks and all), so predicate
 * 5 can measure its window from the reference's edges rather than from its
 * opening delimiter.
 */
interface DocRef {
  name: string;
  at: number;
  end: number;
}

/** Code-form references in a flattened doc block: `` `X` `` and `{@link X}`. */
function codeFormRefs(block: string): DocRef[] {
  const refs: DocRef[] = [];
  for (const m of block.matchAll(/\{@link(?:code|plain)?\s+([^}|\s]+)/g)) {
    refs.push({
      name: m[1].split(/[.#]/)[0],
      at: m.index,
      end: m.index + m[0].length,
    });
  }
  for (const m of block.matchAll(/`([^`\n]+)`/g)) {
    const head = m[1]
      .trim()
      .replace(/^[<{(\s]+/, "")
      .match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
    if (head)
      refs.push({ name: head[0], at: m.index, end: m.index + m[0].length });
  }
  return refs;
}

/**
 * The same for a flattened C# doc block: `<see cref>`, `<c>` and backticks.
 * `name` is the head segment, matching what the finding loop tiers on, while
 * the span covers the whole written name so the window is measured from its
 * real edges.
 */
function csDocRefs(block: string): DocRef[] {
  const refs: DocRef[] = [];
  const add = (m: RegExpExecArray, group: number) => {
    const written = m[group];
    const head = written.trim().match(/^[A-Za-z_][A-Za-z0-9_.]*/);
    if (!head) return;
    const at = m.index + m[0].indexOf(written) + written.indexOf(head[0]);
    refs.push({ name: head[0].split(".")[0], at, end: at + head[0].length });
  };
  for (const m of block.matchAll(/cref\s*=\s*"(?:[A-Za-z]:)?([A-Za-z0-9_.]+)/g))
    add(m, 1);
  for (const m of block.matchAll(/<c>([^<]+)<\/c>/g)) add(m, 1);
  for (const m of block.matchAll(/`([^`\n]+)`/g)) add(m, 1);
  return refs;
}

/**
 * Predicate 5, attached to one reference instead of to its neighbourhood.
 *
 * A qualifier counts for a reference when it falls inside `QUALIFY_WINDOW`
 * characters either side and no other code-form reference sits between the
 * two. Proximity alone let a specifier launder its neighbours: the
 * `@ksp-gonogo/components` written for `formatDensity` in `NullValue.tsx` also
 * marked `formatKspDate`, a ui-kit-internal reference two mentions earlier,
 * as provenance without anybody editing that doc.
 *
 * The window runs `QUALIFY_WINDOW` back from the reference's start and
 * `QUALIFY_WINDOW` on from its end. Measuring forward from the start spent the
 * budget on the reference's own characters, so "the read side of
 * `useDataSeries`'s stream shim (`@ksp-gonogo/data`)" was flagged with the
 * specifier one character past the end of the slice.
 */
function attachedQualifier(
  block: string,
  refs: readonly DocRef[],
  ref: DocRef,
  patterns: RegExp[],
): boolean {
  const from = Math.max(0, ref.at - QUALIFY_WINDOW);
  const to = Math.min(block.length, ref.end + QUALIFY_WINDOW);
  const window = block.slice(from, to);
  for (const pattern of patterns) {
    for (const m of window.matchAll(pattern)) {
      const at = from + m.index;
      if (!laundered(refs, ref, at, at + m[0].length)) return true;
    }
  }
  return false;
}

/**
 * Whether a qualifier spanning `[at, end)` is separated from `ref` by another
 * reference, which is what makes it that other reference's qualifier rather
 * than this one's. A reference the qualifier itself overlaps never separates
 * anything: a backticked path is both a qualifier and, to the reference regex,
 * a reference.
 */
function laundered(
  refs: readonly DocRef[],
  ref: DocRef,
  at: number,
  end: number,
): boolean {
  const before = end <= ref.at;
  const gapStart = before ? end : ref.end;
  const gapEnd = before ? ref.at : at;
  if (gapEnd <= gapStart) return false;
  return refs.some(
    (other) =>
      other !== ref &&
      other.end > gapStart &&
      other.at < gapEnd &&
      !(other.at < end && other.end > at),
  );
}

interface Finding {
  pkg: string;
  file: string;
  line: number;
  name: string;
  tier: Tier | "T3";
  qualified: boolean;
}

interface ScanResult {
  findings: Finding[];
  filesScanned: number;
  publishedDocBlocks: number;
  referencesConsidered: number;
}

/** Every published package's doc blocks, scanned against the barrels. */
function scanTypeScript(
  barrels: Map<string, Set<string>>,
  declarations: Map<string, Set<string>>,
  csharpTypes: Map<string, Set<string>>,
): ScanResult {
  const findings: Finding[] = [];
  let filesScanned = 0;
  let publishedDocBlocks = 0;
  let referencesConsidered = 0;

  for (const pkg of PUBLISHED_PACKAGES) {
    const own = new Set(barrels.get(pkg.name) ?? []);
    const elsewhere = new Set<string>();
    for (const [name, names] of barrels) {
      if (name !== pkg.name) for (const n of names) elsewhere.add(n);
    }
    for (const file of gitFiles(`${pkg.dir}/src`).filter(
      (f) => isTs(f) && !isTestFile(f),
    )) {
      filesScanned++;
      const counts = scanSource(
        pkg.name,
        file,
        read(file),
        { own, elsewhere },
        declarations,
        csharpTypes,
        findings,
      );
      publishedDocBlocks += counts.publishedDocBlocks;
      referencesConsidered += counts.referencesConsidered;
    }
  }
  return { findings, filesScanned, publishedDocBlocks, referencesConsidered };
}

/**
 * One source file's published doc blocks, scanned against the barrels, its
 * findings pushed onto `findings`. Taking the text rather than reading it is
 * what lets the reconstruction check plant a source of its own.
 */
function scanSource(
  pkgName: string,
  file: string,
  text: string,
  barrels: { own: Set<string>; elsewhere: Set<string> },
  declarations: Map<string, Set<string>>,
  csharpTypes: Map<string, Set<string>>,
  findings: Finding[],
): { publishedDocBlocks: number; referencesConsidered: number } {
  const { own, elsewhere } = barrels;
  let publishedDocBlocks = 0;
  let referencesConsidered = 0;
  const ranges = publishedDocRanges(file, text, own);
  for (const m of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    if (!ranges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    publishedDocBlocks++;
    const block = m[0]
      .replace(/^[ \t]*\*[ \t]?/gm, "")
      .replace(/\s*\n\s*/g, " ");
    const line = text.slice(0, m.index).split("\n").length;
    const seen = new Set<string>();
    const refs = codeFormRefs(block);
    for (const ref of refs) {
      const { name } = ref;
      referencesConsidered++;
      // Predicate 3: reachable, a builtin, or resolving to nothing.
      if (GLOBALS.has(name) || own.has(name) || elsewhere.has(name)) continue;
      const owners = declarations.get(name);
      const csOwners = csharpTypes.get(name);
      if (!owners && !csOwners) continue;
      if (seen.has(`${name}@${line}`)) continue;
      seen.add(`${name}@${line}`);

      // Predicate 4.
      const ownerNames = owners ? [...owners] : [];
      const tier: Tier | "T3" = ownerNames.includes(pkgName)
        ? "T1a"
        : ownerNames.some((n) => PUBLISHED_NAMES.has(n))
          ? "T1b"
          : ownerNames.some((n) => PRIVATE_NPM.has(n))
            ? "T2"
            : "T3";

      findings.push({
        pkg: pkgName,
        file,
        line,
        name,
        tier,
        // Predicate 5.
        qualified: attachedQualifier(block, refs, ref, TS_QUALIFIERS),
      });
    }
  }
  return { publishedDocBlocks, referencesConsidered };
}

/** The symbol an import or re-export stands for. */
function unalias(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  return symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

/** Whether a declaration sits at the top of its file, which a member or a parameter does not. */
function isTopLevel(node: ts.Declaration): boolean {
  if (ts.isVariableDeclaration(node)) {
    return ts.isSourceFile(node.parent.parent.parent);
  }
  return ts.isSourceFile(node.parent);
}

/** A member the reference site leaves out, so its doc links are never rendered. */
function isPrivate(node: ts.Node): boolean {
  if (!ts.isClassElement(node)) return false;
  if (node.name && ts.isPrivateIdentifier(node.name)) return true;
  return !!(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Private);
}

/**
 * Every `{@link X}` in the doc of something exported from `entries` (or of one of
 * its members) where X is a top-level symbol and no author-facing entry point
 * exports that name. The reference site resolves a link by name, so a host
 * shim answers for the implementation behind it.
 *
 * Only docs under `sources` are read.
 */
function unimportableLinks(
  program: ts.Program,
  entries: readonly string[],
  sources: string,
  importable: ReadonlySet<string>,
): string[] {
  const checker = program.getTypeChecker();
  const found = new Set<string>();
  const visit = (node: ts.Node) => {
    if (isPrivate(node)) return;
    for (const doc of ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc)) {
      if (typeof doc.comment !== "object") continue;
      for (const part of doc.comment) {
        if (part.kind === ts.SyntaxKind.JSDocText || !part.name) continue;
        let head: ts.EntityName | ts.JSDocMemberName = part.name;
        while (!ts.isIdentifier(head)) head = head.left;
        if (importable.has(head.text)) continue;
        const symbol = checker.getSymbolAtLocation(head);
        if (!symbol) continue;
        const declared = unalias(checker, symbol).declarations?.find(
          isTopLevel,
        );
        if (!declared) continue;
        if (declared.getSourceFile().fileName.includes("/typescript/lib/")) {
          continue;
        }
        const file = node.getSourceFile().fileName;
        found.add(`${file.replace(`${REPO_ROOT}/`, "")}: {@link ${head.text}}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const entry of entries) {
    const sf = program.getSourceFile(entry);
    const module_ = sf && checker.getSymbolAtLocation(sf);
    if (!module_) continue;
    for (const ex of checker.getExportsOfModule(module_)) {
      for (const declaration of unalias(checker, ex).declarations ?? []) {
        const from = declaration.getSourceFile().fileName;
        if (!from.startsWith(sources) || from.includes("/dist/")) continue;
        visit(
          ts.isVariableDeclaration(declaration)
            ? declaration.parent.parent
            : declaration,
        );
      }
    }
  }
  return [...found].sort();
}

/** The entry points of each published package that an Uplink writes against. */
function authorPrograms() {
  return PUBLISHED_PACKAGES.map((pkg) => {
    const entries = [
      ...pkg.entries.filter((e) => !HOST_ONLY_ENTRIES.includes(e)),
      ...(AUTHOR_SUBPATH_ENTRIES[pkg.name] ?? []),
    ]
      .map((e) => join(REPO_ROOT, pkg.dir, e))
      .filter((f) => existsSync(f));
    const parsed = ts.getParsedCommandLineOfConfigFile(
      join(REPO_ROOT, pkg.dir, "tsconfig.json"),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (d) => {
          throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
        },
      } as ts.ParseConfigFileHost,
    );
    const program = ts.createProgram(entries, {
      ...parsed?.options,
      noEmit: true,
    });
    return { program, entries, sources: join(REPO_ROOT, pkg.dir, "src/") };
  });
}

/** T1a/T1b/T2 and unqualified: the gated set. */
const gated = (findings: Finding[]) =>
  findings.filter((f) => f.tier !== "T3" && !f.qualified);

function tsDebtNow(
  findings: Finding[],
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const f of gated(findings)) {
    out[f.file] ??= {};
    out[f.file][f.tier] = (out[f.file][f.tier] ?? 0) + 1;
  }
  return out;
}

/* ------------------------------- *
 * The C# half.
 * ------------------------------- */

interface CsScan {
  findings: { file: string; line: number; name: string }[];
  filesScanned: number;
  docLines: number;
  electedCapabilities: Set<string>;
}

/**
 * Capability seams are derived from the mod source rather than listed, so a new
 * election joins the rule the day it is written. The seam that motivated this
 * survived precisely because nobody remembered to add it to anything, and it has
 * since been merged into `IPropagationProvider`: closest approach is a
 * consequence of a trajectory, not a capability beside one.
 */
function scanCsharp(): CsScan {
  const files = gitFiles("mod").filter((f) => f.endsWith(".cs"));
  const electionPatterns = CS_CAPABILITY_ELECTION_PATTERNS.map(
    (p) => new RegExp(p, "g"),
  );
  const elected = new Set<string>();
  const typeAssemblies = new Map<string, Set<string>>();
  const baseTypes = new Map<string, string[]>();
  const contents = new Map<string, string>();

  for (const file of files) {
    const text = read(file);
    contents.set(file, text);
    for (const pattern of electionPatterns) {
      for (const m of text.matchAll(pattern)) elected.add(m[1]);
    }
    const assembly = file.split("/")[1];
    for (const m of text.matchAll(CS_TYPE_DECL)) {
      const name = m[3];
      if (!typeAssemblies.has(name)) typeAssemblies.set(name, new Set());
      typeAssemblies.get(name)?.add(assembly);
      if (m[4]) {
        baseTypes.set(
          name,
          (baseTypes.get(name) ?? []).concat(
            m[4].split(",").map((s) => s.trim().replace(/<.*/, "")),
          ),
        );
      }
    }
  }

  const publishedAssemblies = new Set(
    files.map((f) => f.split("/")[1]).filter((a) => /\.Contract$/.test(a)),
  );
  const onSeam = (name: string) =>
    elected.has(name) ||
    (baseTypes.get(name) ?? []).some((b) => elected.has(b));

  const findings: CsScan["findings"] = [];
  let filesScanned = 0;
  let docLines = 0;

  for (const file of files) {
    const assembly = file.split("/")[1];
    if (!publishedAssemblies.has(assembly)) continue;
    filesScanned++;
    const lines = (contents.get(file) ?? "").split("\n");
    const isDoc = (i: number) =>
      i >= 0 && i < lines.length && /^\s*\/\/\//.test(lines[i]);
    for (let i = 0; i < lines.length; i++) {
      if (!isDoc(i)) continue;
      docLines++;
      // The qualifier window spans the whole doc block, not one `///` line: the assembly that qualifies a mention is routinely a sentence away.
      let from = i;
      while (isDoc(from - 1)) from--;
      let to = i;
      while (isDoc(to + 1)) to++;
      const block = lines
        .slice(from, to + 1)
        .map((l) => l.replace(/^\s*\/\/\/\s?/, ""))
        .join(" ");

      const blockRefs = csDocRefs(block);
      const refs = new Set<string>();
      for (const m of lines[i].matchAll(
        /cref\s*=\s*"(?:[A-Za-z]:)?([A-Za-z0-9_.]+)/g,
      )) {
        refs.add(m[1]);
      }
      for (const m of lines[i].matchAll(/<c>([^<]+)<\/c>/g)) {
        const head = m[1].trim().match(/^[A-Za-z_][A-Za-z0-9_.]*/);
        if (head) refs.add(head[0]);
      }
      for (const m of lines[i].matchAll(/`([^`\n]+)`/g)) {
        const head = m[1].trim().match(/^[A-Za-z_][A-Za-z0-9_.]*/);
        if (head) refs.add(head[0]);
      }

      for (const full of refs) {
        const head = full.split(".")[0];
        const where = typeAssemblies.get(head);
        if (!where) continue;
        const reachable = [...where].some(
          (a) =>
            a === assembly || a === "Sitrep.Contract" || !CS_PRIVATE.has(a),
        );
        if (reachable) continue;
        if (!onSeam(head)) continue;
        // Unplaceable in the block (a form `csDocRefs` does not read) means no neighbourhood to read a qualifier out of, so it stays unqualified.
        const ref = blockRefs.find((r) => r.name === head);
        if (ref && attachedQualifier(block, blockRefs, ref, CS_QUALIFIERS))
          continue;
        findings.push({ file, line: i + 1, name: head });
      }
    }
  }
  return { findings, filesScanned, docLines, electedCapabilities: elected };
}

/* ------------------------------- *
 * Shared scan, computed once.
 * ------------------------------- */

const BARRELS = barrelExports();
const DECLARATIONS = declarationIndex();
const CSHARP_TYPES = csharpTypeIndex();
const TS_SCAN = scanTypeScript(BARRELS, DECLARATIONS, CSHARP_TYPES);
const CS_SCAN = scanCsharp();

/** The `name` of every `PUBLISHED_PACKAGES` entry at the base ref. */
function basePackageNames(
  lists: Record<string, unknown>,
): string[] | undefined {
  const packages: unknown = lists.PUBLISHED_PACKAGES;
  if (!Array.isArray(packages)) return undefined;
  const names: string[] = [];
  for (const entry of packages as unknown[]) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const name: unknown = Reflect.get(entry, "name");
    if (typeof name !== "string") return undefined;
    names.push(name);
  }
  return names;
}

describe("published doc reachability", () => {
  /**
   * Instrument checks first, before any assertion that could pass by finding
   * nothing. A regex matching nothing must fail, not pass. Every number here is
   * a floor set well under the census measurement, so ordinary growth never
   * trips it and a scan that has gone blind always does.
   */
  describe("the scan is not blind", () => {
    it("computed both published barrels", () => {
      expect(BARRELS.get("@ksp-gonogo/sitrep-sdk")?.size ?? 0).toBeGreaterThan(
        700,
      );
      expect(BARRELS.get("@ksp-gonogo/ui-kit")?.size ?? 0).toBeGreaterThan(300);
    });

    /**
     * Spot-checks in both directions. An over-broad barrel set masks real
     * findings and cannot be told from a correct one by counting.
     */
    it("resolved re-export chains without over-collecting", () => {
      const sdk = BARRELS.get("@ksp-gonogo/sitrep-sdk") ?? new Set();
      const kit = BARRELS.get("@ksp-gonogo/ui-kit") ?? new Set();
      for (const name of ["useTelemetry", "registerAugment", "AugmentSlot"]) {
        expect(sdk, `sdk barrel should export ${name}`).toContain(name);
      }
      for (const name of ["Countdown", "CountdownProps"]) {
        expect(kit, `ui-kit barrel should export ${name}`).toContain(name);
      }
      expect(sdk).not.toContain("formatQuantity");
      expect(kit).not.toContain("getHost");
    });

    it("scanned the published TypeScript sources", () => {
      expect(TS_SCAN.filesScanned).toBeGreaterThan(220);
      expect(TS_SCAN.publishedDocBlocks).toBeGreaterThan(1300);
      expect(TS_SCAN.referencesConsidered).toBeGreaterThan(4000);
    });

    it("indexed the repo's declarations", () => {
      expect(DECLARATIONS.size).toBeGreaterThan(2500);
      expect(CSHARP_TYPES.size).toBeGreaterThan(800);
    });

    it("scanned the published C# contracts", () => {
      expect(CS_SCAN.filesScanned).toBeGreaterThan(90);
      expect(CS_SCAN.docLines).toBeGreaterThan(7000);
    });

    /**
     * The capability seams the C# half tiers on. Derived from `Kernel.Query<T>`
     * type arguments, so a rename of the kernel's query method would leave the
     * set empty and the C# half would report clean forever.
     */
    it("derived the capability seams from the kernel", () => {
      expect(CS_SCAN.electedCapabilities.size).toBeGreaterThan(5);
      for (const seam of [
        "IPropagationProvider",
        "IActionGroupsBackend",
        "ICommsBackend",
      ]) {
        expect(
          CS_SCAN.electedCapabilities,
          `${seam} should be elected`,
        ).toContain(seam);
      }
    });

    /**
     * The warranty. `useViewUt` is exported today, so the motivating bug cannot
     * be observed live; the instrument is validated against a rebuilt instance
     * of it instead. Delete the symbol from both computed barrels, and a
     * published interface whose member doc names it must come back as an
     * unqualified T1b violation.
     *
     * This is the check that stops the gate going green for the wrong reason. A
     * broken path, a renamed entry point, a doc-range walk that stops
     * descending into members, or a regex that quietly stopped matching all
     * produce zero findings, and zero findings reads as a clean repo.
     */
    it("sees the reconstructed useViewUt violation", () => {
      const { symbol, host } = RECONSTRUCTION;
      const live = gated(TS_SCAN.findings).filter((f) => f.name === symbol);
      expect(
        live,
        [
          `${symbol} is exported from ${RECONSTRUCTION.declaredIn}`,
          "today, so the live scan must NOT flag it. If this fails, the symbol",
          "left the barrel and the finding above is real.",
        ].join("\n"),
      ).toEqual([]);

      const own = new Set(BARRELS.get(host.pkg) ?? []);
      expect(
        own.has(host.exported),
        `${host.exported} must be exported from ${host.pkg}, or the plant is not published and plants nothing`,
      ).toBe(true);
      const elsewhere = new Set<string>();
      for (const [name, names] of BARRELS) {
        if (name !== host.pkg) for (const n of names) elsewhere.add(n);
      }
      // Out of BOTH sets: left in the other package's, a cross-package reference stays reachable.
      own.delete(symbol);
      elsewhere.delete(symbol);

      const plant = (memberDoc: string, interfaceDoc: string) => {
        const findings: Parameters<typeof gated>[0] = [];
        scanSource(
          host.pkg,
          RECONSTRUCTION.file,
          [
            `/** ${interfaceDoc} */`,
            `export interface ${host.exported} {`,
            `  /** ${memberDoc} */`,
            "  value: number;",
            "}",
            "",
          ].join("\n"),
          { own, elsewhere },
          DECLARATIONS,
          CSHARP_TYPES,
          findings,
        );
        return gated(findings)
          .filter((f) => f.name === symbol)
          .map((f) => `${f.file} [${f.tier}]`);
      };

      expect(
        plant(
          `Subtract the instant from \`${symbol}\` first.`,
          "A duration to count down.",
        ),
        [
          "BLIND: the planted violation was not seen.",
          "",
          `With ${symbol} removed from both computed barrels, a member of the`,
          `published ${host.exported} documents an operation an author cannot`,
          "perform, which is the exact bug this gate exists to catch. Not seeing",
          "it means the scan is broken, not that the repo is clean.",
          "",
          "Check in order: the barrel entry points in the allowlist, the doc-range",
          "walk descending into MEMBERS (the reference is on a property, not the",
          "interface), and the code-form regexes.",
        ].join("\n"),
      ).toEqual([`${RECONSTRUCTION.file} [${RECONSTRUCTION.tier}]`]);

      // The control: the same source with no reference anywhere is clean, so the finding above came from the member's doc.
      expect(plant("Subtract the instant first.", "A duration.")).toEqual([]);
    });

    /**
     * Predicate 5's attachment and window, on constructed blocks because the
     * tree holds no instance of either shape today. Both fixes landed with the
     * finding count unchanged at 21, and an unchanged count is also exactly
     * what a fix that did nothing produces: only a fixture that would have come
     * out the other way tells the two apart.
     */
    const attachesIn = (block: string, name: string) => {
      const refs = codeFormRefs(block);
      const ref = refs.find((r) => r.name === name);
      if (!ref) throw new Error(`the fixture has no reference \`${name}\``);
      return attachedQualifier(block, refs, ref, TS_QUALIFIERS);
    };

    it("attaches a qualifier to its own reference, not to its neighbours", () => {
      // The specifier leads, so BOTH mentions sit inside the backward window the old rule already gave them and only attachment separates them.
      const block =
        "`@ksp-gonogo/data`'s `beta` is the shim, and `alpha` reads through it";
      expect(attachesIn(block, "beta"), "the specifier's own mention").toBe(
        true,
      );
      expect(
        attachesIn(block, "alpha"),
        "a mention with another reference standing between it and the specifier",
      ).toBe(false);
    });

    it("reads a qualifier that FOLLOWS the reference", () => {
      const block =
        "the read side of `useDataSeries`'s stream shim (`@ksp-gonogo/data`)";
      expect(
        attachesIn(block, "useDataSeries"),
        "the forward window is measured from the reference's END; measured from its start it stopped one character short of the slash",
      ).toBe(true);
    });
  });

  it("no published doc points outside the barrels beyond the debt list", () => {
    const now = tsDebtNow(TS_SCAN.findings);
    const over: string[] = [];
    for (const [file, tiers] of Object.entries(now)) {
      for (const [tier, count] of Object.entries(tiers)) {
        const allowed = DOC_DEBT[file]?.[tier as Tier] ?? 0;
        if (count > allowed) {
          over.push(`${file} [${tier}] ${count} > ${allowed} allowed`);
        }
      }
    }
    expect(
      over,
      [
        "A published doc comment points at a symbol no published barrel exports.",
        "",
        "A third-party author reading it is told about something they cannot",
        "import. Three ways out, best first:",
        "",
        "1. REWRITE THE SENTENCE so it does not point outside. This is the",
        "   default. If the reader cannot act on the mention, the doc should not",
        "   make them aware of it; where a published equivalent exists, name that",
        "   instead. `BufferedDataSource` said backfill goes through `queryRange`",
        "   or `useDataSeries`, and `queryRange` alone is both true and reachable.",
        "2. MOVE THE EXPORT onto the published barrel, if the doc is right that",
        "   the reader needs it.",
        "3. QUALIFY THE MENTION, for the narrow case where it is pure provenance",
        "   the reader benefits from knowing and could not act on either way.",
        "   Demoted from first on 2026-09-01, after 34 references were qualified",
        "   and the result read worse: a qualified mention still tells an author",
        "   about a thing they cannot have, and now tells them it has a name and",
        "   a home they cannot reach.",
        "",
        "Do NOT raise the debt count: it is shrink-only, and a raised number",
        "means new code just created the violation.",
        "",
        "See published-doc-reachability.allowlist.ts for the five predicates.",
      ].join("\n"),
    ).toEqual([]);
  });

  it("no published C# contract advertises a capability seam beyond the debt list", () => {
    const now: Record<string, number> = {};
    for (const f of CS_SCAN.findings) now[f.file] = (now[f.file] ?? 0) + 1;
    const over: string[] = [];
    for (const [file, count] of Object.entries(now)) {
      const allowed = CS_CAPABILITY_SEAM_DEBT[file] ?? 0;
      if (count > allowed) over.push(`${file} ${count} > ${allowed} allowed`);
    }
    expect(
      over,
      [
        "A published contract doc names a private type on a CAPABILITY SEAM.",
        "",
        "The seam is elected through the kernel, so the doc is describing an",
        "extension point to an author who cannot reference the assembly it names.",
        "That is the `IActionGroupsBackend` bug, and the C# isolation gate cannot",
        "see it: it reads ProjectReferences and this is a doc comment.",
        "",
        "Fix it by moving the named type into `Sitrep.Contract` (a contract change",
        "is free), or by qualifying the mention with its assembly if it really is",
        "provenance.",
      ].join("\n"),
    ).toEqual([]);
  });

  /**
   * The staleness direction. Nothing else here notices a debt entry whose
   * violation is already gone, so a fix elsewhere leaves the number behind and
   * the list can never reach zero by attrition: someone has to spot each dead
   * line by hand. `uplink-isolation` grew a dozen stale entries exactly this way
   * when publishing the render harness fixed a dozen files at a stroke.
   *
   * Derived from the same scan as the gate, so it has no upkeep of its own and
   * cannot itself go stale.
   */
  it("lists no debt that is already fixed", () => {
    const now = tsDebtNow(TS_SCAN.findings);
    const stale: string[] = [];
    for (const [file, tiers] of Object.entries(DOC_DEBT)) {
      for (const [tier, allowed] of Object.entries(tiers)) {
        const count = now[file]?.[tier] ?? 0;
        if (count < (allowed ?? 0)) {
          stale.push(`${file} [${tier}] allows ${allowed}, found ${count}`);
        }
      }
    }
    const csNow: Record<string, number> = {};
    for (const f of CS_SCAN.findings) csNow[f.file] = (csNow[f.file] ?? 0) + 1;
    for (const [file, allowed] of Object.entries(CS_CAPABILITY_SEAM_DEBT)) {
      const count = csNow[file] ?? 0;
      if (count < allowed) {
        stale.push(`${file} allows ${allowed}, found ${count}`);
      }
    }
    expect(
      stale,
      [
        "The debt list allows more than the scan finds.",
        "",
        "Good news: something fixed it. Lower the count(s) above, or delete the",
        "entry, so the list keeps telling the truth about what is left. A debt",
        "list that outlives its debt reads as work remaining and hides how close",
        "to zero this is.",
      ].join("\n"),
    ).toEqual([]);
  });

  describe("a {@link} on an author-facing export", () => {
    it("is seen when it names something no entry exports", () => {
      const planted: Record<string, string> = {
        "/planted/index.ts": 'export { shown } from "./impl";',
        "/planted/impl.ts": [
          "/** Evaluate it with {@link hidden}, as {@link shown} does. */",
          "export function shown() {}",
          "export function hidden() {}",
        ].join("\n"),
      };
      const options: ts.CompilerOptions = { noLib: true, noEmit: true };
      const host = ts.createCompilerHost(options);
      host.fileExists = (f) => f in planted;
      host.directoryExists = () => true;
      host.readFile = (f) => planted[f];
      host.getSourceFile = (f, target) =>
        f in planted
          ? ts.createSourceFile(f, planted[f], target, true)
          : undefined;
      const program = ts.createProgram(["/planted/index.ts"], options, host);
      expect(
        unimportableLinks(
          program,
          ["/planted/index.ts"],
          "/planted/",
          new Set(["shown"]),
        ),
      ).toEqual(["/planted/impl.ts: {@link hidden}"]);
    });

    it("names something an Uplink can import", () => {
      const programs = authorPrograms();
      const importable = new Set<string>();
      for (const { program, entries } of programs) {
        const checker = program.getTypeChecker();
        for (const entry of entries) {
          const sf = program.getSourceFile(entry);
          const module_ = sf && checker.getSymbolAtLocation(sf);
          if (!module_) continue;
          for (const ex of checker.getExportsOfModule(module_)) {
            importable.add(ex.getName());
          }
        }
      }
      expect(importable.size).toBeGreaterThan(1000);
      expect(
        programs.flatMap(({ program, entries, sources }) =>
          unimportableLinks(program, entries, sources, importable),
        ),
        "Name it without {@link}, or export it from an entry point an Uplink writes against.",
      ).toEqual([]);
    });
  });

  describe("the debt lists only ever shrink", () => {
    /**
     * The allowlist as it stood at the ratchet base, with the ref it came from
     * so a failure can quote it.
     *
     * `ratchetBaseRef` throws when no base can be reached. This used to catch
     * that and return `undefined`, which every caller below reads as "nothing
     * to diff", so an unreachable base turned all four checks into passes.
     * Undefined now means only that the checkout is the base or that the list
     * did not exist there, and `ratchet-base-ref.test.ts` grades the second
     * case.
     */
    function baseAllowlist():
      | { ref: string; lists: Record<string, unknown> }
      | undefined {
      const at = ratchetBaseRef();
      if (!at) return undefined;
      const source = sourceAtRatchetBase(at, ALLOWLIST_PATH);
      if (source === null) return undefined;
      const js = transformSync(source, { loader: "ts", format: "cjs" }).code;
      const module_ = { exports: {} as Record<string, unknown> };
      new Function("module", "exports", js)(module_, module_.exports);
      return { ref: at.ref, lists: module_.exports };
    }

    it("DOC_DEBT", () => {
      const at = baseAllowlist();
      const baseDebt = baseMapOf(
        at?.lists,
        "DOC_DEBT",
        (value): value is Partial<Record<Tier, number>> =>
          typeof value === "object" && value !== null,
      );
      if (!at || !baseDebt) return;
      const grown: string[] = [];
      for (const [file, tiers] of Object.entries(DOC_DEBT)) {
        for (const [tier, count] of Object.entries(tiers)) {
          const before = baseDebt[file]?.[tier as Tier] ?? 0;
          if ((count ?? 0) > before) {
            grown.push(`${file} [${tier}] ${before} -> ${count}`);
          }
        }
      }
      expect(
        grown,
        [
          `Debt may only be LOWERED, never raised, vs ${at.ref}.`,
          "",
          "Per-file AND per-tier on purpose: one file's fix must not pay for",
          "another file's regression, and a T1b instance appearing while three T2",
          "ones are fixed is the original bug coming back under cover of",
          "progress.",
        ].join("\n"),
      ).toEqual([]);
    });

    it("CS_CAPABILITY_SEAM_DEBT", () => {
      const at = baseAllowlist();
      const baseDebt = baseCounts(at?.lists, "CS_CAPABILITY_SEAM_DEBT");
      // Absent at the base: the list was seeded after it, so every entry is the
      // seed rather than growth. Graded from the next commit onwards.
      if (!at || !baseDebt) return;
      const grown = Object.entries(CS_CAPABILITY_SEAM_DEBT)
        .filter(([file, count]) => count > (baseDebt[file] ?? 0))
        .map(([file, count]) => `${file} ${baseDebt[file] ?? 0} -> ${count}`);
      expect(
        grown,
        `Capability-seam debt may only be LOWERED, never raised, vs ${at.ref}.`,
      ).toEqual([]);
    });

    /**
     * The debt lists shrink; the lists of what counts as debt do the opposite.
     * Dropping a name from any of these looks exactly like progress from every
     * other angle in this file: the scan stops finding it, its entries can be
     * deleted as cleared, and the shrink checks stop grading it. The suite goes
     * green by no longer asking the question.
     *
     * `uplink-isolation` has the same guard and it is there because clearing two
     * entries with a regex over the file matched the `FORBIDDEN_PACKAGES`
     * members too, and the full suite passed with a package silently unguarded.
     */
    it("the rule never narrows", () => {
      const at = baseAllowlist();
      if (!at) return;
      const base = at.lists;
      const narrowed: string[] = [];

      const compare = (
        label: string,
        before: readonly string[] | undefined,
        after: readonly string[],
      ) => {
        if (!before) return;
        const now = new Set(after);
        for (const name of before) {
          if (!now.has(name)) narrowed.push(`${label}: ${name}`);
        }
      };

      compare(
        "TIERS",
        base.TIERS ? Object.keys(base.TIERS as object) : undefined,
        Object.keys(TIERS),
      );
      compare(
        "PRIVATE_NPM_PACKAGES",
        baseStrings(base, "PRIVATE_NPM_PACKAGES"),
        PRIVATE_NPM_PACKAGES,
      );
      compare(
        "CS_PRIVATE_ASSEMBLIES",
        baseStrings(base, "CS_PRIVATE_ASSEMBLIES"),
        CS_PRIVATE_ASSEMBLIES,
      );
      compare(
        "PUBLISHED_PACKAGES",
        basePackageNames(base),
        PUBLISHED_PACKAGES.map((p) => p.name),
      );
      compare(
        "CS_CAPABILITY_ELECTION_PATTERNS",
        baseStrings(base, "CS_CAPABILITY_ELECTION_PATTERNS"),
        CS_CAPABILITY_ELECTION_PATTERNS,
      );

      expect(
        narrowed,
        [
          `The rule's SUBJECT narrowed vs ${at.ref}.`,
          "",
          "These lists may widen, never narrow. A doc pointing at a private",
          "package is unreadable to an outside author whether or not this file",
          "still names the package, and removing the name only stops the guard",
          "asking.",
          "",
          "If the violations are gone, lower the DEBT COUNTS and leave these",
          "lists alone so the next one is caught.",
        ].join("\n"),
      ).toEqual([]);
    });

    /**
     * Predicate 5 is the escape valve, so it is the list most likely to be
     * widened to make an inconvenient finding disappear. It may grow, but the
     * C# list must never acquire the informal patterns: "MOD-side" says where a
     * computation happens and not where a type lives, and adding it back marks
     * `ITargetApproachSolver` as qualified, which is measured and is how the two
     * lists came to be separate.
     */
    it("the C# qualifier list stays free of informal patterns", () => {
      const informal = CS_QUALIFIER_PATTERNS.filter(([source]) =>
        /-side|\bthe \(\?:app/.test(source),
      );
      expect(
        informal,
        [
          "An informal qualifier reached the C# list.",
          "",
          "Every doc comment in Sitrep.Contract is about the mod, so 'mod-side'",
          "and 'the host's' qualify nothing there. Adding one marks",
          "VesselTarget.cs's 'computed MOD-side by the elected",
          "ITargetApproachSolver' as provenance and drops the most important",
          "finding on this side of the tree.",
        ].join("\n"),
      ).toEqual([]);
    });
  });
});
