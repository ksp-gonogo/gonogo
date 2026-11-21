import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { UPLINK_BUNDLE_EXTERNALS } from "@ksp-gonogo/sitrep-sdk/uplink-externals";
import { bakeUplink, findUplinkDir } from "../../../cli/bake";
import { sdkMathsAlias } from "../../../cli/pilot-sources";
import { CheckUnableError } from "../../program";
import { slotUsesIn, unknownSlotUses } from "../../slots";
import type { CheckContext, FixableFinding, Rule } from "../../types";

const GROUP = "bake";

/** The three files `bake` writes into the plugin, by the name each has under `mod/`. */
const BAKED_FILES = [
  "Provenance.g.cs",
  "ClientSource.g.cs",
  "ExpectedClientHash.g.cs",
];

/*
 * Builds the client the way `bundle` builds it and writes the bytes to `outFile`.
 * It runs in a child process because esbuild's plugin API is asynchronous and a
 * rule answers synchronously; the options are the ones `bundle` passes. esbuild
 * writes each module's path, relative to the working directory, into the output,
 * so the hash depends on where the build runs: from the client directory, as the
 * package scripts do. Pilots declared under `gonogo.pilots` are built and
 * prefixed the way `bundle` does it.
 */
const BUILD_SCRIPT = `
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [esbuildEntry, entry, outFile, externalJson, aliasJson] = process.argv.slice(1);
const loaded = await import(pathToFileURL(esbuildEntry).href);
const esbuild = loaded.default ?? loaded;
const cssInject = {
  name: "gonogo-css-inject",
  setup(build) {
    build.onLoad({ filter: /\\.css$/ }, (args) => ({
      loader: "js",
      contents:
        'if (typeof document !== "undefined") {' +
        "const s = document.createElement('style');" +
        "s.textContent = " + JSON.stringify(readFileSync(args.path, "utf8")) + ";" +
        "document.head.appendChild(s);}",
    }));
  },
};
const result = await esbuild.build({
  entryPoints: [entry],
  outfile: outFile,
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  external: JSON.parse(externalJson),
  alias: JSON.parse(aliasJson),
  logLevel: "silent",
  plugins: [cssInject],
});
const pilots = JSON.parse(readFileSync("package.json", "utf8")).gonogo?.pilots ?? {};
const sources = {};
for (const [id, file] of Object.entries(pilots)) {
  const built = await esbuild.build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    legalComments: "none",
    alias: JSON.parse(aliasJson),
    logLevel: "silent",
  });
  sources[id] = built.outputFiles[0].text;
}
const prefix = Object.keys(sources).length === 0 ? "" :
  "globalThis.__GONOGO_PILOT_SOURCES__ = Object.assign(globalThis.__GONOGO_PILOT_SOURCES__ ?? {}, " + JSON.stringify(sources) + ");\\n";
writeFileSync(outFile, Buffer.concat([Buffer.from(prefix, "utf8"), Buffer.from(result.outputFiles[0].contents)]));
`;

function esbuildEntry(clientDir: string): string {
  const here = fileURLToPath(import.meta.url);
  for (const from of [join(clientDir, "package.json"), here]) {
    try {
      return createRequire(from).resolve("esbuild");
    } catch {
      // Not installed there: try the next place.
    }
  }
  throw new CheckUnableError(
    "esbuild is not installed. The bake group builds the client with it in memory, and it is a peer of this package:\n  npm i -D esbuild",
  );
}

export type BuildClient = (
  clientDir: string,
  outFile: string,
) => { ok: true } | { ok: false; message: string };

/** The client's bundle written to `outFile`, built by esbuild in a child process. */
export const buildClient: BuildClient = (clientDir, outFile) => {
  const entry = join(clientDir, "src", "index.ts");
  if (!existsSync(entry)) {
    return {
      ok: false,
      message: `${entry} does not exist, so there is no client to bundle. bundle's default entry is src/index.ts.`,
    };
  }
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      BUILD_SCRIPT,
      esbuildEntry(clientDir),
      entry,
      outFile,
      JSON.stringify([...UPLINK_BUNDLE_EXTERNALS]),
      JSON.stringify(sdkMathsAlias(clientDir)),
    ],
    { encoding: "utf8", cwd: clientDir },
  );
  if (result.status === 0) return { ok: true };
  return {
    ok: false,
    message: (result.stderr || result.stdout || "esbuild failed")
      .trim()
      .split("\n")[0],
  };
};

function writeAtomic(path: string, content: string) {
  const temp = `${path}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, path);
}

/** What `bake` would write for the client as it builds now: the content of each file by name. */
function expectedBake(
  uplinkDir: string,
  clientDir: string,
  build: BuildClient,
): { files: Map<string, string> } | { failed: string } {
  const scratch = mkdtempSync(join(tmpdir(), "uplink-bake-check-"));
  try {
    mkdirSync(join(scratch, "client"), { recursive: true });
    mkdirSync(join(scratch, "mod"), { recursive: true });
    cpSync(join(uplinkDir, "uplink.json"), join(scratch, "uplink.json"));
    if (existsSync(join(clientDir, "package.json"))) {
      cpSync(
        join(clientDir, "package.json"),
        join(scratch, "client", "package.json"),
      );
    }
    let declared: unknown;
    try {
      declared = JSON.parse(
        readFileSync(join(uplinkDir, "uplink.json"), "utf8"),
      );
    } catch {
      declared = {};
    }
    const client = Reflect.get(Object(declared), "client");
    const hasClient =
      typeof Reflect.get(Object(client), "url") === "string" &&
      Reflect.get(Object(client), "url") !== "";
    let bundle: string | undefined;
    if (hasClient) {
      bundle = join(scratch, "bundle.js");
      const built = build(clientDir, bundle);
      if (!built.ok) return { failed: built.message };
    }
    try {
      bakeUplink({ uplinkDir: scratch, bundle, devPath: "" });
    } catch (err) {
      throw new CheckUnableError(
        err instanceof Error ? err.message : String(err),
      );
    }
    const files = new Map<string, string>();
    for (const name of BAKED_FILES) {
      const file = join(scratch, "mod", name);
      if (existsSync(file)) files.set(name, readFileSync(file, "utf8"));
    }
    return { files };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const hashOf = (source: string): string | undefined =>
  /Value = "([^"]*)"/.exec(source)?.[1];

export function bakeRule(build: BuildClient = buildClient): Rule {
  return {
    id: "bake/stale",
    group: GROUP,
    check({ clientDir }: CheckContext): FixableFinding[] {
      const uplinkDir = findUplinkDir(clientDir);
      if (!uplinkDir || !existsSync(join(uplinkDir, "mod"))) return [];
      const expected = expectedBake(uplinkDir, clientDir, build);
      if ("failed" in expected) {
        return [
          {
            rule: "bake/bundle-failed",
            severity: "error",
            file: join(clientDir, "src", "index.ts"),
            line: 1,
            message: `The client does not bundle, so the hash the plugin should vouch for cannot be worked out: ${expected.failed}`,
            fixable: false,
            fix: "Run `uplink-tools bundle` and fix what it reports.",
          },
        ];
      }
      const out: FixableFinding[] = [];
      for (const [name, content] of expected.files) {
        const path = join(uplinkDir, "mod", name);
        if (!existsSync(path)) {
          out.push({
            rule: "bake/missing",
            severity: "warning",
            file: path,
            line: 1,
            message: `${name} has not been written here, and the plugin does not compile without it.`,
            fixable: true,
            fix: "Run `uplink-tools bundle` then `uplink-tools bake --bundle <file>`, or `release`.",
            apply: () => writeAtomic(path, content),
          });
          continue;
        }
        // A build past its published version bakes a dev path on purpose, so it is the hash that says whether the file is stale.
        const committed = readFileSync(path, "utf8").replace(
          /DevPath = "[^"]*";/,
          'DevPath = "";',
        );
        if (committed === content) continue;
        const vouches = hashOf(committed);
        const detail =
          name === "ExpectedClientHash.g.cs"
            ? vouches
              ? ` The plugin vouches for ${vouches} and the client now builds to ${hashOf(content)}, so the app would refuse the client as tampered with.`
              : ` The plugin carries no hash yet, which is expected until the first release; the client builds to ${hashOf(content)}.`
            : "";
        out.push({
          rule: "bake/stale",
          severity: "error",
          file: path,
          line: 1,
          message: `${name} is not what bake writes for this client as it builds now.${detail}`,
          fixable: true,
          fix: "Run `uplink-tools release`, or `uplink-tools bundle` then `uplink-tools bake --bundle <file>`. The files bake writes are never committed: the scaffold's .gitignore lists them.",
          apply: () => writeAtomic(path, content),
        });
      }
      for (const name of BAKED_FILES) {
        const path = join(uplinkDir, "mod", name);
        if (expected.files.has(name) || !existsSync(path)) continue;
        out.push({
          rule: "bake/stale",
          severity: "error",
          file: path,
          line: 1,
          message: `${name} is still here, and bake no longer writes it: uplink.json declares no client.url, so the plugin would announce a client the Uplink does not have.`,
          fixable: true,
          fix: "Run `uplink-tools bake`, which removes it.",
          apply: () => rmSync(path),
        });
      }
      return out;
    },
  };
}

/**
 * Reads the slot ids the built bundle names, which is what the app loads, so a
 * stale bundle or a slot assembled by the build is judged as well as the source.
 */
export function bundleSlotRule(build: BuildClient = buildClient): Rule {
  return {
    id: "bake/bundle-slot-unknown",
    group: GROUP,
    check({ clientDir, scan, ts }: CheckContext): FixableFinding[] {
      if (!ts || scan.knownSlots.length === 0) return [];
      const scratch = mkdtempSync(join(tmpdir(), "uplink-slot-check-"));
      try {
        const outFile = join(scratch, "bundle.js");
        const built = build(clientDir, outFile);
        // bake/bundle-failed already reports a client that does not build
        if (!built.ok) return [];
        const text = readFileSync(outFile, "utf8");
        const file = ts.createSourceFile(
          outFile,
          text,
          ts.ScriptTarget.Latest,
          true,
        );
        const bundled = slotUsesIn(ts, file);
        const known = [...scan.knownSlots, ...bundled.declared];
        return unknownSlotUses(bundled.uses, known).map(({ use, message }) => ({
          rule: "bake/bundle-slot-unknown",
          severity: "error",
          file: join(clientDir, "src", "index.ts"),
          line: 1,
          message: `The bundle: ${message}`,
          fixable: false,
          fix: "Name a slot the installed sdk declares, rebuild with `uplink-tools bundle`, then run check again.",
        }));
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  };
}

export const bakeRules: readonly Rule[] = [bakeRule(), bundleSlotRule()];
