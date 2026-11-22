/**
 * Data for the uplink-isolation ratchet (`uplink-isolation.test.ts`). Pure data
 * module, no test logic, so the shrink-only check can load this file's content at
 * an arbitrary git ref without pulling in vitest or the scan machinery. Same
 * split-module shape as `uplink-boundary.allowlist.ts`.
 *
 * This guard runs the opposite direction to `uplink-boundary`. That one stops the
 * app naming a mod. This one stops a mod reaching into the app, which nothing
 * checked until 2026-08-18, because the name `uplink-boundary` read as though it
 * covered both and so nobody looked.
 *
 * What an uplink may import is the published surface, plus the genuinely
 * third-party runtime singletons:
 *
 *   `@ksp-gonogo/sitrep-sdk`, `@ksp-gonogo/ui-kit`, `react`, `styled-components`
 *
 * Everything else in this repo is forbidden because an outside author cannot
 * obtain it. `core`, `ui`, `components`, `data`, `logger`, `sitrep-client` and
 * `test-utils` are all `private: true` and unpublished, so there is nothing to
 * install, nothing to typecheck against, and no way to build. So are the Uplinks
 * themselves, which is why one Uplink may not import another.
 *
 * The app does bake an import map (`packages/app/src/uplinks/externals/`) that
 * resolves all of those specifiers at runtime to its singleton chunks, and that
 * mechanism is load-bearing for widget registration. It is not a licence to
 * import them: it fixes runtime resolution only, and says nothing about how an
 * author outside this repo builds in the first place.
 *
 * There is no first-party exemption. Some Uplinks ship bundled with the mod,
 * which changes how they are distributed and not what they may import. Every
 * Uplink here is meant to be a working example of what an outside author can
 * build.
 *
 * Every entry here is debt and the list is SHRINK-ONLY. Fix one by re-pointing the
 * import at a published package, or by moving the export into one, then delete
 * the line. Never add one.
 *
 * The test-side entries have a single shared cause: nothing published carried a
 * test harness, so every Uplink reached into `core` / `sitrep-client` /
 * `test-utils` for one. That harness is now `@ksp-gonogo/sitrep-sdk/testing`,
 * which hands an author the real `TelemetryClient` / `TimelineStore` /
 * `StubTransport` rather than a reimplementation of them. It was briefly a
 * separate `@ksp-gonogo/sitrep-testing` package sitting above the spine; that
 * package is deleted, and the subpath is where the harness lives now.
 */

/**
 * Packages an Uplink client must not import, by their `@ksp-gonogo/` suffix.
 *
 * Every private package in the workspace an Uplink has ever named. `test-utils`
 * and the eight Uplinks themselves joined on 2026-08-18: they are `private: true`
 * on exactly the same footing as `core`, and the first pass at this list simply
 * missed them, so the ratchet read as clean while 56 files still could not be
 * built by an outsider. `theme`, `serial` and `sitrep-kernel` are private too and
 * belong here the moment an Uplink names one.
 */
export const FORBIDDEN_PACKAGES = [
  "core",
  "components",
  "data",
  "ui",
  "logger",
  "sitrep-client",
  "test-utils",
  "gonogo-avionics-uplink",
  "gonogo-breaking-ground-uplink",
  "gonogo-kerbalism-uplink",
  "gonogo-kerbcast-uplink",
  "gonogo-kos-uplink",
  "gonogo-making-history-uplink",
  "gonogo-mechjeb-uplink",
  "gonogo-realantennas-uplink",
  "gonogo-scansat-uplink",
] as const;

export type ForbiddenPackage = (typeof FORBIDDEN_PACKAGES)[number];

/**
 * Blocked strategies: patterns that must never be re-introduced, independent of
 * the debt list. Adding a file here is not an allowlist, it is a ban.
 *
 * `widgetDeclarations.test.ts` is a registry-introspection gate, and one inside
 * an Uplink client is removed rather than allowlisted: the app-side copy at
 * `packages/components/src/test/widgetDeclarations.test.ts` already covers the
 * built-in components, and a gate that lives in the Uplink makes the
 * first-party Uplinks less like the third-party ones they are meant to model.
 */
export const BLOCKED_FILENAMES = ["widgetDeclarations.test.ts"] as const;

/**
 * file path -> the forbidden packages it imports. SHRINK-ONLY.
 *
 * Empty as of 2026-08-19, down from 71. Every Uplink in this repo builds against
 * the published packages alone. An empty list is the point of the exercise, not
 * the end of it: the scan still runs, and the first import that reaches back
 * into the app fails the build rather than joining a list.
 */
export const INTERNAL_IMPORT_DEBT: Record<string, readonly ForbiddenPackage[]> =
  {};

/**
 * A dependency that resolves through pnpm workspace hoisting is not a
 * dependency you have. This is the declaration half of the same rule: an
 * Uplink's `client/package.json` may not name a forbidden package in
 * `dependencies` or `devDependencies`, because an outside author installing
 * from the registry gets a module-not-found rather than a working build.
 *
 * Seeded alongside the import debt, and SHRINK-ONLY for the same
 * reason. Without it two Uplinks kept a declared dependency on `components` for
 * weeks after the last import of it died.
 *
 * Also empty as of 2026-08-19.
 */
export const DECLARED_DEPENDENCY_DEBT: Record<
  string,
  readonly ForbiddenPackage[]
> = {};

/**
 * Which subpaths of the two published packages an Uplink may import.
 *
 * The package-level checks cannot express this. `IMPORT_RE` is a denylist of
 * package names and both of these are permitted, at any depth, so
 * `@ksp-gonogo/sitrep-sdk/spine` in a widget passes every gate in the tree, the
 * extraction probe included: `/spine` is published, so it resolves from the
 * tarball and typechecks standing alone. Measured 2026-08-26 by planting that
 * exact import in a production Uplink file, with the isolation suite at 12/12 and
 * the extraction probe at zero errors.
 *
 * That is the whole of the risk. `/spine` is where the read semantics of a topic
 * are implemented and `/registry` is dashboard orchestration; both barrels say in
 * their own headers that publishing them would freeze evolving internals as
 * third-party API, so an Uplink may not import either.
 *
 * Every published subpath is classified here or in `NON_AUTHOR_SUBPATHS`, so a
 * new one forces the decision rather than defaulting to permitted. Same shape and
 * the same reason as the classification in `sdk-subpath-alias.test.ts`.
 */
export const AUTHOR_SUBPATHS: Record<
  string,
  Readonly<Record<string, string>>
> = {
  "@ksp-gonogo/sitrep-sdk": {
    frames: "reference-frame arithmetic a projection contribution needs",
    media: "the delayed-media layer a camera Uplink needs",
    testing: "the real host, spine and stream fixture, for an Uplink's tests",
    maths:
      "orbit, gravity and vector arithmetic with nothing of the page in it, for a pilot's module, which runs in a worker and is bundled self-contained by `uplink-tools bundle`",
  },
  "@ksp-gonogo/ui-kit": {
    testing: "the widget provider stack and the readout helpers",
    guards: "the render-time invariants a widget asserts against",
    grid: "the dashboard's cell geometry, so an author sizing a render reads the app's own numbers instead of mirroring them. It is also the one module a NODE process imports, because the root barrel reaches the sdk and cannot load outside a bundler",
    "tokens.css": "the design-system custom properties, imported as an asset",
  },
  "@ksp-gonogo/uplink-tools": {
    "render-probe":
      "the browser half of the render harness, driven by the uplink-tools bin. An author's `gonogo-render.setup.ts` imports `defineRenderSetup` from it",
    "page-check":
      "the generated-page assertions an author's own `uplink-page.test.ts` reads back",
    "widget-facts":
      "the fact rows a widget's registration states, which the Uplink README and the docs site's widget page both write from",
  },
};

/**
 * Published subpaths that are not author surfaces, with the reason each one is
 * reachable anyway. Reachable is the point: every entry here resolves, installs
 * and typechecks, which is why only a named list can stop it.
 */
export const NON_AUTHOR_SUBPATHS: Record<
  string,
  Readonly<Record<string, string>>
> = {
  "@ksp-gonogo/sitrep-sdk": {
    spine:
      "the implementation behind every host shim the root barrel publishes. An Uplink calls the shim; the app and an Uplink's test wire into this. Take what you need off the root barrel, or /frames for the arithmetic",
    registry:
      "dashboard orchestration, which widgets a screen renders. The app reaches it through core's re-export and an Uplink has no business calling it",
    "uplink-externals":
      "the specifiers a client bundle leaves external, read by BUILD tooling (`uplink-tools bundle`) and by the app's import map. Published so an author's bundler and the app cannot drift, which they did while it lived only in the app; nothing in a widget's runtime imports it",
    "uplink-load":
      "the gates a host runs before it runs an Uplink's released client: the sidecar manifest's reader, the compatibility verdict and the bundle's integrity hash. Read by the app's loader and by the docs site's viewer, never by an Uplink's own widgets",
    "uplink-manifest":
      "the writer behind `gonogo-uplink.json`, read by BUILD tooling on both sides (`bundle` here, `docs` through ui-kit) so the two cannot write different shapes under one filename, which they did. It reads the filesystem, so nothing in a browser could import it anyway",
  },
  "@ksp-gonogo/ui-kit": {
    "null-display":
      "the empty-value mark as a module with no imports, read by BUILD tooling (the page generator in `uplink-tools`) in a Node process that cannot load the root barrel. A widget takes the same constant off the root barrel, which is what the app's import map resolves, so nothing in a widget's runtime imports this",
  },
  "@ksp-gonogo/uplink-tools": {
    widgets:
      "registers the app's entire built-in widget library so an Uplink's docs page can draw an augment inside the real widget it extends. Pulling the widgets in is only for the docs page, not for anything else. It is reached through `gonogo.renderWith` as a devDependency and imported by nothing, so an Uplink importing it from client source is a violation by design, not an oversight",
  },
};
