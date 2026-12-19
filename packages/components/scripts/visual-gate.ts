#!/usr/bin/env tsx
/**
 * Per-engine visual regression gate.
 *
 * Renders every widget (fixture × mode) for one browser engine via the shared
 * harness, then compares each render against its committed baseline under
 * `packages/components/visual-baselines/<engine>/`. The model is per-engine
 * (each engine vs its own baseline), never cross-engine, engines legitimately
 * rasterise differently, so only a same-engine threshold is defensible.
 *
 *   visual-gate --engine firefox            # gate: diff vs baselines, fail on drift
 *   visual-gate --engine firefox --update   # accept: (re)write baselines from renders
 *   visual-gate --engine firefox --widget thermal-status   # scope to one widget
 *   visual-gate --engine firefox --shard 2/4   # the second of four slices of the widget list
 *
 * A shard takes every nth render config of the registered list, so the shards
 * partition it: each config renders in exactly one. Orphan-baseline checks look
 * at the whole list and run in shard 1 only, so the other shards leave them to it.
 *
 * Baselines must be generated in the same OS the gate runs in (CI Linux),
 * font rasterisation differs across OSes. Use the `update-baselines` GitHub
 * workflow to (re)generate them on the runner and commit them back.
 *
 * On drift the gate writes `baseline / actual / diff` PNGs for each failing
 * render into `local_docs/renders/_visual-gate-diffs/` (gitignored) so CI can
 * upload them as an artifact for review.
 *
 * Run via `pnpm --filter @ksp-gonogo/components visual-gate ...`.
 */
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listAppWidgets } from "./appWidgets";
import { diffRatio, writeDiff } from "./crossBrowserComposite";
import { type Shard, shardFlag, sliceShard } from "./gateScope";
import { orphanBaselineDirs } from "./orphanBaselines";
import { listUplinkWidgets } from "./uplinkWidgets";
import { renderWidgets, type WidgetRenderConfig } from "./widgetRenderHarness";
import { listWidgets } from "./widgets";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASELINE_ROOT = resolve(HERE, "../visual-baselines");
const LOCAL_DOCS = resolve(HERE, "../../../local_docs");
const ACTUAL_ROOT = resolve(LOCAL_DOCS, "renders/_visual-gate");
const DIFF_OUT = resolve(LOCAL_DOCS, "renders/_visual-gate-diffs");

// Same-engine, same-OS, fixed-clock renders are deterministic, so the
// steady-state diff is ~0. A small non-zero ceiling absorbs incidental
// antialiasing jitter without letting a real regression through. Ratio, not a
// fixed pixel count, so it scales with widget size.
const ALLOWED_RATIO = 0.002;

const ENGINES = ["chromium", "firefox", "webkit"] as const;
type Engine = (typeof ENGINES)[number];

function usage(): never {
  console.error(
    "Usage: visual-gate --engine <chromium|firefox|webkit> [--update] [--widget <id>] [--shard <i>/<n>]",
  );
  process.exit(1);
}

/** Baselines drop the `renders/` prefix the widget outPath carries so the tree
 *  reads `visual-baselines/<engine>/<widget>-widget/...`. */
function baselineDirFor(engine: Engine, config: WidgetRenderConfig): string {
  return resolve(
    BASELINE_ROOT,
    engine,
    config.outPath.replace(/^renders\//, ""),
  );
}

interface Failure {
  widget: string;
  name: string;
  kind: "drift" | "missing-baseline" | "no-renders" | "orphan-baseline";
  ratio?: number;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const engineIdx = args.indexOf("--engine");
  const engine = engineIdx !== -1 ? args[engineIdx + 1] : undefined;
  if (!engine || !ENGINES.includes(engine as Engine)) usage();
  const update = args.includes("--update");
  const widgetIdx = args.indexOf("--widget");
  const widgetId = widgetIdx !== -1 ? args[widgetIdx + 1] : undefined;

  // Select EVERY config for this id, not just the first: multiple render
  // configs can share a `widgetId` (e.g. landing-status has three,
  // landing-widget / landing-terrains / landing-status-widget). A singular
  // getWidget() lookup rendered only the first, silently hiding the others'
  // drift: and, via this same scoping in update-baselines, never regenerating
  // their baselines. Match by widgetId OR a config's own `label`, so a label
  // still scopes to its single config.
  const all = [
    ...listWidgets(),
    ...(await listUplinkWidgets()),
    ...(await listAppWidgets()),
  ];
  const selected = widgetId
    ? all.filter((c) => c.widgetId === widgetId || c.label === widgetId)
    : [...all];
  if (selected.length === 0) {
    console.error(widgetId ? `Unknown widget id: ${widgetId}` : "No widgets");
    process.exit(1);
  }
  const shard: Shard | undefined = shardFlag(args);
  const configs = [...sliceShard(selected, shard)];
  if (configs.length === 0) {
    console.error(
      `Shard ${shard?.index}/${shard?.count} holds no render config.`,
    );
    process.exit(1);
  }
  if (shard) {
    console.log(
      `${engine}: shard ${shard.index}/${shard.count}, ${configs.length} of ${selected.length} render config(s).`,
    );
  }
  const checksOrphans = !widgetId && (shard === undefined || shard.index === 1);

  const actualBase = resolve(ACTUAL_ROOT, engine);
  // Render every widget for this engine into an isolated, gitignored dir.
  // outSuffix stays empty: the engine is encoded in the directory, not the
  // filename, so baseline filenames match across engines.
  await renderWidgets(configs, {
    engine: engine as Engine,
    outSuffix: "",
    outBase: actualBase,
  });

  if (update) {
    let written = 0;
    for (const config of configs) {
      const actualDir = resolve(actualBase, config.outPath);
      const baselineDir = baselineDirFor(engine as Engine, config);
      const renders = await pngFiles(actualDir);
      // Guard against wiping a widget's baselines when a render unexpectedly
      // produces nothing. Skip the wholesale replace rather than delete good
      // baselines and repopulate with nothing.
      //
      // The two ways a config renders nothing are NOT symmetric, measured
      // 2026-09-17: a fixtures directory that does not EXIST makes
      // renderOneWidget throw ENOENT, which is loud and stops the run, while
      // one that exists and is EMPTY returns quietly after printing "No
      // fixtures found". Only the second reaches here, and only the second is
      // the dangerous one. Gate mode has its own assertion for it below.
      if (renders.length === 0) {
        console.warn(
          `  ! ${config.widgetId}: 0 renders produced, leaving baselines untouched.`,
        );
        continue;
      }
      // Replace the widget's baseline dir wholesale so renders that are no longer produced (renamed fixtures/modes) don't leave orphans behind.
      await rm(baselineDir, { recursive: true, force: true });
      await mkdir(baselineDir, { recursive: true });
      for (const file of renders) {
        await cp(join(actualDir, file), join(baselineDir, file));
        written++;
      }
    }
    if (checksOrphans) {
      for (const dir of await orphanBaselineDirs(
        resolve(BASELINE_ROOT, engine),
        selected,
      )) {
        await rm(resolve(BASELINE_ROOT, engine, dir), {
          recursive: true,
          force: true,
        });
        console.log(`  - pruned orphan baseline directory ${dir}`);
      }
    }
    console.log(`✓ Updated ${written} ${engine} baseline(s).`);
    return;
  }

  // Gate mode.
  // Bootstrap escape hatch: if this engine has no committed baselines at all,
  // the gate hasn't been established yet: pass with a loud warning rather
  // than fail every render as "missing baseline". This keeps `main` green on
  // first land (so the deploy pipeline runs) until `update-baselines` commits
  // the first set. Once ANY baseline exists, a missing one for a new widget is
  // a real failure again.
  if (!(await hasAnyBaseline(engine as Engine))) {
    console.warn(
      `⚠ No ${engine} baselines committed yet: skipping the visual gate.\n` +
        `  Establish them with: gh workflow run update-baselines.yml --ref ` +
        `${process.env.GITHUB_REF_NAME ?? "<branch>"}`,
    );
    return;
  }
  await rm(DIFF_OUT, { recursive: true, force: true });
  const failures: Failure[] = [];
  let compared = 0;
  for (const config of configs) {
    const actualDir = resolve(actualBase, config.outPath);
    const baselineDir = baselineDirFor(engine as Engine, config);
    const baselineNames = new Set(await pngFiles(baselineDir));
    const actualNames = await pngFiles(actualDir);
    // A config that rendered NOTHING is the one shape the loop below cannot
    // report, because the loop is over the renders themselves: no renders, no
    // iterations, no findings, and the run ends "✓ No visual drift". A widget
    // producing nothing then reads exactly like a widget that is perfect, and
    // this gate exists to sign off 37 widgets' appearance.
    //
    // Measured 2026-09-17 by planting a config on an empty fixtures directory:
    // the whole gate exited 0 saying "compared 0 render(s) ... ✓ No visual
    // drift". The harness does print "No fixtures found", but one stdout line
    // among hundreds in a CI log is not an instrument.
    if (actualNames.length === 0) {
      failures.push({
        widget: config.label ?? config.widgetId,
        name: config.outPath,
        kind: "no-renders",
      });
      continue;
    }
    for (const file of actualNames) {
      const actualPath = join(actualDir, file);
      const baselinePath = join(baselineDir, file);
      if (!baselineNames.has(file)) {
        const outDir = resolve(DIFF_OUT, engine, config.widgetId);
        await mkdir(outDir, { recursive: true });
        await cp(
          actualPath,
          join(outDir, `${file.replace(/\.png$/, "")}.actual.png`),
        );
        failures.push({
          widget: config.widgetId,
          name: file,
          kind: "missing-baseline",
        });
        continue;
      }
      compared++;
      const ratio = await diffRatio(actualPath, baselinePath);
      if (ratio > ALLOWED_RATIO) {
        const outDir = resolve(DIFF_OUT, engine, config.widgetId);
        await mkdir(outDir, { recursive: true });
        const stem = file.replace(/\.png$/, "");
        await cp(baselinePath, join(outDir, `${stem}.baseline.png`));
        await cp(actualPath, join(outDir, `${stem}.actual.png`));
        await writeDiff(
          baselinePath,
          actualPath,
          join(outDir, `${stem}.diff.png`),
        );
        failures.push({
          widget: config.widgetId,
          name: file,
          kind: "drift",
          ratio,
        });
      }
    }
  }

  if (checksOrphans) {
    for (const dir of await orphanBaselineDirs(
      resolve(BASELINE_ROOT, engine),
      selected,
    )) {
      failures.push({ widget: dir, name: dir, kind: "orphan-baseline" });
    }
  }

  console.log(
    `\n${engine}: compared ${compared} render(s) against baselines ` +
      `(threshold ${(ALLOWED_RATIO * 100).toFixed(2)}%).`,
  );
  // A run that compared nothing has checked nothing, and printing the zero is
  // not the same as refusing it: the number above was already on screen on the
  // day this gate passed a config that rendered nothing. Asserted rather than
  // reported, so the whole gate going dark (a bundle that registers no widget,
  // a probe that throws before any render) fails instead of reading as clean.
  if (compared === 0) {
    console.error(
      `\n✗ ${engine}: 0 renders were compared against a baseline, so this run ` +
        `checked nothing.\n` +
        `  Every config either produced no render or had no baseline. That is a\n` +
        `  broken run, not a clean one: fix the renders, or establish baselines\n` +
        `  with update-baselines.yml.`,
    );
    process.exitCode = 1;
  }
  if (failures.length === 0) {
    if (compared > 0) console.log(`✓ No visual drift.`);
    return;
  }

  console.error(`\n✗ ${failures.length} visual difference(s):`);
  for (const f of failures) {
    console.error(
      f.kind === "no-renders"
        ? `  NO RENDERS: ${f.widget} produced nothing (${f.name})`
        : f.kind === "orphan-baseline"
          ? `  ORPHAN baseline directory: ${f.name} (no render config writes to it)`
          : f.kind === "missing-baseline"
            ? `  MISSING baseline: ${f.widget}/${f.name}`
            : `  DRIFT ${((f.ratio ?? 0) * 100).toFixed(2)}%: ${f.widget}/${f.name}`,
    );
  }
  if (failures.some((f) => f.kind === "orphan-baseline")) {
    console.error(
      `\nAn ORPHAN directory is left over from a renamed or removed widget and is\n` +
        `never compared. An unscoped update-baselines run prunes it.`,
    );
  }
  const ref = process.env.GITHUB_REF_NAME ?? "<branch>";
  if (failures.some((f) => f.kind === "no-renders")) {
    console.error(
      `\nA NO RENDERS config is not a baseline problem and regenerating will not\n` +
        `fix it: the widget drew nothing, so there is nothing to capture. Check\n` +
        `its fixtures directory exists and holds fixtures: one that is missing\n` +
        `throws, one that is EMPTY renders nothing quietly.`,
    );
  }
  console.error(
    `\nIf these changes are intended, regenerate the baselines on CI:\n` +
      `    gh workflow run update-baselines.yml --ref ${ref}` +
      (widgetId ? ` -f widget=${widgetId}` : "") +
      `\n(diff images written to local_docs/renders/_visual-gate-diffs/, ` +
      `uploaded as a CI artifact on failure).`,
  );
  process.exit(1);
}

/** PNG filenames in a directory; empty if the directory doesn't exist. */
async function pngFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".png"));
  } catch {
    return [];
  }
}

/** True if any `.png` baseline exists anywhere under this engine's baseline
 *  tree: used to detect the not-yet-bootstrapped state. */
async function hasAnyBaseline(engine: Engine): Promise<boolean> {
  try {
    const all = await readdir(resolve(BASELINE_ROOT, engine), {
      recursive: true,
    });
    return all.some((f) => f.endsWith(".png"));
  } catch {
    return false;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
