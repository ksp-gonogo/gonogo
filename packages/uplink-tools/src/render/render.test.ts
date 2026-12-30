// @vitest-environment node
//
// Node realm: every piece under test here reads the filesystem or builds a
// string, and none of it touches the DOM. The browser half is exercised by
// running the tool against a real Uplink, which is what `uplink-tools render`
// is; this file covers the parts that decide whether a run happens at all.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { UplinkInventory } from "../render-probe";
import {
  compareAssetNames,
  refuseToClobberHandWrittenReadme,
  wholePageRestyle,
} from "./cli";
import { resolveUplinkPackage } from "./context";
import {
  buildManifest,
  buildReadme,
  imageLinks,
  linkedAssets,
  README_GENERATED_MARKER,
  scenesAssertingNothing,
} from "./docs";
import { encodeGif } from "./gif";
import { buildProbePage, generateEntry, oneCopyPerPage } from "./page";
import { decodePng } from "./png";
import { assertEveryWidgetCovered, buildScenes } from "./scenes";

const temporaries: string[] = [];

afterEach(() => {
  for (const dir of temporaries.splice(0)) rmSync(dir, { recursive: true });
});

/** A throwaway Uplink client package on disk, since every path here is real. */
function fakePackage(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "gonogo-render-test-"));
  temporaries.push(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "@example/uplink", version: "1.2.3" }),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export {};\n");
  for (const [path, contents] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, contents);
  }
  return dir;
}

const INVENTORY: UplinkInventory = {
  id: "example",
  name: "Example",
  version: "1.2.3",
  compat: {
    apiVersion: "1.0.0",
    contractMajor: 12,
    contractMinor: 22,
  },
  declaredClients: ["core", "example"],
  widgets: [
    {
      id: "reactor",
      name: "Reactor",
      description: "A reactor.",
      tags: [],
      channels: ["example.reactor"],
      optionalChannels: [],
      commands: [],
      channelFamilies: [],
      optionalChannelFamilies: [],
      readsFromConfig: false,
      dataRequirements: [],
      actions: [],
      augmentSlots: [],
      contributionSlots: [],
      requires: [],
      pushable: false,
      fields: [],
      replaces: null,
      defaultSize: null,
      minSize: null,
      tiny: false,
      modes: [
        { name: "default", w: 6, h: 6, pxW: 232, pxH: 190 },
        { name: "min", w: 3, h: 3, pxW: 112, pxH: 91 },
      ],
    },
  ],
  augments: [
    {
      id: "reactor-badge",
      augments: "console.header",
      channels: ["example.reactor"],
      suppressesVanillaBase: false,
      settings: [],
    },
  ],
  contributions: [],
  processors: [],
  processorTopicDeps: {},
  reckonedTopics: [],
  reckonerExemptions: [],
  publishedTopics: [],
  hosts: [
    {
      id: "console",
      name: "Console",
      description: "A host this Uplink does not own.",
      tags: [],
      channels: ["host.status"],
      optionalChannels: [],
      commands: [],
      channelFamilies: [],
      optionalChannelFamilies: [],
      readsFromConfig: false,
      dataRequirements: [],
      actions: [],
      augmentSlots: ["console.header"],
      contributionSlots: [],
      requires: [],
      pushable: false,
      fields: [],
      replaces: null,
      defaultSize: null,
      minSize: null,
      tiny: false,
      modes: [{ name: "default", w: 9, h: 4, pxW: 352, pxH: 124 }],
    },
  ],
};

/**
 * The single-copy pins. A `--with` module lives outside the Uplink's package, so
 * its imports resolve from a different `node_modules` when the two are separate
 * installs, and every shared package is bundled twice. React is the one that
 * bites: an augment mounted inside a cross-package host threw "Cannot read
 * properties of null (reading 'useEffect')" from its first hook.
 *
 * Both assertions below are about the alias value, and both are mistakes that
 * were made and measured on the way to this rule rather than hypotheticals.
 */
describe("one copy per page", () => {
  it("pins a package to its directory, so subpaths and conditions still resolve", () => {
    const alias = oneCopyPerPage(join(__dirname, ".."));
    // esbuild substitutes an alias at the START of an import path, so a value
    // pointing at the ENTRY FILE turns `react-dom/test-utils` into
    // `.../react-dom/index.js/test-utils`, which is a build error rather than a
    // wrong render. A directory is also what leaves the export CONDITION to
    // esbuild: the CJS half a Node resolver picks needed Node's `stream` for
    // styled-components and failed the build a second way.
    expect(Object.keys(alias)).toContain("react");
    for (const [specifier, value] of Object.entries(alias)) {
      expect(statSync(value).isDirectory(), `${specifier} -> ${value}`).toBe(
        true,
      );
      expect(existsSync(join(value, "package.json"))).toBe(true);
    }
  });

  it("names only what it could resolve, so an unreachable package is left to esbuild", () => {
    // The catch arm. A specifier the Uplink cannot reach has no copy here to BE
    // the one copy, and throwing would fail a render with nothing wrong with
    // it. Asserted as a subset rather than as an empty map, because a resolver
    // walks to the filesystem root and then to Node's global folders, so
    // "nothing is installed near this directory" is not a state a test can
    // arrange on every machine.
    const empty = mkdtempSync(join(tmpdir(), "gonogo-nomodules-"));
    onTestFinished(() => rmSync(empty, { recursive: true, force: true }));
    const alias = oneCopyPerPage(empty);
    for (const specifier of Object.keys(alias)) {
      expect(["react", "react-dom", "styled-components"]).toContain(specifier);
    }
  });
});

/**
 * Every hook `RenderSetup` offers an author is a hook the probe actually calls.
 *
 * `afterScene` was declared and never called for the life of the harness, so
 * every scene's teardown had never run. The one setup that writes a real one
 * restores `globalThis.fetch`, cancels a held-input timer and disconnects its
 * source, and each scene had been leaving all three standing for whatever
 * rendered next. Nothing reported it, because a declared-and-uncalled hook is
 * not a type error, not an unused export, and not visible in any render. An
 * author reading the interface has no way to tell the difference either.
 *
 * Source text rather than behaviour, deliberately: the call site is in the
 * browser half, which this node realm cannot mount, and the defect is
 * structural rather than conditional. Both halves are read off the file rather
 * than typed here, so a fifth hook added to the interface and not called fails
 * without anyone editing this test.
 *
 * It reads `renderScene`'s own body and not the whole file, which is the
 * difference between a check and a decoration. The first draft asked whether
 * the file mentioned each hook, and removing the call passed it: the mention
 * had moved into a helper that nothing called any more, which is the same shape
 * as the bug. `renderScene` is what the driver invokes, so a call in its body
 * is one that runs.
 */
describe("the setup hooks the probe offers", () => {
  const probeSource = readFileSync(
    join(__dirname, "..", "render-probe.tsx"),
    "utf8",
  );

  /** The optional hook names declared on `RenderSetup`, read off the block. */
  function declaredHooks(): string[] {
    const block = probeSource.match(
      /export interface RenderSetup \{([\s\S]*?)\n\}/,
    );
    if (!block) throw new Error("RenderSetup interface not found");
    return [...block[1].matchAll(/^ {2}(\w+)\?:/gm)].map((m) => m[1]);
  }

  /** `renderScene`, from its signature to its closing brace at column zero. */
  function renderSceneBody(): string {
    const body = probeSource.match(
      /\nasync function renderScene\([\s\S]*?\n\}\n/,
    );
    if (!body) throw new Error("renderScene not found");
    return body[0];
  }

  it("reads a real interface and a real function body", () => {
    /* Both extractors, because either one silently matching nothing reports a
       clean tree: an empty hook list has no uncalled member, and an empty body
       is only caught by the assertion above it. */
    expect(declaredHooks().sort()).toEqual([
      "afterMount",
      "afterScene",
      "beforeScene",
      "wrap",
    ]);
    expect(renderSceneBody().length).toBeGreaterThan(1000);
  });

  it("calls every hook it declares, from the function the driver invokes", () => {
    const body = renderSceneBody();
    const uncalled = declaredHooks().filter(
      (hook) => !body.includes(`activeSetup.${hook}`),
    );
    expect(uncalled).toEqual([]);
  });
});

describe("the probe page on disk", () => {
  it("gets a directory of its own per build, which dispose removes", async () => {
    const dir = fakePackage({});
    const here = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const linked = join(dir, "node_modules", "@ksp-gonogo");
    mkdirSync(linked, { recursive: true });
    symlinkSync(here, join(linked, "uplink-tools"));
    for (const dep of [
      "react",
      "react-dom",
      "styled-components",
      "@ksp-gonogo/ui-kit",
      "@ksp-gonogo/sitrep-sdk",
    ]) {
      symlinkSync(
        join(here, "node_modules", dep),
        join(dir, "node_modules", dep),
      );
    }
    const pkg = resolveUplinkPackage(dir);
    const [first, second] = await Promise.all([
      buildProbePage(pkg),
      buildProbePage(pkg),
    ]);
    expect(dirname(first.file)).not.toBe(dirname(second.file));
    await first.dispose();
    expect(existsSync(dirname(first.file))).toBe(false);
    expect(existsSync(second.file)).toBe(true);
    await second.dispose();
    expect(existsSync(dirname(second.file))).toBe(false);
  }, 60_000);
});

describe("the generated browser entry", () => {
  it("awaits the host install before importing the client", () => {
    const dir = fakePackage({});
    const entry = generateEntry(resolveUplinkPackage(dir));
    const install = entry.indexOf("await installRenderProbe()");
    const client = entry.indexOf('await import("');
    expect(install).toBeGreaterThan(-1);
    expect(client).toBeGreaterThan(install);
    // A STATIC import of the client would be hoisted above the install and the
    // widget's module-load `registerComponent` would throw against no host, so
    // the dynamic form is the property under test rather than a style choice.
    expect(entry).not.toMatch(/^import .*src\/index/m);
  });

  it("includes the author's setup file only when there is one", () => {
    const without = generateEntry(resolveUplinkPackage(fakePackage({})));
    expect(without).not.toContain("gonogo-render.setup");

    const with_ = generateEntry(
      resolveUplinkPackage(
        fakePackage({ "gonogo-render.setup.ts": "export default {};\n" }),
      ),
    );
    expect(with_).toContain("gonogo-render.setup.ts");
  });

  it("prefers source over a built main, so a render is never of a stale build", () => {
    const dir = fakePackage({ "dist/index.js": "export {};\n" });
    expect(resolveUplinkPackage(dir).entry).toMatch(/src\/index\.ts$/);
  });

  it("bundles the hosts a package declares, before its own client", () => {
    const dir = fakePackage({
      "hosts.ts": "export {};\n",
      "package.json": JSON.stringify({
        name: "@example/uplink",
        version: "1.2.3",
        gonogo: { renderWith: ["./hosts.ts"] },
      }),
    });
    const pkg = resolveUplinkPackage(dir);
    expect(pkg.renderWith).toHaveLength(1);

    // Order is the property: a host has to be registered before the augment that names it, or `AugmentSlot` mounts against nothing.
    const entry = generateEntry(pkg, pkg.renderWith);
    expect(entry.indexOf("hosts.ts")).toBeLessThan(
      entry.indexOf("src/index.ts"),
    );
  });

  it("names the declaration when a declared host module is missing", () => {
    const dir = fakePackage({
      "package.json": JSON.stringify({
        name: "@example/uplink",
        version: "1.2.3",
        gonogo: { renderWith: ["./gone.ts"] },
      }),
    });
    expect(() => resolveUplinkPackage(dir)).toThrow(/renderWith.*gone\.ts/s);
  });

  /**
   * A specifier was once refused outright, because the only host module
   * was `packages/components`, which is unpublished: naming it by specifier
   * would have meant a dependency the isolation rules forbid. Publishing
   * `@ksp-gonogo/uplink-tools/widgets` is what changed that, and it is the only way an
   * Uplink that has left this repo can draw a scene that names `_scene.hostWidget`.
   */
  it("takes an installed specifier and hands it to esbuild as written", () => {
    const dir = fakePackage({
      "package.json": JSON.stringify({
        name: "@example/uplink",
        version: "1.2.3",
        gonogo: { renderWith: ["@ksp-gonogo/uplink-tools/widgets"] },
      }),
      // Presence is the check, so a directory in the node_modules chain is an
      // install. Its contents are esbuild's problem, not the resolver's.
      "node_modules/@ksp-gonogo/uplink-tools/widgets/package.json":
        JSON.stringify({
          name: "@ksp-gonogo/uplink-tools/widgets",
          version: "0.1.0",
        }),
    });

    const pkg = resolveUplinkPackage(dir);
    // NOT resolved to a file. Resolving here would pick the condition a Node
    // `require` picks, and the kit, the sdk and this package all publish an
    // `import`-only exports map; esbuild resolves it from the client directory
    // with the right condition when it builds the page.
    expect(pkg.renderWith).toEqual(["@ksp-gonogo/uplink-tools/widgets"]);
    expect(generateEntry(pkg, pkg.renderWith)).toContain(
      'await import("@ksp-gonogo/uplink-tools/widgets")',
    );
  });

  it("names the declaration when a specifier's package is not installed", () => {
    const dir = fakePackage({
      "package.json": JSON.stringify({
        name: "@example/uplink",
        version: "1.2.3",
        gonogo: { renderWith: ["@ksp-gonogo/uplink-tools/widgets"] },
      }),
    });
    // The failure an author actually gets is a missing devDependency, so the
    // error has to name that rather than let esbuild fail on a generated file
    // nobody wrote.
    //
    // This assertion is load-bearing beyond its wording. `require.resolve.paths`
    // is the obvious way to find the node_modules chain and it appends
    // `NODE_PATH`, which VITEST sets to pnpm's private
    // `node_modules/.pnpm/node_modules`, where every package in the monorepo
    // is present. Written that way the resolver answered "installed" here and
    // this test was the only thing that said so.
    expect(() => resolveUplinkPackage(dir)).toThrow(
      /renderWith.*uplink-tools.*not \r?\n?installed|renderWith.*uplink-tools/s,
    );
    expect(() => resolveUplinkPackage(dir)).toThrow(/devDependencies/);
  });

  /**
   * The two shapes are told apart by the leading `.` or `/`, so the error an
   * author gets has to be the one for the shape they wrote. A relative path
   * that does not exist is a typo in a path; a specifier that does not resolve
   * is a missing install, and the remedies are different.
   */
  it("tells a missing PATH from a missing PACKAGE", () => {
    const missingPath = fakePackage({
      "package.json": JSON.stringify({
        name: "@example/uplink",
        version: "1.2.3",
        gonogo: { renderWith: ["./gone.ts"] },
      }),
    });
    expect(() => resolveUplinkPackage(missingPath)).toThrow(
      /does not exist.*path relative to the client package/s,
    );
    expect(() => resolveUplinkPackage(missingPath)).not.toThrow(
      /devDependencies/,
    );
  });
});

describe("fixtures become scenes", () => {
  const fixture = (body: unknown) =>
    fakePackage({
      "src/Reactor/__fixtures__/hot.json": JSON.stringify(body),
    });

  it("derives the declared topics from the registration", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { widget: "reactor" },
        _stream: { emits: [{ topic: "example.reactor", payload: {} }] },
      }),
    );
    const [scene] = buildScenes(pkg, INVENTORY);
    expect(scene.declaredTopics).toEqual(["example.reactor"]);
  });

  it("counts a Topic family a widget declares as declared, as its pattern", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { widget: "reactor" },
        _stream: { emits: [{ topic: "example.reactor", payload: {} }] },
      }),
    );
    const inventory: UplinkInventory = {
      ...INVENTORY,
      widgets: INVENTORY.widgets.map((w) => ({
        ...w,
        channelFamilies: ["trackingStation.vessel.<vessel>.link"],
        optionalChannelFamilies: ["<domain>.available"],
      })),
    };
    const [scene] = buildScenes(pkg, inventory);
    expect(scene.declaredTopics).toEqual([
      "<domain>.available",
      "example.reactor",
      "trackingStation.vessel.<vessel>.link",
    ]);
  });

  it("lets a contribution scene emit the settings topic its mod-setting dep names", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { contribution: "needs-setting" },
        _stream: { emits: [{ topic: "settings.example", payload: {} }] },
      }),
    );
    const [scene] = buildScenes(pkg, {
      ...INVENTORY,
      contributions: [
        {
          id: "needs-setting",
          contributes: "console.badges",
          deps: ["settings.example"],
          settings: [],
        },
      ],
    });
    expect(scene.declaredTopics).toEqual(["settings.example"]);
  });

  it("derives the modes from defaultSize and minSize", () => {
    const pkg = resolveUplinkPackage(
      fixture({ _scene: { widget: "reactor" } }),
    );
    const [scene] = buildScenes(pkg, INVENTORY);
    expect(scene.modes.map((m) => m.name)).toEqual(["default", "min"]);
  });

  it("lets a fixture narrow the mode set and not widen it", () => {
    const narrowed = buildScenes(
      resolveUplinkPackage(
        fixture({ _scene: { widget: "reactor", modes: ["min"] } }),
      ),
      INVENTORY,
    );
    expect(narrowed[0].modes.map((m) => m.name)).toEqual(["min"]);

    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", modes: ["enormous"] } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/not a mode this target has/);
  });

  it("says why a widget has no min mode, and what to change, when a fixture names one", () => {
    // A widget whose minSize equals its defaultSize has one size, so the inventory lists no "min" for it.
    const oneSize: UplinkInventory = {
      ...INVENTORY,
      widgets: INVENTORY.widgets.map((widget) => ({
        ...widget,
        modes: widget.modes.filter((mode) => mode.name !== "min"),
      })),
    };
    const build = () =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", modes: ["default", "min"] } }),
        ),
        oneSize,
      );
    expect(build).toThrow(/no separate smallest size to draw/);
    expect(build).toThrow(/Remove "min" from "_scene.modes" in .*hot\.json/);
    expect(build).toThrow(/minSize smaller than its defaultSize/);
  });

  it("names the registered ids when a scene points at nothing", () => {
    expect(() =>
      buildScenes(
        resolveUplinkPackage(fixture({ _scene: { widget: "reactorr" } })),
        INVENTORY,
      ),
    ).toThrow(/Registered widget ids: reactor/);
  });

  it("refuses a fixture that does not say what it is a fixture of", () => {
    expect(() =>
      buildScenes(resolveUplinkPackage(fixture({ output: 42 })), INVENTORY),
    ).toThrow(/no "_scene" block/);
  });

  it("refuses a scene naming two targets at once", () => {
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", augment: "reactor-badge" } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/names widget and augment/);
  });

  it("carries an unchangedWhenHeld reason and refuses one that excuses nothing", () => {
    const emits = [{ topic: "example.reactor", payload: {} }];
    const [scene] = buildScenes(
      resolveUplinkPackage(
        fixture({
          _scene: { widget: "reactor", unchangedWhenHeld: "a label" },
          _stream: { emits },
        }),
      ),
      INVENTORY,
    );
    expect(scene.unchangedWhenHeld).toBe("a label");

    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: { widget: "reactor", unchangedWhenHeld: " " },
            _stream: { emits },
          }),
        ),
        INVENTORY,
      ),
    ).toThrow(/a blank reason is not one/);
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", unchangedWhenHeld: "x" } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/excuses nothing/);
  });

  it("routes bare top-level keys to a legacy data source", () => {
    const pkg = resolveUplinkPackage(
      fixture({ _scene: { widget: "reactor" }, "v.altitude": 1200 }),
    );
    const [scene] = buildScenes(pkg, INVENTORY);
    expect(scene.dataSources).toEqual({ data: { "v.altitude": 1200 } });
  });

  it("sizes and feeds a hosted augment scene as its HOST", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { augment: "reactor-badge", hostWidget: "console" },
        _stream: { emits: [{ topic: "example.reactor", payload: {} }] },
      }),
    );
    const [scene] = buildScenes(pkg, INVENTORY);
    // The host is what is on screen, so its tile and its topics are the scene's.
    // A stand-in size would render the real widget at a shape nobody sees.
    expect(scene.modes.map((m) => m.name)).toEqual(["default"]);
    expect(scene.modes[0]).toMatchObject({ w: 9, h: 4 });
    expect(scene.declaredTopics).toContain("host.status");
    expect(scene.declaredTopics).toContain("example.reactor");
  });

  it("lets a hosted scene name the tile the host is actually run at", () => {
    // The host's `defaultSize` is chosen for the host alone. An operator who
    // has added three sections to it has resized it, and the render of that
    // widget at its bare default is a picture of a tile nobody is using.
    const [scene] = buildScenes(
      resolveUplinkPackage(
        fixture({
          _scene: {
            augment: "reactor-badge",
            hostWidget: "console",
            size: { w: 13, h: 14 },
          },
        }),
      ),
      INVENTORY,
    );
    expect(scene.modes).toHaveLength(1);
    expect(scene.modes[0]).toMatchObject({ w: 13, h: 14 });
    expect(scene.modes[0].pxW).toBeGreaterThan(352);
  });

  it("names --with when a scene's host is not in the bundle", () => {
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: { augment: "reactor-badge", hostWidget: "dashboard" },
          }),
        ),
        INVENTORY,
      ),
    ).toThrow(/--with/);
  });

  /**
   * The rename guard, which existed for a day with nothing exercising it.
   *
   * `_scene.host` became `_scene.hostWidget` across two repos and 66 fixtures.
   * A fixture left on the old key would otherwise lose its host silently: the
   * key is simply not read, so the augment mounts in a stand-in and the render
   * succeeds with a picture of the wrong thing. That is why this refuses rather
   * than warning.
   *
   * The assertions are on the message, not merely that something threw. Two
   * old-key fixtures were once observed exiting 1 for an unrelated reason,
   * which reads as the guard working and is not.
   */
  describe("the renamed _scene.host key", () => {
    const onOldKey = (host: unknown) => () =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { augment: "reactor-badge", host } }),
        ),
        INVENTORY,
      );

    it("refuses the old key and names the new one", () => {
      expect(onOldKey("console")).toThrow(
        /"_scene\.host" is not read any more.*renamed to.*"_scene\.hostWidget"/s,
      );
    });

    // `in`, not truthiness: an empty or null host is still a fixture written
    // against the old format, and the operator needs telling. Pinned so that
    // "simplifying" the check to `scene.host &&` fails here.
    it.each([
      ["an empty string", ""],
      ["null", null],
    ])("refuses %s, because the check is `in` and not truthiness", (_, host) => {
      expect(onOldKey(host)).toThrow(/is not read any more/);
    });

    it("still accepts the new key, so this discriminates", () => {
      const [scene] = buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: { augment: "reactor-badge", hostWidget: "reactor" },
          }),
        ),
        INVENTORY,
      );
      expect(scene.target).toEqual({ kind: "augment", id: "reactor-badge" });
    });
  });

  it("refuses a host widget on a WIDGET scene, which is drawn on its own", () => {
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", hostWidget: "console" } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/nothing for it to be drawn inside/);
  });

  /**
   * A hostless contribution scene, which this file used to refuse outright
   * though `render-probe.tsx` implements one.
   *
   * The line is whether the framework draws the slot or a host's own body does.
   * `<id>.badges` is drawn by `Panel` for every host, so a stand-in renders it
   * exactly as the real widget would; both of the refusals below were measured
   * by running the real harness with the host removed, and each photographed a
   * blank frame.
   */
  describe("a contribution scene with no host", () => {
    const withContribution = (contributes: string): UplinkInventory => ({
      ...INVENTORY,
      contributions: [
        { id: "entry-badges", contributes, deps: [], settings: [] },
      ],
    });

    const build = (contributes: string) =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { contribution: "entry-badges" } }),
        ),
        withContribution(contributes),
      );

    it("builds on a badges slot, which the framework draws for every host", () => {
      const [scene] = build("landing-status.badges");
      expect(scene.host).toBeUndefined();
      expect(scene.target).toEqual({
        kind: "contribution",
        id: "entry-badges",
      });
    });

    it("is refused on a slot the host widget's own body draws", () => {
      expect(() => build("vessel-schematic.part-meters")).toThrow(
        /"vessel-schematic\.part-meters", which its host widget draws itself/,
      );
    });

    it("is refused on a global slot, which belongs to no widget at all", () => {
      expect(() => build("plots")).toThrow(
        /"plots", which its host widget draws/,
      );
    });
  });

  describe("a contribution scene naming a host", () => {
    const withHost = (hostSlots: string[]): UplinkInventory => ({
      ...INVENTORY,
      contributions: [
        { id: "entry-plot", contributes: "plots", deps: [], settings: [] },
      ],
      hosts: INVENTORY.hosts.map((h) => ({
        ...h,
        contributionSlots: hostSlots,
      })),
    });

    const build = (hostSlots: string[]) =>
      buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: { contribution: "entry-plot", hostWidget: "console" },
          }),
        ),
        withHost(hostSlots),
      );

    it("builds when the host declares the global slot", () => {
      const [scene] = build(["plots"]);
      expect(scene.host).toBe("console");
    });

    it.each([
      "badges",
      "filters",
      "meters",
    ])("builds a framework-universal %s slot the host never declared", (segment) => {
      const inventory: UplinkInventory = {
        ...withHost([]),
        contributions: [
          {
            id: "entry-plot",
            contributes: `console.${segment}`,
            deps: [],
            settings: [],
          },
        ],
      };
      const [scene] = buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: { contribution: "entry-plot", hostWidget: "console" },
          }),
        ),
        inventory,
      );
      expect(scene.host).toBe("console");
    });

    it("is refused when the host does not declare the slot, naming the ones that do", () => {
      expect(() => build([])).toThrow(
        /"console", which does not declare the "plots" contribution slot.*\(none in this bundle\)/s,
      );
    });
  });

  it("carries _scene.paints through, and refuses one that asserts nothing", () => {
    const [scene] = buildScenes(
      resolveUplinkPackage(
        fixture({ _scene: { widget: "reactor", paints: ["CRITICAL", "80%"] } }),
      ),
      INVENTORY,
    );
    expect(scene.paints).toEqual(["CRITICAL", "80%"]);

    // An empty string matches every element, so accepting one would be a check that reads as written and asserts nothing.
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", paints: [""] } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/matches every element/);
  });

  it("carries _scene.before in order, and refuses an act naming nothing", () => {
    const [scene] = buildScenes(
      resolveUplinkPackage(
        fixture({
          _scene: {
            widget: "reactor",
            before: [
              { press: "Draft plan" },
              { hover: "video" },
              { rest: true },
            ],
          },
        }),
      ),
      INVENTORY,
    );
    expect(scene.before).toEqual([
      { press: "Draft plan" },
      { hover: "video" },
      { rest: true },
    ]);

    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({ _scene: { widget: "reactor", before: [{ click: "x" }] } }),
        ),
        INVENTORY,
      ),
    ).toThrow(/exactly one of press \/ type \/ keys \/ hover \/ rest/);
  });

  it("refuses paints on a motion scene, which has no one moment to check", () => {
    expect(() =>
      buildScenes(
        resolveUplinkPackage(
          fixture({
            _scene: {
              widget: "reactor",
              paints: ["CRITICAL"],
              steps: [{ advanceUt: 60, frames: 4 }],
            },
          }),
        ),
        INVENTORY,
      ),
    ).toThrow(/cannot both be set/);
  });

  it("names the assets a render writes: a motion scene's first size is a GIF, every other size a still", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { widget: "reactor", steps: [{ advanceUt: 60, frames: 4 }] },
      }),
    );
    expect(
      linkedAssets(buildScenes(pkg, INVENTORY)).map((a) => [a.file, a.kind]),
    ).toEqual([
      ["hot--default.gif", "motion"],
      ["hot--min.png", "still"],
    ]);
  });

  it("links a picture on the page only once it has been drawn", () => {
    const pkg = resolveUplinkPackage(
      fixture({ _scene: { widget: "reactor" } }),
    );
    const assets = linkedAssets(buildScenes(pkg, INVENTORY));
    const names = assets.map((asset) => asset.file);
    expect(names).toEqual(["hot--default.png", "hot--min.png"]);

    // `page` runs with no browser, so on a new Uplink nothing has been drawn yet and a link would be a broken image.
    expect(imageLinks(pkg.dir, "docs/assets", assets)).toEqual([]);

    mkdirSync(join(pkg.dir, "docs/assets"), { recursive: true });
    writeFileSync(join(pkg.dir, "docs/assets", names[0]), "drawn");
    expect(imageLinks(pkg.dir, "docs/assets", assets)).toEqual([
      "",
      '<a href="docs/assets/hot--default.png"><img src="docs/assets/hot--default.png" width="232" alt="hot"></a>',
    ]);
  });

  it("escapes a caption in the picture's alt and keeps it on one line", () => {
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { widget: "reactor", caption: 'A "hot" <core>\n\nat 5 & 6' },
      }),
    );
    const assets = linkedAssets(buildScenes(pkg, INVENTORY));
    mkdirSync(join(pkg.dir, "docs/assets"), { recursive: true });
    writeFileSync(join(pkg.dir, "docs/assets", assets[0].file), "drawn");
    const [, image] = imageLinks(pkg.dir, "docs/assets", assets);
    expect(image).toContain(
      'alt="A &quot;hot&quot; &lt;core&gt; at 5 &amp; 6"',
    );
    expect(image).not.toContain("\n");
  });

  it("shows the first drawn augment pictures as a small visible gallery and leaves them out of the collapsed table", () => {
    const pkg = resolveUplinkPackage(
      fixture({ _scene: { augment: "reactor-badge", hero: true } }),
    );
    const scenes = buildScenes(pkg, INVENTORY);
    const assets = linkedAssets(scenes);
    mkdirSync(join(pkg.dir, "docs/assets"), { recursive: true });
    writeFileSync(join(pkg.dir, "docs/assets", assets[0].file), "drawn");
    const inputs = {
      pkg,
      inventory: { ...INVENTORY, description: "An example.", widgets: [] },
      scenes,
      assets,
      assetDir: "docs/assets",
    };
    const readme = buildReadme(inputs, buildManifest(inputs).manifest);
    const gallery = readme.slice(
      readme.indexOf("## What it adds to other widgets"),
      readme.indexOf("## For developers"),
    );
    expect(gallery).toMatch(/width="\d+"/);
    expect(Number(gallery.match(/width="(\d+)"/)?.[1])).toBeLessThanOrEqual(
      280,
    );
    expect(gallery).toContain("`reactor-badge` in `console.header`");
    // Shown once: the collapsed Augments block keeps its table and drops the picture.
    expect(readme.match(/<img /g)).toHaveLength(1);
  });

  it("defaults every emission's instant to the pinned clock", () => {
    // The transport defaults `validAt` to ZERO, so an omitted instant is not "now": it is a sample from the epoch, which reads as maximally stale.
    const pkg = resolveUplinkPackage(
      fixture({
        _scene: { widget: "reactor" },
        _stream: {
          pinnedUt: 500,
          emits: [{ topic: "example.reactor", payload: {} }],
        },
      }),
    );
    const [scene] = buildScenes(pkg, INVENTORY);
    expect(scene.emits[0].validAt).toBe(500);
  });
});

describe("coverage of the registrations", () => {
  it("fails when a registered widget has no fixture", () => {
    expect(() => assertEveryWidgetCovered([], INVENTORY)).toThrow(
      /1 widget\(s\) have no fixture/,
    );
  });

  it("names the scenes that assert nothing about their own render", () => {
    const scene = (name: string, paints: string[]) =>
      ({
        file: `${name}.json`,
        name,
        target: { kind: "augment", id: "overlay" },
        paints,
        before: [],
        pinnedUt: 0,
        emits: [],
      }) as never;

    const named = scenesAssertingNothing({
      scenes: [scene("silent", []), scene("speaks", ["READY"])],
    } as never);

    // A scene with no `paints` still renders and still gets looked at, so this
    // WARNS rather than failing. But it asserts nothing about what the render
    // says, and `paints` is the mechanism that catches a sentence which silently
    // stopped appearing: it is how one Uplink's dismantle warning was found sitting
    // behind a branch a fresh complex could never reach.
    expect(named).toEqual(["overlay / silent"]);
  });

  it("reports an unpreviewed augment rather than failing on it", () => {
    const withAugment: UplinkInventory = {
      ...INVENTORY,
      widgets: [],
      augments: [
        {
          id: "overlay",
          augments: "ground-track.overlay",
          channels: [],
          suppressesVanillaBase: false,
          settings: [],
        },
      ],
    };
    // An overlay augment draws in its host's projection, so a stand-in panel
    // gives it nothing to draw against: demanding a fixture would be demanding
    // a picture that cannot be honest.
    expect(assertEveryWidgetCovered([], withAugment).unpreviewed).toEqual([
      "augment:overlay",
    ]);
  });
});

describe("the README docs is about to overwrite", () => {
  const readmeOf = (dir: string) => join(dir, "README.md");

  it("writes over the one it generated last time", async () => {
    const dir = fakePackage({
      "README.md": `${README_GENERATED_MARKER} Do not edit this file. -->\n\n# Example\n`,
    });
    await expect(
      refuseToClobberHandWrittenReadme(dir, readmeOf(dir)),
    ).resolves.toBeUndefined();
  });

  it("writes one where there is none", async () => {
    const dir = fakePackage({});
    await expect(
      refuseToClobberHandWrittenReadme(dir, readmeOf(dir)),
    ).resolves.toBeUndefined();
  });

  /* Everything a generated page says comes from the registrations, so there is
     nowhere in it for prose to survive: overwriting a readme a person wrote
     destroys it outright, and before this the first run in such a package did
     exactly that with no warning. */
  it("refuses a hand-written one, naming what to do with it", async () => {
    const dir = fakePackage({
      "README.md": "# My Uplink\n\nNotes I spent an afternoon on.\n",
    });
    await expect(
      refuseToClobberHandWrittenReadme(dir, readmeOf(dir)),
    ).rejects.toThrow(
      /was not written by `uplink-tools docs` or `uplink-tools page`[\s\S]*git mv/,
    );
  });
});

describe("the widget section of the page", () => {
  function readmeWith(widget: Partial<UplinkInventory["widgets"][number]>) {
    const pkg = resolveUplinkPackage(fakePackage({}));
    const inventory: UplinkInventory = {
      ...INVENTORY,
      description: "An example.",
      widgets: INVENTORY.widgets.map((w) => ({ ...w, ...widget })),
    };
    const inputs = { pkg, inventory, scenes: [], assets: [], assetDir: "docs" };
    return buildReadme(inputs, buildManifest(inputs).manifest);
  }

  it("lists the families a widget reads and the ones it uses if present, as patterns", () => {
    const readme = readmeWith({
      channelFamilies: ["trackingStation.vessel.<vessel>.link"],
      optionalChannelFamilies: ["<domain>.available"],
      optionalChannels: ["example.extra"],
    });
    expect(readme).toContain("`example.reactor`");
    expect(readme).toContain("`trackingStation.vessel.<vessel>.link`");
    expect(readme).toMatch(
      /Also reads, if the mod publishes them.*`example\.extra`.*`<domain>\.available`/,
    );
  });

  it("puts the widgets before the developer detail, and the detail in collapsed blocks", () => {
    const readme = readmeWith({});
    expect(readme.indexOf("## Widgets")).toBeGreaterThan(
      readme.indexOf("## Install"),
    );
    expect(readme.indexOf("## For developers")).toBeGreaterThan(
      readme.indexOf("## Widgets"),
    );
    // Markdown inside a block renders only with a blank line after the summary.
    expect(readme).toMatch(/<summary>Widget details<\/summary>\n\n\|/);
    expect(readme).toMatch(/<summary>Uplink details<\/summary>\n\n\|/);
    expect(readme).toContain("`example.reactor`");
    // Every opened block is closed.
    expect(readme.match(/<details>/g)?.length).toBe(
      readme.match(/<\/details>/g)?.length,
    );
  });

  it("says a widget's Topics follow its settings, and says nothing otherwise", () => {
    expect(readmeWith({ readsFromConfig: true })).toContain(
      "the Topics chosen in the widget's settings",
    );
    expect(readmeWith({})).not.toContain("Reads from settings");
  });
});

/**
 * There is no authored prose file any more, and the cases that covered one are
 * gone with it.
 *
 * `uplink.md` was the one file an author wrote, and its per-registration
 * `## widget:<id>` sections were a second, longer answer to a question the
 * registration's own description already answers. The whole prose surface was
 * removed: what the page needs from an author is one field, `description` on
 * `defineUplinkClient`, and `buildReadme` refuses a page without it. A field has
 * a shape; a markdown file has whatever someone types.
 */

describe("frames become an animation", () => {
  /** A minimal 2x2 RGBA PNG, encoded here so the decoder is tested against
   *  bytes rather than against itself. */
  function tinyPng(topRow = 0xff): Buffer {
    const raw = Buffer.alloc(2 * (1 + 2 * 4));
    // Two rows, filter byte 0 (none), four RGBA pixels.
    raw.writeUInt8(0, 0);
    raw.fill(topRow, 1, 9);
    raw.writeUInt8(0, 9);
    raw.fill(0x40, 10, 18);
    const chunk = (type: string, body: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(body.length);
      const typed = Buffer.concat([Buffer.from(type, "ascii"), body]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(typed));
      return Buffer.concat([length, typed, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr.writeUInt8(8, 8);
    ihdr.writeUInt8(6, 9);
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]);
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (const byte of buf) {
      c ^= byte;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  it("decodes a PNG to RGBA", () => {
    const png = decodePng(tinyPng());
    expect(png.width).toBe(2);
    expect(png.height).toBe(2);
    expect(png.data.length).toBe(2 * 2 * 4);
    expect([...png.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    expect([...png.data.slice(8, 12)]).toEqual([64, 64, 64, 64]);
  });

  it("writes a GIF a reader would recognise", () => {
    const gif = encodeGif([tinyPng(), tinyPng()], { fps: 12, pingPong: false });
    expect(gif.subarray(0, 6).toString("ascii")).toBe("GIF89a");
  });

  /** Each frame's delay in hundredths of a second, read off its graphic control block. */
  function delaysOf(gif: Buffer): number[] {
    const delays: number[] = [];
    for (let at = gif.indexOf(GRAPHIC_CONTROL); at !== -1; ) {
      delays.push(gif.readUInt16LE(at + 4));
      at = gif.indexOf(GRAPHIC_CONTROL, at + 8);
    }
    return delays;
  }
  const GRAPHIC_CONTROL = Buffer.from([0x21, 0xf9, 0x04]);

  it("writes a run of identical frames once, for as long as all of them", () => {
    const [still, moved] = [tinyPng(), tinyPng(0x80)];
    const gif = encodeGif([still, still, still, moved], {
      fps: 10,
      pingPong: false,
    });
    expect(delaysOf(gif)).toEqual([30, 10]);
  });

  it("draws only what changed, over the frame before", () => {
    const gif = encodeGif([tinyPng(), tinyPng(0x80)], {
      fps: 10,
      pingPong: false,
    });
    const second = gif.lastIndexOf(GRAPHIC_CONTROL);
    // Keep the frame before, with a transparent colour.
    expect(gif[second + 3]).toBe((1 << 2) | 1);
  });

  it("refuses frames of different sizes rather than stitching a slideshow", () => {
    const wrong = decodePng(tinyPng());
    expect(wrong.width).toBe(2);
    expect(() =>
      encodeGif([tinyPng(), Buffer.from([0x89, 0x50])], {
        fps: 12,
        pingPong: false,
      }),
    ).toThrow();
  });
});

/**
 * A rendered PNG's bytes are not drift, and its name is.
 *
 * Written down in three places and disbelieved twice, most recently as a finding
 * that one Uplink's `docs --check` was "a coin flip on PNG bytes, independent of
 * any change anyone makes". It never was: this comparison has read `readdir`
 * since the day it was written. But a rule that lives only in prose can be
 * reversed by a change that looks like a tightening, and the reversal would be
 * invisible until CI went red on every machine at once.
 *
 * Both directions, because a comparison that reported nothing would pass the
 * first half on its own.
 */
describe("what makes an asset stale", () => {
  // Any bytes at all. This comparison never opens a file, which is the whole
  // claim, so a PNG that is not a PNG is the honest fixture for it.
  const bytes = (body: string) => Buffer.from(body, "utf8");

  const assetDir = (files: Record<string, Buffer | string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "gonogo-assets-"));
    temporaries.push(dir);
    for (const [name, body] of Object.entries(files))
      writeFileSync(join(dir, name), body);
    return dir;
  };

  it("is not the bytes: a picture that rasterised differently is current", async () => {
    const committed = assetDir({ "a--default.png": bytes("one rasteriser") });
    const generated = assetDir({
      "a--default.png": bytes("a different rasteriser, same picture"),
    });

    const differences: string[] = [];
    await compareAssetNames(committed, generated, differences);

    expect(differences).toEqual([]);
  });

  it("is the names: a fixture added or deleted moves the page", async () => {
    const committed = assetDir({ "gone--default.png": bytes("a picture") });
    const generated = assetDir({ "new--default.png": bytes("a picture") });

    const differences: string[] = [];
    await compareAssetNames(committed, generated, differences);

    expect(differences).toHaveLength(2);
    expect(differences.join("\n")).toContain("missing asset new--default.png");
    expect(differences.join("\n")).toContain("stale asset gone--default.png");
  });
});

/**
 * "Every picture moved, none of them in tree or text" is a different fact from
 * "this picture moved", and the per-asset lines cannot say which happened.
 *
 * The negatives matter more than the positive here. A note that appears under
 * every red is a note nobody reads, and a kit change is the one cause that
 * reaches every asset at once while leaving every element count and every string
 * alone.
 */
describe("naming a whole-page restyle", () => {
  const shape = (hash: string, elements = 40, text = "the same words") => ({
    hash,
    elements,
    text,
  });
  const verdict = (
    stale: {
      file: string;
      was: ReturnType<typeof shape>;
      now: ReturnType<typeof shape>;
    }[],
    unrecorded: string[] = [],
  ) => ({ stale, unrecorded, notDrawn: [] });

  it("fires when every recorded asset moved and none moved in tree or text", () => {
    const note = wholePageRestyle(
      verdict([
        { file: "a.png", was: shape("1"), now: shape("2") },
        { file: "b.png", was: shape("3"), now: shape("4") },
      ]),
      2,
    );

    expect(note).toContain("All 2 recorded asset(s) moved");
    expect(note).toContain("kit or theme change");
  });

  it("stays silent when only some of the page moved, which is a widget edit", () => {
    expect(
      wholePageRestyle(
        verdict([{ file: "a.png", was: shape("1"), now: shape("2") }]),
        3,
      ),
    ).toBeUndefined();
  });

  it("stays silent when the tree moved, whatever else did", () => {
    expect(
      wholePageRestyle(
        verdict([
          { file: "a.png", was: shape("1", 40), now: shape("2", 41) },
          { file: "b.png", was: shape("3"), now: shape("4") },
        ]),
        2,
      ),
    ).toBeUndefined();
  });

  it("stays silent when the visible text moved", () => {
    expect(
      wholePageRestyle(
        verdict([
          { file: "a.png", was: shape("1"), now: shape("2", 40, "new words") },
        ]),
        1,
      ),
    ).toBeUndefined();
  });

  it("counts against what was RECORDED, not against every asset rendered", () => {
    // An unrecorded asset cannot be stale, so a page that is half unrecorded still reads as wholly restyled when every recorded one moved.
    expect(
      wholePageRestyle(
        verdict(
          [{ file: "a.png", was: shape("1"), now: shape("2") }],
          ["b.png"],
        ),
        2,
      ),
    ).toContain("All 1 recorded asset(s) moved");
  });

  it("stays silent when nothing is stale at all", () => {
    expect(wholePageRestyle(verdict([]), 4)).toBeUndefined();
  });
});
