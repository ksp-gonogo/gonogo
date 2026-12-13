import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import browserslistToEsbuild from "browserslist-to-esbuild";
import { defineConfig, type PluginOption } from "vite";
import { localUplinks } from "./local-uplinks";
import { UPLINK_EXTERNAL_ENTRIES } from "./src/uplinks/externals/entries";
import { buildUplinkClientBundle } from "./uplink-bundle";
import { UPLINK_BUNDLE_TARGETS } from "./uplink-bundle-targets";
import { workspaceAliases } from "./workspaceAlias";

const workspaceAlias = workspaceAliases();

/** The hosted page-count site code, the one place it is set; the landing page reads the same file. */
const COUNT_SITE = (
  JSON.parse(
    readFileSync(
      resolve(__dirname, "../../docs/homepage/goatcounter.json"),
      "utf-8",
    ),
  ) as { site: string }
).site;

const pkg = JSON.parse(
  readFileSync(resolve(__dirname, "package.json"), "utf-8"),
) as { version: string };

/**
 * Extract a `export const NAME = "value";` string literal straight out of a
 * TS source file: no import, no build. A plain `import` here would resolve
 * through normal node_modules resolution to that package's built
 * `dist/index.js` (this file runs in raw Node, before the `resolve.alias`
 * below kicks in, that alias only rewires imports inside the app's own vite
 * module graph, not this config's own top-level imports), and `dist` is
 * gitignored: absent on a fresh checkout until `pnpm build` runs. Reading
 * the source as text keeps the "no build step needed before `pnpm dev`"
 * property the workspace-alias comment above already establishes.
 */
function readExportedStringConst(filePath: string, exportName: string): string {
  const src = readFileSync(filePath, "utf-8");
  const match = new RegExp(
    `export const ${exportName}(?::\\s*string)?\\s*=\\s*"([^"]+)"`,
  ).exec(src);
  if (!match) {
    throw new Error(
      `readExportedStringConst: could not find "export const ${exportName}" in ${filePath}`,
    );
  }
  return match[1];
}

/** The same trick for an integer constant. */
function readExportedNumberConst(filePath: string, exportName: string): number {
  const src = readFileSync(filePath, "utf-8");
  const match = new RegExp(
    `export const ${exportName}(?::\\s*number)?\\s*=\\s*(-?\\d+)`,
  ).exec(src);
  if (!match) {
    throw new Error(
      `readExportedNumberConst: could not find "export const ${exportName}" in ${filePath}`,
    );
  }
  return Number(match[1]);
}

// The app's compat identity: the values a runtime-loaded Uplink is gated
// against BEFORE `import()`. Single-sourced here and exposed to the app via
// `define` below AND written into the local registry fixture by the
// uplink-bundle plugin, so the host and the descriptor cannot drift. See
// src/uplinks/hostCompat.ts.
//   • apiVersion: core's `EXTENSION_API_VERSION`
//     (packages/core/src/uplinkVersionCompat.ts), the dedicated hand-managed
//     API-surface gate. Single-sourced from the same constant hostCompat.ts
//     gates on, so the two can never drift. NOT sitrep-sdk's package.json
//     version, which is unrelated to that gate's numbering.
//   • contractMajor / contractMinor: the C# `ContractVersion.Major`/`.Minor`
//     stamp (Sitrep.Contract's `ContractVersion`), read from the sdk's
//     `compat-versions.ts`. Both the host `define`s and the registry fixture
//     read them, so host and descriptor still agree.
const SDK_COMPAT_VERSIONS = resolve(
  __dirname,
  "../../mod/sitrep-sdk/src/compat-versions.ts",
);
const HOST_API_VERSION = readExportedStringConst(
  SDK_COMPAT_VERSIONS,
  "EXTENSION_API_VERSION",
);
// Read from the sdk, whose copy `contract-version-parity.test.ts` holds to the C# stamp.
const HOST_CONTRACT_MAJOR = readExportedNumberConst(
  SDK_COMPAT_VERSIONS,
  "CONTRACT_MAJOR",
);
const HOST_CONTRACT_MINOR = readExportedNumberConst(
  SDK_COMPAT_VERSIONS,
  "CONTRACT_MINOR",
);

// The app emits one standalone ESM "external-entry" chunk per shared package
// (src/uplinks/externals/*.ts). Each re-exports the app's OWN module, and; because
// a single Rollup build keeps every module in exactly one chunk, the chunk shares
// the app's singleton instance (core's registry Maps, React's dispatcher, the
// styled-components stylesheet). A runtime-loaded Uplink bundle built with these
// specifiers `external` resolves its bare imports to these chunks via the baked
// import map, registering into the SAME registry the app reads. Design §2.2.
const externalsDir = resolve(__dirname, "src/uplinks/externals");
const UPLINK_EXTERNALS: {
  specifier: string;
  entryName: string;
  file: string;
}[] = UPLINK_EXTERNAL_ENTRIES.map(([specifier, entryName]) => ({
  specifier,
  entryName,
  file: resolve(externalsDir, `${entryName}.ts`),
}));

// Build each Uplink client into a standalone ESM bundle with every shared package externalised, hash it, and write the local registry fixture the
/*
 * loader reads in Phase A. Runs at build only (`apply: "build"`) via buildStart,
 * so `public/uplinks/` is populated before Vite copies publicDir into dist.
 *
 * There is no static-import path for any of them: `main.tsx` registers every
 * Uplink ONLY through the runtime loader. So `pnpm dev` has no bundles and no
 * `registry.local.json` to read, and the loader quarantines the lot with
 * "registry unavailable", leaving their widgets out of the registry. Run a
 * build first if you need them in the dev server; the Playwright specs that
 * need a loaded Uplink point at `vite preview` for the same reason.
 */
const uplinkBundles = (): PluginOption => ({
  name: "gonogo-uplink-bundles",
  apply: "build",
  async buildStart() {
    const outDir = resolve(__dirname, "public/uplinks");
    mkdirSync(outDir, { recursive: true });

    const entries: Record<string, unknown>[] = [];
    for (const target of UPLINK_BUNDLE_TARGETS) {
      // The esbuild call lives in `uplink-bundle.ts`, shared with the
      // release-time bake (`scripts/bake-uplink-hash.ts`). Two bundlers with
      // their own options make the mod vouch for bytes this build never wrote,
      // and a hash that cannot match fails as tampering on every load.
      const { integrity } = await buildUplinkClientBundle({
        clientDir: target.clientDir,
        outFile: resolve(outDir, `${target.id}.client.js`),
      });
      const base = process.env.VITE_BASE_PATH ?? "/";
      entries.push({
        id: target.id,
        name: target.name,
        author: target.author,
        repo: target.repo,
        bundled: true,
        versions: [
          {
            version: pkg.version,
            minAppVersion: pkg.version,
            apiVersion: HOST_API_VERSION,
            contractMajor: HOST_CONTRACT_MAJOR,
            contractMinor: HOST_CONTRACT_MINOR,
            // Phase A: bundle is co-located under the app's own public/. Phase D
            // swaps this for the author's GitHub release-asset URL; the loader's
            // registry seam already treats bundleUrl as opaque.
            bundleUrl: `${base}uplinks/${target.id}.client.js`,
            integrity,
            /*
             * H_mod's slot in the index, and always null: the loader reads that
             * witness off the LIVE roster (`system.uplinks`), never from here,
             * because a hash the index supplies for itself is one party
             * agreeing with itself.
             *
             * `integrity` above is the value an armed mod vouches for. The two
             * are produced by the same bundler (`uplink-bundle.ts`), which is
             * what makes them equal and the pre-fetch reconciliation pass; see
             * bakedClientHash.test.ts for what holds that true.
             */
            expectedClientHash: null,
          },
        ],
      });
    }
    writeFileSync(
      resolve(outDir, "registry.local.json"),
      `${JSON.stringify({ generatedAt: BUILD_TIME, uplinks: entries }, null, 2)}\n`,
    );
    this.info?.(
      `gonogo-uplink-bundles: emitted ${entries.length} Uplink client bundle(s) + registry.local.json`,
    );
  },
});

// Bake a native <script type="importmap"> into index.html at build time, mapping
// each Uplink-external bare specifier to its emitted external-entry chunk URL.
// Follows the exact `versionMeta()` transformIndexHtml precedent below; only runs
// at build (the emitted chunks exist only in `dist`), which is half of why a
// loaded Uplink cannot link under `pnpm dev`. Design §2.2b / L1 (static-baked).
const uplinkImportMap = (): PluginOption => ({
  name: "gonogo-uplink-importmap",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler(html, ctx) {
      const base = process.env.VITE_BASE_PATH ?? "/";
      const imports: Record<string, string> = {};
      for (const ext of UPLINK_EXTERNALS) {
        // Match the ENTRY chunk specifically: a re-export entry can split into an
        // entry chunk plus an inner (CJS-interop) chunk that share the same
        // `name`; only the entry chunk carries the full named-export surface.
        const chunk = Object.values(ctx.bundle ?? {}).find(
          (c) => c.type === "chunk" && c.isEntry && c.name === ext.entryName,
        );
        if (chunk && chunk.type === "chunk") {
          imports[ext.specifier] = `${base}${chunk.fileName}`;
        }
      }
      const tag = `<script type="importmap">${JSON.stringify({ imports })}</script>`;
      return html.replace("</head>", `    ${tag}\n  </head>`);
    },
  },
});

/*
 * The same import map under `vite dev`, pointing each Uplink-external specifier
 * at its entry module instead of an emitted chunk. Vite serves those through
 * the module graph the app itself runs in, so a loaded bundle links to the
 * app's own registry, React and styled-components rather than a second copy.
 */
const uplinkDevImportMap = (): PluginOption => ({
  name: "gonogo-uplink-dev-importmap",
  apply: "serve",
  transformIndexHtml() {
    const base = process.env.VITE_BASE_PATH ?? "/";
    const imports = Object.fromEntries(
      UPLINK_EXTERNALS.map((ext) => [
        ext.specifier,
        `${base}src/uplinks/externals/${ext.entryName}.ts`,
      ]),
    );
    return [
      {
        tag: "script",
        attrs: { type: "importmap" },
        children: JSON.stringify({ imports }),
        injectTo: "head-prepend",
      },
    ];
  },
});

/*
 * RC-channel builds carry the run's whole label (e.g. "1.0.0-rc.41") so a
 * deployed station is distinguishable from the release it forked from, in the
 * hello handshake, the host's station chips, and the page meta tags.
 * compareVersions ignores the prerelease part, so rc and release of the same
 * base version interoperate silently; a bumped release shows the mismatch
 * banner.
 */
const VERSION = process.env.GONOGO_VERSION || pkg.version;

const CHANNEL = process.env.GONOGO_CHANNEL === "rc" ? "rc" : "app";

const BUILD_TIME = new Date().toISOString();

// A static host has no server-side routing: a direct hit on /station returns
// 404 because no station/index.html exists. A host that falls back to the
// 404.html beside the app boots the SPA from this byte-for-byte copy of
// index.html. The shared Pages site is not one: only its ROOT 404.html is a
// fallback and that belongs to the landing page, so the deploy writes each
// route out as a real file instead (scripts/pages-compose.mjs).
const spaFallback = (): PluginOption => ({
  name: "gonogo-spa-fallback",
  apply: "build",
  closeBundle() {
    const outDir = resolve(__dirname, "dist");
    const shell = resolve(outDir, "index.html");
    // A failed build leaves no shell, and throwing here would hide its real error.
    if (!existsSync(shell)) return;
    copyFileSync(shell, resolve(outDir, "404.html"));
  },
});

// Replace `%GONOGO_VERSION%` / `%GONOGO_BUILD_TIME%` placeholders in the HTML
// shell so the live page exposes the version as meta tags. Lets operators
// confirm a deploy without opening dev-tools.
const versionMeta = (): PluginOption => ({
  name: "gonogo-version-meta",
  transformIndexHtml(html) {
    return html
      .replaceAll("%GONOGO_VERSION%", VERSION)
      .replaceAll("%GONOGO_BUILD_TIME%", BUILD_TIME);
  },
});

/**
 * Lets styled-components add rules through the browser's rule list in a built page. It otherwise
 * adds each rule as a text node of its own, which costs several times as long when a layout
 * mounts, because it only chooses the rule list for itself where `process` exists and a built page
 * has none. The dev server keeps the text nodes, which the browser's style inspector can edit.
 */
const fastStyleInsertion = (): PluginOption => ({
  name: "gonogo-fast-style-insertion",
  apply: "build",
  config: () => ({ define: { SC_DISABLE_SPEEDY: "false" } }),
});

export default defineConfig({
  plugins: [
    /*
     * The prediction worker imports the Sitrep SDK's barrel, which holds React
     * components. The dev server's refresh wrapper reads `window` as each loads,
     * which a Worker does not have, so with it on those files no prediction
     * could start under `pnpm dev`. The SDK's components are left out of refresh
     * and reload the page when edited.
     */
    react({ exclude: [/[\\/]mod[\\/]sitrep-sdk[\\/]src[\\/].*\.[jt]sx$/] }),
    versionMeta(),
    uplinkBundles(),
    uplinkImportMap(),
    uplinkDevImportMap(),
    localUplinks({
      host: {
        apiVersion: HOST_API_VERSION,
        contractMajor: HOST_CONTRACT_MAJOR,
        contractMinor: HOST_CONTRACT_MINOR,
      },
      appVersion: pkg.version,
    }),
    spaFallback(),
    fastStyleInsertion(),
  ],
  resolve: { alias: workspaceAlias },
  build: {
    // Transpile the bundle for the supported matrix in `.browserslistrc`.
    target: browserslistToEsbuild(),
    rollupOptions: {
      // FINDING (R1 spike): Rollup tree-shakes re-exports of `export * from "X"`
      // that no in-build consumer imports: so a singleton the app never uses
      // directly (e.g. core's `AugmentSlot`) would be dropped from the
      // external-entry chunk, and a runtime Uplink that needs it fails to link
      // ("does not provide an export named 'AugmentSlot'"). "strict" preserves the
      // full external-entry export signature for runtime importers Rollup can't see.
      preserveEntrySignatures: "strict",
      // Emit the app entry PLUS one external-entry chunk per shared package. Rollup
      // keeps each shared module in a single chunk, so these re-export the app's
      // singletons rather than duplicating them.
      input: {
        index: resolve(__dirname, "index.html"),
        ...Object.fromEntries(
          UPLINK_EXTERNALS.map((e) => [e.entryName, e.file]),
        ),
      },
    },
  },
  base: process.env.VITE_BASE_PATH ?? "/",
  // Bind to 0.0.0.0 so phones / second laptops on the same LAN can hit the
  // dev server at http://<host-lan-ip>:5173. Vite prints both the local and
  // network URLs at startup. Default is 127.0.0.1, which is why station
  // devices couldn't reach the dev build over wifi.
  server: { host: true },
  // Same LAN-binding rationale as `server`: `pnpm play` serves the
  // production build via `vite preview`, and a phone on the wifi
  // needs to reach `http://<host-lan-ip>:4173/station?host=...`
  // when not using the deployed github.io page directly.
  preview: { host: true },
  define: {
    __GONOGO_VERSION__: JSON.stringify(VERSION),
    __GONOGO_BUILD_TIME__: JSON.stringify(BUILD_TIME),
    __GONOGO_CHANNEL__: JSON.stringify(CHANNEL),
    __GONOGO_COUNT_SITE__: JSON.stringify(COUNT_SITE),
    // The C# contract's half of the app's Uplink-compat identity; read by
    // src/uplinks/hostCompat.ts and gated against a descriptor's declared
    // versions before any bundle is loaded. apiVersion needs no define:
    // hostCompat.ts imports EXTENSION_API_VERSION directly from @ksp-gonogo/core.
    __GONOGO_CONTRACT_MAJOR__: JSON.stringify(HOST_CONTRACT_MAJOR),
    __GONOGO_CONTRACT_MINOR__: JSON.stringify(HOST_CONTRACT_MINOR),
  },
});
