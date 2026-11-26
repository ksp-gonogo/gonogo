// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every Uplink manifest the mod builds either is bundled into the mod or names
 * itself, since the mod refuses a manifest built against this contract that is
 * neither. Read from the tracked C# sources, the way the mod sees them.
 */

const ROOT = join(import.meta.dirname, "..", "..", "..");
const OPENER = ["new ", "UplinkManifest"].join("");

/** Each manifest initialiser in `source`, from its opening brace to the brace that closes it. */
function manifestsIn(source: string): string[] {
  const found: string[] = [];
  for (
    let at = source.indexOf(OPENER);
    at >= 0;
    at = source.indexOf(OPENER, at + 1)
  ) {
    const open = source.indexOf("{", at);
    if (open < 0) break;
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "{") depth++;
      if (source[i] === "}") depth--;
      if (depth === 0) {
        found.push(source.slice(open, i + 1));
        break;
      }
    }
  }
  return found;
}

/** Whether a manifest initialiser is bundled or sets a name of its own. */
const namesOrBundles = (manifest: string): boolean =>
  /\bBundled\s*=\s*true\b/.test(manifest) || /\bName\s*=\s*\S/.test(manifest);

const sources = execFileSync("git", ["ls-files", "--", "mod/*.cs"], {
  cwd: ROOT,
  encoding: "utf8",
})
  .split("\n")
  .filter(
    (path) =>
      path &&
      !/(^|\/)[^/]*Tests?\//.test(path) &&
      !path.includes("TestSupport/"),
  );

describe("every Uplink manifest the mod builds can load", () => {
  it("reads the mod's own manifests", () => {
    const counted = sources.reduce(
      (n, path) =>
        n + manifestsIn(readFileSync(join(ROOT, path), "utf8")).length,
      0,
    );
    expect(counted).toBeGreaterThan(20);
  });

  it("finds none that is neither bundled nor named", () => {
    const unnamed = sources.flatMap((path) =>
      manifestsIn(readFileSync(join(ROOT, path), "utf8"))
        .filter((manifest) => !namesOrBundles(manifest))
        .map(() => path),
    );
    expect(unnamed).toEqual([]);
  });

  it("would see a planted manifest that is neither", () => {
    const planted = `var m = ${OPENER} { Id = "x", Version = "1.0.0", Channels = new List<ChannelDeclaration> { } };`;
    expect(manifestsIn(planted).filter((m) => !namesOrBundles(m))).toHaveLength(
      1,
    );
    const bundled = planted.replace('Id = "x",', 'Id = "x", Bundled = true,');
    expect(manifestsIn(bundled).filter((m) => !namesOrBundles(m))).toHaveLength(
      0,
    );
  });
});
