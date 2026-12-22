import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import {
  compilerOptions,
  type EntryPoint,
  publishedEntryPoints,
} from "./published-entry-points";

/**
 * The scan behind `styleguide-published-page-categories.test.ts`: the
 * `@category` names the exports of each published entry point carry, keyed by
 * the specifier an author imports them from.
 *
 * The reference site writes one page per category of a specifier, so an export
 * is on a page only when its own specifier has a page for its category. An
 * export is counted under the first entry point of its package that exports it,
 * and under no package but the one that declares it, which is where the site
 * documents it.
 */

const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

/** Category names by specifier, each with one export that carries it. */
export type CategoriesInUse = Map<string, Map<string, string>>;

/** The committed lists: the categories the site has a page for, and the ones it does not have one for yet. */
export interface PageCategories {
  pages: Readonly<Record<string, readonly string[]>>;
  unpaged: Readonly<Record<string, readonly string[]>>;
}

export interface CategoryFault {
  specifier: string;
  category: string;
  /** What is wrong, in words that say what to do. */
  message: string;
}

/** `@ksp-gonogo/sitrep-sdk` and `./maths` as `@ksp-gonogo/sitrep-sdk/maths`. */
export const specifierOf = ({
  pkg,
  subpath,
}: Pick<EntryPoint, "pkg" | "subpath">): string =>
  subpath === "." ? pkg : `${pkg}/${subpath.slice(2)}`;

/** Records under `into` every category the exports of `entryFile` carry, skipping symbols already in `seen`. */
export function categoriesOfEntry(
  program: ts.Program,
  entryFile: string,
  seen: Set<ts.Symbol>,
  declaredElsewhere: (file: string) => boolean,
): Map<string, string> {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(entryFile);
  if (!sf) throw new Error(`the program has no ${entryFile}`);
  const moduleSymbol = checker.getSymbolAtLocation(sf);
  const found = new Map<string, string>();
  if (!moduleSymbol) return found;
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(exported)
        : exported;
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const files = (symbol.declarations ?? []).map(
      (d) => d.getSourceFile().fileName,
    );
    const notOurs = (file: string) =>
      declaredElsewhere(file) || file.includes("/node_modules/");
    if (files.length > 0 && files.every(notOurs)) continue;
    for (const tag of symbol.getJsDocTags(checker)) {
      if (tag.name !== "category") continue;
      const name = ts.displayPartsToString(tag.text).trim();
      if (!found.has(name)) found.set(name, exported.name);
    }
  }
  return found;
}

/** The categories in use at every author entry point of every published package. */
export function scanCategoriesInUse(root = REPO_ROOT): CategoriesInUse {
  const entries = publishedEntryPoints(root);
  const dirs = [...new Set(entries.map((e) => e.dir))];
  const ownerOf = (file: string): string | undefined => {
    const rel = relative(root, file).split(sep).join("/");
    return dirs.find((dir) => rel.startsWith(`${dir}/`));
  };
  const inUse: CategoriesInUse = new Map();
  for (const dir of dirs) {
    const own = entries.filter((e) => e.dir === dir);
    const program = ts.createProgram(
      own.map((e) => join(root, dir, e.file)),
      compilerOptions(dir, root),
    );
    const seen = new Set<ts.Symbol>();
    for (const entry of own) {
      const found = categoriesOfEntry(
        program,
        join(root, dir, entry.file),
        seen,
        (file) => {
          const owner = ownerOf(file);
          return owner !== undefined && owner !== dir;
        },
      );
      // An entry that adds no export of its own needs no page of its own.
      if (found.size > 0) inUse.set(specifierOf(entry), found);
    }
  }
  return inUse;
}

/** Every category in use that neither list names, and every listed one nothing uses. */
export function categoryFaults(
  inUse: CategoriesInUse,
  { pages, unpaged }: PageCategories,
): CategoryFault[] {
  const faults: CategoryFault[] = [];
  for (const [specifier, categories] of inUse) {
    const paged = new Set(pages[specifier] ?? []);
    const owed = new Set(unpaged[specifier] ?? []);
    const known = specifier in pages || specifier in unpaged;
    for (const [category, example] of categories) {
      if (paged.has(category) && owed.has(category)) {
        faults.push({
          specifier,
          category,
          message: "is listed both as a page and as unpaged: keep one",
        });
      }
      if (paged.has(category) || owed.has(category)) continue;
      faults.push({
        specifier,
        category,
        message: known
          ? `has no reference page (${example} carries it)`
          : `is on an entry point with no reference page at all (${example} carries it)`,
      });
    }
  }
  for (const list of [pages, unpaged]) {
    for (const [specifier, categories] of Object.entries(list)) {
      for (const category of categories) {
        if (inUse.get(specifier)?.has(category)) continue;
        faults.push({
          specifier,
          category,
          message: "is listed, and no export carries it: remove it",
        });
      }
    }
  }
  return faults;
}

/** The unpaged categories in `after` that `before` does not hold, as `specifier: category`. */
export function grownUnpaged(
  before: PageCategories["unpaged"],
  after: PageCategories["unpaged"],
): string[] {
  return Object.entries(after).flatMap(([specifier, categories]) =>
    categories
      .filter((category) => !before[specifier]?.includes(category))
      .map((category) => `${specifier}: ${category}`),
  );
}

/**
 * A planted package read by the same functions, against lists that know only
 * its `Planted` category: `stray` sits in a category with no page, and
 * `unnamed` on an entry point no list names.
 */
export function gradePlant(): string[] {
  const dir = join(dirname(REPO_ROOT), "__page_categories_plant__");
  const root = join(dir, "index.ts");
  const other = join(dir, "other.ts");
  const tagged = (category: string, name: string) =>
    `/**\n * Planted.\n *\n * @category ${category}\n */\nexport const ${name} = 1;\n`;
  const planted = new Map([
    [root, tagged("Planted", "paged") + tagged("Made up", "stray")],
    [other, tagged("Planted", "unnamed")],
  ]);
  const host = ts.createCompilerHost({});
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => {
    const text = planted.get(name);
    return text === undefined
      ? getSourceFile(name, version)
      : ts.createSourceFile(name, text, version);
  };
  host.fileExists = (name) => planted.has(name) || ts.sys.fileExists(name);
  host.readFile = (name) => planted.get(name) ?? ts.sys.readFile(name);
  const program = ts.createProgram([root, other], { noEmit: true }, host);
  const seen = new Set<ts.Symbol>();
  const inUse: CategoriesInUse = new Map([
    ["planted", categoriesOfEntry(program, root, seen, () => false)],
    ["planted/other", categoriesOfEntry(program, other, seen, () => false)],
  ]);
  const lists = { pages: { planted: ["Planted", "Gone"] }, unpaged: {} };
  return categoryFaults(inUse, lists).map(
    (fault) => `${fault.specifier}: ${fault.category}`,
  );
}
