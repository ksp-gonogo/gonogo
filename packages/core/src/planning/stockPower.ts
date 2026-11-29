import type {
  EditorParts,
  EditorPhysics,
  PredictionCondition,
  PredictionGap,
  PredictionModel,
  PredictionResourceRate,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "./editorAdapter";

/** The id of the electric charge model the prediction carries for every craft. */
export const STOCK_ELECTRIC = "stock.electric";

const ELECTRIC_CHARGE = "ElectricCharge";

/* The share of what it asks for below which a command module gives no control (ModuleCommand). */
const COMMAND_SHARE = 0.9;

/**
 * The electric charge of the craft in the vehicle editor as a prediction
 * model, from each part's power rows in `editor.physics`: what each module
 * makes and draws at its rating, and what running short of charge takes from
 * the craft.
 *
 * - A solar panel makes its rating in sunlight, by how its face meets the star
 *   in the craft's attitude and its output curve at the star's distance
 * - A reaction wheel draws its rating times how hard the craft is steered
 * - An alternator makes its rating while its engine burns
 * - Command modules, lights and generators run at their rating while the
 *   editor has them on
 * - Transmitters draw nothing, as the flight sends no data
 *
 * With the charge gone and less made than drawn, the craft is out of power:
 * its reaction wheels and SAS stop and its antennas send nothing. A command
 * module that gets under 90 % of what it asks for gives no control, so the
 * craft takes no command unless a command part that needs no charge, such as
 * a crewed pod without a charge draw, is on it. A panel's temperature and
 * age efficiency are taken as 1.
 *
 * `undefined` when no part of the craft draws or makes charge. `starKnown`
 * false lists the gap that panels are taken to face the light.
 */
export function stockPowerModel(
  parts: {
    parts: readonly Pick<EditorParts["parts"][number], "id" | "modules">[];
  },
  physics: {
    parts: readonly Pick<
      EditorPhysics["parts"][number],
      "id" | "engines" | "power"
    >[];
  },
  starKnown: boolean,
): PredictionModel | undefined {
  const inCraft = new Set(parts.parts.map((p) => p.id));
  const resources: PredictionResourceRate[] = [];
  const drawsForCommand = new Set<string>();
  let panels = false;
  let switchedOff = false;
  let transmitting = false;
  let burningAlternator = false;
  let any = false;
  const add = (
    partId: string,
    perSecond: number,
    rest: Partial<PredictionResourceRate> = {},
  ) =>
    resources.push({
      partId,
      resource: ELECTRIC_CHARGE,
      perSecond,
      ...rest,
    });
  for (const part of physics.parts) {
    if (!inCraft.has(part.id)) continue;
    for (const flow of part.power ?? []) {
      any = true;
      const rate = num(flow.rate) ?? 0;
      if (flow.kind === "transmitter") {
        transmitting = true;
        continue;
      }
      if (!flow.onByDefault) {
        switchedOff = true;
        continue;
      }
      if (flow.kind === "command" && rate < 0) drawsForCommand.add(part.id);
      if (flow.kind === "solarPanel" && flow.panel) {
        panels = true;
        const curve = flow.panel.sunCurve.map((k) => ({
          x: num(k.time) ?? 0,
          y: num(k.value) ?? 0,
        }));
        add(part.id, rate, {
          when: { kind: "sunlit" },
          panel: {
            shape:
              flow.panel.shape === "cylindrical" ||
              flow.panel.shape === "spherical"
                ? flow.panel.shape
                : "flat",
            tracking: flow.panel.tracking,
            normal: [
              num(flow.panel.normal.x) ?? 0,
              num(flow.panel.normal.y) ?? 0,
              num(flow.panel.normal.z) ?? 0,
            ],
            ...(curve.length > 0 ? { distanceCurve: curve } : {}),
          },
        });
        continue;
      }
      if (flow.demand === "steering") {
        add(part.id, rate, { when: { kind: "steering" } });
        continue;
      }
      if (flow.demand !== "engine") {
        add(part.id, rate);
        continue;
      }
      if (part.engines.length === 0) {
        burningAlternator = true;
        continue;
      }
      add(part.id, rate, { when: { kind: "engine-lit", partId: part.id } });
    }
  }
  if (!any) return undefined;

  /* A command part on the craft that asks no charge keeps control however short the craft runs. */
  const keptBy = parts.parts
    .filter(
      (p) => p.modules.includes("ModuleCommand") && !drawsForCommand.has(p.id),
    )
    .map((p) => p.id);
  const conditions: PredictionCondition[] = [
    {
      id: "out-of-power",
      resource: ELECTRIC_CHARGE,
      atOrBelow: 0,
      supplyBelow: 1,
      effects: ["no-sas", "no-transmit"],
      mark: "Out of power",
      restoredMark: "Power restored",
    },
  ];
  if (drawsForCommand.size > 0)
    conditions.push({
      id: "no-control",
      resource: ELECTRIC_CHARGE,
      atOrBelow: 0,
      supplyBelow: COMMAND_SHARE,
      effects: ["no-control"],
      ...(keptBy.length > 0 ? { controlKeptBy: keptBy } : {}),
    });

  const gaps: PredictionGap[] = [];
  if (panels && !starKnown)
    gaps.push({
      id: "star-unknown",
      label: "The star's place is not known, so solar panels face the light",
    });
  if (switchedOff)
    gaps.push({
      id: "power-switched-off",
      label:
        "Panels, lights and converters switched off in the editor stay off",
    });
  if (transmitting)
    gaps.push({
      id: "transmission-draw",
      label: "Antennas draw no charge, as nothing is sent",
    });
  if (burningAlternator)
    gaps.push({
      id: "alternator-without-engine",
      label: "An alternator that is not on an engine makes no charge",
    });
  return { id: STOCK_ELECTRIC, resources, conditions, gaps };
}
