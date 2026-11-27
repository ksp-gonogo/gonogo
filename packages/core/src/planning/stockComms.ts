import {
  type StockCommsModelData,
  type StockCurveKey,
  type StockPairFacts,
  stockCommsModel,
  stockPairKey,
} from "@ksp-gonogo/prediction";
import type {
  CommsEditorLinks,
  CommsLinkOrder,
  CommsModelInput,
  CommsStockModel,
} from "@ksp-gonogo/sitrep-sdk";
import type { BuiltinCommsModel } from "../liveRun/commsModel";
import { num } from "./editorAdapter";

const TOPIC = "comms.stockModel";

/** A curve's keys as numbers, or `null` where there is no curve or a key is not a number, which leaves a pair in range of it not known. */
function keysOf(
  keys: CommsStockModel["nodes"][number]["relayCurve"],
): readonly StockCurveKey[] | null {
  if (!keys) return null;
  const read: StockCurveKey[] = [];
  for (const k of keys) {
    const time = num(k.time);
    const value = num(k.value);
    const inTangent = num(k.inTangent);
    const outTangent = num(k.outTangent);
    if (
      time === undefined ||
      value === undefined ||
      inTangent === undefined ||
      outTangent === undefined
    )
      return null;
    read.push({ time, value, inTangent, outTangent });
  }
  return read;
}

/**
 * The order the game holds each node's links in, as `comms.stockModel` states
 * it, or `null` unless it gives the time it was read at and every node's order.
 */
function linkOrderOf(model: CommsStockModel): CommsLinkOrder | null {
  const ut = num(model.linkOrderUt);
  if (ut === undefined) return null;
  const nodes: Record<string, { places: (string | null)[]; free: number[] }> =
    {};
  for (const n of model.nodes) {
    if (!n.linkOrder || !n.freePlaces) return null;
    const free = n.freePlaces.map((p) => num(p));
    if (!free.every((p): p is number => p !== undefined)) return null;
    nodes[n.id] = {
      places: n.linkOrder.map((id) => (id === "" ? null : id)),
      free,
    };
  }
  return { ut, nodes };
}

/**
 * The stock comms model's input from what `comms.stockModel` last said, or `null`
 * while it has said nothing. The pairs and nodes arrive as lists and the model
 * reads them by id. A pair with no signal multiplier is left out, so it is not
 * known, and a range that is absent stays absent.
 */
export function stockCommsInput(
  model: CommsStockModel | undefined,
): (CommsModelInput & { value: StockCommsModelData }) | null {
  if (model === undefined) return null;
  const pairs: Record<string, StockPairFacts> = {};
  for (const p of model.pairs) {
    const signalMultiplier = num(p.signalMultiplier);
    if (signalMultiplier === undefined) continue;
    pairs[stockPairKey(p.first, p.second)] = {
      relayRelayRange: num(p.relayRelayRange) ?? null,
      firstRelaySecondTransmitRange:
        num(p.firstRelaySecondTransmitRange) ?? null,
      secondRelayFirstTransmitRange:
        num(p.secondRelayFirstTransmitRange) ?? null,
      signalMultiplier,
    };
  }
  const distanceOffsets: Record<string, number> = {};
  for (const n of model.nodes) {
    const offset = num(n.distanceOffset);
    if (offset !== undefined) distanceOffsets[n.id] = offset;
  }
  const data: StockCommsModelData = {
    linkOrder: linkOrderOf(model),
    pairs,
    curves: Object.fromEntries(
      model.nodes.map((n) => [
        n.id,
        { relay: keysOf(n.relayCurve), transmit: keysOf(n.transmitCurve) },
      ]),
    ),
    distanceOffsets,
    occluders: model.occluders.flatMap((o) => {
      const radiusX = num(o.radiusX);
      const radiusY = num(o.radiusY);
      const radiusZ = num(o.radiusZ);
      const bodyIndex = num(o.bodyIndex);
      return bodyIndex === undefined ||
        radiusX === undefined ||
        radiusY === undefined ||
        radiusZ === undefined
        ? []
        : [{ bodyIndex, radiusX, radiusY, radiusZ }];
    }),
  };
  return { value: data };
}

/** Whether the Topic's payload has the shape of `comms.stockModel`, so what is read from it is read from a list. */
function isStockModel(value: unknown): value is CommsStockModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "pairs" in value &&
    Array.isArray(value.pairs) &&
    "nodes" in value &&
    Array.isArray(value.nodes) &&
    "occluders" in value &&
    Array.isArray(value.occluders)
  );
}

/** The id a comms model is given the craft in the vehicle editor by. */
export const EDITOR_CRAFT_ID = "craft";

/**
 * The stock comms model's input with the craft in the vehicle editor added as a node:
 * its relay and transmit curves from the editor links, and for each station, and each
 * other craft of the save the links list, the three ranges the game's range model gives
 * that pair. A station the stock model did not describe,
 * or one the editor links gave no ranges for, has no pair and so is not known.
 * Without editor links the input is the network's alone and the craft is not known.
 */
export function stockEditorInput(
  model: CommsStockModel | undefined,
  links: CommsEditorLinks | undefined,
): ReturnType<typeof stockCommsInput> {
  const base = stockCommsInput(model);
  if (base === null || links === undefined) return base;
  const data = base.value;
  const pairs: Record<string, StockPairFacts> = { ...data.pairs };
  for (const node of links.nodes) {
    pairs[stockPairKey(EDITOR_CRAFT_ID, `ground:${node.id}`)] = {
      relayRelayRange: num(node.relayRelayRange) ?? null,
      firstRelaySecondTransmitRange:
        num(node.craftRelayStationTransmitRange) ?? null,
      secondRelayFirstTransmitRange:
        num(node.stationRelayCraftTransmitRange) ?? null,
      signalMultiplier: 1,
    };
  }
  /* The save's other craft carry their own id, and the editor craft's is the first of the two in a pair's key, as it is before a station's. */
  for (const node of links.craft ?? []) {
    pairs[stockPairKey(EDITOR_CRAFT_ID, node.id)] = {
      relayRelayRange: num(node.relayRelayRange) ?? null,
      firstRelaySecondTransmitRange:
        num(node.craftRelayStationTransmitRange) ?? null,
      secondRelayFirstTransmitRange:
        num(node.stationRelayCraftTransmitRange) ?? null,
      signalMultiplier: 1,
    };
  }
  return {
    value: {
      ...data,
      pairs,
      curves: {
        ...data.curves,
        [EDITOR_CRAFT_ID]: {
          relay: keysOf(links.relayCurve),
          transmit: keysOf(links.transmitCurve),
        },
      },
    },
  };
}

function isEditorLinks(value: unknown): value is CommsEditorLinks {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodes" in value &&
    Array.isArray(value.nodes)
  );
}

/** The stock model as Planning follows it for the craft in the vehicle editor. */
export const stockEditorBuiltin: BuiltinCommsModel = {
  id: stockCommsModel.id,
  model: stockCommsModel,
  deps: [TOPIC, "comms.editorLinks"],
  data: (topics) => {
    const said = topics[TOPIC];
    const links = topics["comms.editorLinks"];
    return stockEditorInput(
      isStockModel(said) ? said : undefined,
      isEditorLinks(links) ? links : undefined,
    );
  },
};

/** The comms model the app carries itself: the stock one, used when no registered model applies. */
export const stockCommsBuiltin: BuiltinCommsModel = {
  id: stockCommsModel.id,
  model: stockCommsModel,
  deps: [TOPIC],
  data: (topics) => {
    const said = topics[TOPIC];
    return stockCommsInput(isStockModel(said) ? said : undefined);
  },
};
