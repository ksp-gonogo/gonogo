/**
 * Render configs for the widgets the app registers, from `packages/app/scripts/widgets.ts`,
 * so the gate renders them like the built-in widgets.
 */
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { WidgetRenderConfig } from "./widgetRenderHarness";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../../app");
const COMPONENTS_SRC = resolve(HERE, "../src");

/** The app's configs list `fixturesPath` under its own `src/`; the harness resolves it under the components `src/`. */
export async function listAppWidgets(): Promise<WidgetRenderConfig[]> {
  const { listWidgets }: { listWidgets: () => readonly WidgetRenderConfig[] } =
    await import(pathToFileURL(resolve(APP, "scripts", "widgets.ts")).href);
  return listWidgets().map((config) => ({
    ...config,
    fixturesPath: relative(
      COMPONENTS_SRC,
      resolve(APP, "src", config.fixturesPath),
    ),
  }));
}
