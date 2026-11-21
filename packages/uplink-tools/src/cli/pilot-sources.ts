import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * The sdk's `/maths` subpath as a path esbuild inlines. esbuild treats every
 * subpath of a package named in `external` as external too, and nothing in the
 * app's import map resolves `/maths`, so without this the page bundle and every
 * pilot would keep a bare specifier that fails at import time.
 */
export function sdkMathsAlias(clientDir: string): Record<string, string> {
  for (let dir = clientDir; ; dir = dirname(dir)) {
    const pkgDir = join(dir, "node_modules", "@ksp-gonogo", "sitrep-sdk");
    const manifest = join(pkgDir, "package.json");
    if (existsSync(manifest)) {
      const parsed = readJson(manifest);
      const exports = isRecord(parsed) ? parsed.exports : undefined;
      const exported = isRecord(exports) ? exports["./maths"] : undefined;
      const target = isRecord(exported) ? exported.import : exported;
      return typeof target === "string"
        ? { "@ksp-gonogo/sitrep-sdk/maths": resolve(pkgDir, target) }
        : {};
    }
    if (dirname(dir) === dir) return {};
  }
}

/**
 * The pilots a client package declares under `gonogo.pilots` in its
 * package.json, as pilot id to entry file. Each is bundled with every import
 * inlined, because the prediction worker that loads it sees no import map.
 */
export function readPilotEntries(clientDir: string): Record<string, string> {
  const file = join(clientDir, "package.json");
  if (!existsSync(file)) return {};
  const pkg = readJson(file);
  const gonogo = isRecord(pkg) ? pkg.gonogo : undefined;
  const pilots = isRecord(gonogo) ? gonogo.pilots : undefined;
  if (pilots === undefined) return {};
  if (
    !isRecord(pilots) ||
    Object.values(pilots).some((entry) => typeof entry !== "string")
  ) {
    throw new Error(
      `"gonogo.pilots" in ${file} must map each pilot id to the file that exports its pilot, e.g. { "my.pilot": "src/pilot/entry.ts" }`,
    );
  }
  return Object.fromEntries(
    Object.entries(pilots).map(([id, entry]) => [id, String(entry)]),
  );
}

/**
 * Builds each declared pilot self-contained and returns the statement that
 * leaves their sources, by pilot id, where `registerPilot` reads them. A bare
 * specifier left in a pilot's output would fail inside the worker, so one is an
 * error here.
 */
export async function buildPilotSources(
  build: typeof import("esbuild").build,
  clientDir: string,
  pilots: Record<string, string>,
  alias: Record<string, string>,
): Promise<string> {
  const sources: Record<string, string> = {};
  for (const [id, entry] of Object.entries(pilots)) {
    const file = resolve(clientDir, entry);
    if (!existsSync(file)) {
      throw new Error(`pilot "${id}" names ${file}, which does not exist`);
    }
    const result = await build({
      entryPoints: [file],
      absWorkingDir: clientDir,
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: "es2022",
      legalComments: "none",
      alias,
      logLevel: "warning",
    });
    const text = result.outputFiles?.[0]?.text ?? "";
    const bare = [
      ...new Set(
        [
          ...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)"([^"./][^"]*)"/g),
        ].map((match) => match[1]),
      ),
    ];
    if (bare.length > 0) {
      throw new Error(
        `pilot "${id}" still imports ${bare.join(", ")} after bundling. A pilot runs in a worker with no import map, so everything it imports must be bundled into it.`,
      );
    }
    sources[id] = text;
  }
  if (Object.keys(sources).length === 0) return "";
  return `globalThis.__GONOGO_PILOT_SOURCES__ = Object.assign(globalThis.__GONOGO_PILOT_SOURCES__ ?? {}, ${JSON.stringify(sources)});\n`;
}
