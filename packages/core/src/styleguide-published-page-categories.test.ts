// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  categoryFaults,
  gradePlant,
  grownUnpaged,
  type PageCategories,
  scanCategoriesInUse,
} from "./published-page-categories.scan";
import {
  baseStringLists,
  ratchetBaseRef,
  readJsonObject,
  sourceAtRatchetBase,
} from "./ratchetBaseRef";

/**
 * Every `@category` a published export carries has a page on the Uplink
 * reference site. The site writes one page per category it has a module for, so
 * an export in any other category ships with no page.
 *
 * `published-page-categories.json` names, for each specifier an author imports,
 * the categories with a page (`pages`) and those without one yet (`unpaged`,
 * which only shrinks). The docs build reads the same file out of the commit it
 * documents and fails when a category under `pages` has no page there, so a name
 * goes under `pages` together with its page module in the uplink-dev-docs
 * repository.
 */

const LISTS_PATH = "packages/core/src/published-page-categories.json";
const REPO_ROOT = join(import.meta.dirname, "..", "..", "..");

function pageCategories(parsed: Record<string, unknown>): PageCategories {
  const pages = baseStringLists(parsed, "pages");
  const unpaged = baseStringLists(parsed, "unpaged");
  if (!pages || !unpaged) {
    throw new Error(`${LISTS_PATH} needs a \`pages\` and an \`unpaged\` map`);
  }
  return { pages, unpaged };
}

const LISTS = pageCategories(readJsonObject(join(REPO_ROOT, LISTS_PATH)));
const IN_USE = scanCategoriesInUse();

describe("published exports are in a category with a reference page", () => {
  it("grades the planted package before the tree", () => {
    expect(
      gradePlant(),
      "BLIND: the planted export in an unlisted category, the one on an unlisted entry point and the listed category nothing carries must all fail, and the paged one must not",
    ).toEqual(["planted: Made up", "planted/other: Planted", "planted: Gone"]);
    expect(
      grownUnpaged({ planted: ["Old"] }, { planted: ["Old", "New"] }),
      "BLIND: a category added to the unpaged list must be reported",
    ).toEqual(["planted: New"]);
  });

  it("reads the categories of every published package", () => {
    const specifiers = [...IN_USE.keys()];
    for (const specifier of [
      "@ksp-gonogo/sitrep-sdk",
      "@ksp-gonogo/sitrep-sdk/maths",
      "@ksp-gonogo/ui-kit",
      "@ksp-gonogo/uplink-tools",
    ]) {
      expect(specifiers).toContain(specifier);
    }
    expect(
      [...IN_USE.values()].reduce((sum, found) => sum + found.size, 0),
    ).toBeGreaterThan(80);
  });

  it("finds a page for every category in use, and a use for every category listed", () => {
    const faults = categoryFaults(IN_USE, LISTS).map(
      ({ specifier, category, message }) =>
        `  ${specifier} @category ${category} ${message}`,
    );
    expect(
      faults,
      `${faults.length} @category fault(s). Use a category that has a page, or add its page module to uplink-dev-docs under reference/pages/ and list it under \`pages\` in ${LISTS_PATH}:\n${faults.join("\n")}`,
    ).toEqual([]);
  });

  it("never adds a category to the unpaged list", () => {
    const at = ratchetBaseRef();
    if (!at) return;
    const source = sourceAtRatchetBase(at, LISTS_PATH);
    if (source === null) return;
    const before = pageCategories(JSON.parse(source));
    const grown = grownUnpaged(before.unpaged, LISTS.unpaged);
    expect(
      grown,
      `the unpaged list gained entries since ${at.ref}. Write the page instead:\n  ${grown.join("\n  ")}`,
    ).toEqual([]);
  });
});
