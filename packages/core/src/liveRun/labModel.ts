import {
  type PredictionModel,
  registerPredictionModel,
  type TopicPayload,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { getPredictionModels } from "@ksp-gonogo/sitrep-sdk/registry";
import { labDataStore, labScienceStore } from "@ksp-gonogo/sitrep-sdk/spine";
import { num } from "../planning/editorAdapter";

type Labs = TopicPayload<"science.lab"> | undefined;

export const labData = labDataStore;
export const labScience = labScienceStore;

/**
 * The model of every science lab of the craft that is processing data: its data
 * drains in proportion to what is left, and each Mit drained makes the lab's
 * yield of science, until the lab holds its cap of science.
 *
 * A lab that is not producing right now is left out, so its figures stay as
 * observed. The electric charge the converter draws is taken as there to draw,
 * since the converter's own share of the time it runs is not read.
 */
export function labModel(labs: Labs): PredictionModel | null {
  if (!labs || labs.length === 0) return null;
  const stores: NonNullable<PredictionModel["stores"]>[number][] = [];
  const processes: NonNullable<PredictionModel["processes"]>[number][] = [];
  for (const lab of labs) {
    if (lab.partId == null || lab.producing !== true) continue;
    const data = num(lab.dataStored?.in("Mit"));
    const room = num(lab.dataStorage?.in("Mit"));
    const science = num(lab.storedScience?.in("science"));
    const cap = num(lab.scienceCap?.in("science"));
    /* Science a second: the rate is per game day, and a second of it is the amount of science made in one. */
    const ratePerMit = num(
      lab.scienceRatePerMit?.times(value("s", 1)).in("science"),
    );
    const yielded = num(lab.scienceYield);
    if (
      data === undefined ||
      room === undefined ||
      science === undefined ||
      cap === undefined ||
      ratePerMit === undefined ||
      yielded === undefined ||
      data <= 0 ||
      yielded <= 0
    )
      continue;
    /* The share of the data held that is processed each second: the rate at one Mit, which the game computes without the data in it, over the yield. */
    const share = ratePerMit / yielded;
    const name = lab.partName ?? "Science lab";
    stores.push(
      {
        resource: labData(lab.partId),
        capacity: room,
        amount: data,
        label: `${name} data`,
      },
      {
        resource: labScience(lab.partId),
        capacity: cap,
        amount: science,
        label: `${name} science`,
      },
    );
    processes.push({
      partId: lab.partId,
      inputs: { [labData(lab.partId)]: share },
      outputs: { [labScience(lab.partId)]: yielded * share },
      scaledBy: labData(lab.partId),
    });
  }
  return processes.length === 0
    ? null
    : { id: "science.lab", stores, processes };
}

/** Why no stored science is predicted, for the labs last received. */
function labsNotKnown(payload: unknown): string {
  const labs = (payload ?? []) as NonNullable<Labs>;
  if (labs.length === 0) return "no stock lab is read on this craft";
  /* A lab that gives no converter reading is one nothing can be said of, which is not the same as one the run chose not to drain. */
  const unread = labs.some(
    (lab) => lab.scienceRatePerMit == null || lab.scienceYield == null,
  );
  return unread
    ? "a lab here gives no stock converter to read, so what it makes is not modelled"
    : "the live run drains no lab, so every stored figure is exact as observed";
}

export const LAB_MODEL = {
  id: "science.lab",
  deps: ["science.lab"],
  build: (topics: { "science.lab": Labs }) => labModel(topics["science.lab"]),
  publishes: [
    {
      topic: "science.lab",
      field: "storedScience",
      entryKey: "partId",
      store: labScienceStore,
      unit: "science",
      notKnown: labsNotKnown,
    },
  ],
} as const;

/** Registers the lab model with the prediction, once. */
export function registerLabModel(): void {
  if (getPredictionModels().some((m) => m.id === LAB_MODEL.id)) return;
  registerPredictionModel(LAB_MODEL);
}

registerLabModel();
