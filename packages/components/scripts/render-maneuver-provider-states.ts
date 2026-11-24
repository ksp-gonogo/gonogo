#!/usr/bin/env tsx
/**
 * Review renders for the Maneuver Planner presets that plan from the
 * propagation provider's answers, on a craft whose install has no provider
 * answering: the transfer to a body and a burn at a chosen time, each showing
 * what it is waiting for in place of a plan.
 *
 * Not registered in `widgets.ts`, for the reason `render-capability-locks.ts`
 * gives. Run via `pnpm --filter @ksp-gonogo/components exec tsx scripts/render-maneuver-provider-states.ts`.
 * Pass `--out <dir>` to write somewhere other than this checkout's `local_docs`.
 */
import { renderWidgets, type WidgetRenderConfig } from "./widgetRenderHarness";

const CONFIGS: WidgetRenderConfig[] = [
  {
    widgetId: "maneuver-planner",
    label: "maneuver-planner/provider-states",
    slug: "planner-provider-states",
    fixturesPath: "ManeuverPlanner/__fixtures__/provider-states",
    outPath: "renders/maneuver-provider-states",
    fullContent: true,
    modes: [
      {
        name: "transfer-to-mun-10x18",
        w: 10,
        h: 18,
        config: {
          defaultPreset: "transfer-to-body",
          defaultTransferBody: "Mun",
        },
      },
      {
        name: "burn-at-instant-10x18",
        w: 10,
        h: 18,
        config: { defaultPreset: "custom-ut" },
      },
      {
        name: "transfer-to-mun-5x18",
        w: 5,
        h: 18,
        config: {
          defaultPreset: "transfer-to-body",
          defaultTransferBody: "Mun",
        },
      },
    ],
  },
];

const outFlag = process.argv.indexOf("--out");
const outBase = outFlag !== -1 ? process.argv[outFlag + 1] : undefined;

renderWidgets(CONFIGS, { outBase }).catch((err) => {
  console.error(err);
  process.exit(1);
});
