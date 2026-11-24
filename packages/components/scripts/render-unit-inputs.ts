import { renderWidgets } from "./widgetRenderHarness";
import { getWidget } from "./widgets";

/** The unit input as the warp-to row and the maneuver planner's node editor draw it, into `--out`. */
const out = process.argv[process.argv.indexOf("--out") + 1];
const warp = getWidget("warp-control");
const planner = getWidget("maneuver-planner");
if (!warp || !planner) throw new Error("widget configs missing");
await renderWidgets(
  [
    {
      ...warp,
      outPath: "warp",
      modes: [
        {
          name: "warp-to-open",
          w: Number(process.env.WARP_W ?? 6),
          h: Number(process.env.WARP_H ?? 9),
          clicks: [{ selector: "button[aria-expanded]" }],
          forFixtures: ["rails-warp-1000x"],
        },
      ],
    },
    {
      ...planner,
      outPath: "planner",
      mustBeVisible: undefined,
      mustFitBoxes: false,
      modes: [
        {
          name: "node-editor-open",
          w: 8,
          h: 14,
          clicks: [
            { selector: '[role="tab"]:nth-of-type(2)' },
            ...(process.env.NOEDIT
              ? []
              : [{ selector: 'button[aria-label="Edit node"]' }]),
          ],
          forFixtures: [
            process.env.PLANNER_FIXTURE ?? "kerbin-suborbital-prograde-node",
          ],
        },
      ],
    },
  ],
  { outBase: out, fullContent: true },
);
