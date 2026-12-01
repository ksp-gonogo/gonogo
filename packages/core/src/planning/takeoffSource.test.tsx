// @vitest-environment jsdom

import {
  balanceOf,
  type FramedRequest,
  type PredictionClient,
  type PredictionInput,
  type PredictionRequest,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  clearAeroModels,
  getModeSource,
  registerAeroModel,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { tableAero } from "../../../prediction/src/test/tableAero";
import { asTheWorkerHandsOn } from "../test/helpers";
import tables from "./__fixtures__/aeris4a-far-tables.json";
import editor from "./__fixtures__/editor-aeris4a.json";
import {
  resetPlanningRun,
  setPathSource,
  setPlanningSettleForTests,
  setPlanningSteps,
  setPredictionClient,
  usePlanningBalance,
  usePlanningTakeoff,
} from "./planningRun";

/*
 * The Aeris 4A as a game with FAR sent it, with the table FAR's own editor
 * simulator gave for it from the same load. The Flight Plan's take-off
 * readout (the Lift and Thrust rows, the Lift-off row and the Speed and
 * Height plots) draws what planning's prediction says. These tests hold that
 * to FAR's table when one is present, and show the same craft flown by stock
 * drag gives other figures, so a fall back to stock would be seen.
 */

/* Each test awaits the round a change starts at once; how long a change waits to start one is tested on its own. */
beforeAll(() => setPlanningSettleForTests(0));
afterAll(() => setPlanningSettleForTests(undefined));

const PAD_UT = 50_000;
const takeOff = [
  {
    id: "up",
    kind: "take-off",
    inputs: { pitch: value("°", 12), until: value("m", 150) },
    intents: [],
  },
];

type Heard = (p: unknown, v: number | undefined, c: boolean) => void;

function startPlanning() {
  const watchers = new Map<string, Heard>();
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: () => undefined,
  });
  const say = (topic: string, payload: unknown) =>
    watchers.get(topic)?.(payload, PAD_UT, true);
  say("spaceCenter.scene", { scene: "Editor" });
  return { say, stop, watched: () => [...watchers.keys()] };
}

const sayEditor = (
  say: (topic: string, payload: unknown) => void,
  aerodynamics: string,
) => {
  say("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        radius: editor.body.radius,
        gravParameter: editor.body.mu,
        rotationPeriod: editor.body.rotationPeriod,
      },
    ],
  });
  say("editor.craft", editor.craft);
  say("editor.parts", editor.parts);
  say("editor.launch", editor.launch);
  say("editor.physics", { ...editor.physics, aerodynamics });
};

interface Asked {
  input: PredictionInput;
  aero: { data: unknown } | undefined;
}

/** A client that flies in this thread by the real prediction, with FAR's table read by the stand-in model when the request names a model. */
function inThread() {
  const asked: Asked[] = [];
  const balances: Array<{ aero: boolean }> = [];
  let settled: Promise<unknown> = Promise.resolve();
  const client: PredictionClient = {
    predict: ((request: PredictionRequest | FramedRequest) => {
      const { input, aero, onPartial, paths } = request;
      asked.push({ input, aero: aero as Asked["aero"] });
      const hand = asTheWorkerHandsOn(request);
      const flown = predict(input, {
        ...(aero ? { aero: tableAero, aeroData: aero.data } : {}),
        batches: 1,
        paths,
        onPartial: onPartial && ((p) => onPartial(hand.each(p) as never)),
      }).then(hand.each);
      settled = flown;
      return flown;
    }) as PredictionClient["predict"],
    balance: ({ craft, hangar, aero }) => {
      balances.push({ aero: aero !== undefined });
      return Promise.resolve(
        balanceOf(
          craft,
          undefined,
          hangar,
          aero ? { model: tableAero, data: aero.data } : undefined,
        ),
      );
    },
    full: () => Promise.resolve(undefined),
    cancel: () => undefined,
    dispose: () => undefined,
  };
  return {
    client,
    asked,
    balances,
    /* The bodies are placed before a flight starts, so a turn of the event loop lets the flight begin. */
    idle: async () => {
      await new Promise((tick) => setTimeout(tick, 0));
      await settled;
    },
  };
}

let sayTopic: ((topic: string, payload: unknown) => void) | undefined;

let seen: {
  takeoff: ReturnType<typeof usePlanningTakeoff>;
  balance: ReturnType<typeof usePlanningBalance>;
};

function Readout() {
  seen = { takeoff: usePlanningTakeoff(), balance: usePlanningBalance() };
  return null;
}

describe("the take-off readout's source for the Aeris 4A", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    resetPlanningRun();
    clearAeroModels();
    seen = { takeoff: undefined, balance: undefined };
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    clearAeroModels();
  });

  /* Stopping the source clears the planning state, which a mounted readout hears, so it is done inside act. */
  const close = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 100));
      stop?.();
      stop = undefined;
    });

  const register = () =>
    registerAeroModel({
      id: "far",
      module: { url: "data:text/javascript,", export: "far" },
      /* The table is an Uplink's Topic, which the sitrep-sdk has no id for. */
      deps: ["aero.editorTables" as never],
      data: (topics) =>
        (topics as Record<string, unknown>)["aero.editorTables"]
          ? { value: { tables: tables.tables } }
          : null,
    });

  async function open(
    aerodynamics: string,
    flight: ReturnType<typeof inThread>,
    withTable: boolean,
  ) {
    render(<Readout />);
    await act(async () => {
      setPredictionClient(flight.client);
      setPathSource(keplerSource);
      setPlanningSteps(takeOff as never);
      const started = startPlanning();
      stop = started.stop;
      sayTopic = started.say;
      if (withTable) started.say("aero.editorTables", tables);
      sayEditor(started.say, aerodynamics);
      await new Promise((r) => setTimeout(r, 0));
    });
    if (flight.asked.length > 0) {
      await act(async () => {
        await flight.idle();
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    await act(async () => {});
  }

  const mainOf = (flown: Awaited<ReturnType<typeof predict>>) =>
    flown?.runs.find((r) => r.weight === 0)?.takeoff;

  it("takes every figure from the prediction flown by FAR's table, and by stock drag when the game flies stock", async () => {
    const stock = inThread();
    await open("stock", stock, false);
    expect(stock.asked).toHaveLength(1);
    expect(stock.asked[0].aero).toBeUndefined();
    const stockTakeoff = seen.takeoff;
    const stockBalance = seen.balance;
    expect(stockTakeoff).toBeDefined();
    expect(stockBalance).toBeDefined();
    await act(async () => {
      stop?.();
      stop = undefined;
      resetPlanningRun();
    });
    register();
    const far = inThread();
    await open("far", far, true);
    expect(far.asked).toHaveLength(1);
    expect(far.asked[0].aero?.data).toEqual({ tables: tables.tables });
    expect(far.balances.every((b) => b.aero)).toBe(true);
    expect(far.balances.length).toBeGreaterThan(0);

    /* The readout's rows and plots are FAR's prediction exactly. */
    const reference = await predict(far.asked[0].input, {
      aero: tableAero,
      aeroData: { tables: tables.tables },
      batches: 1,
      paths: keplerSource,
    });
    const referenceMain = mainOf(reference);
    expect(referenceMain).toBeDefined();
    expect(seen.takeoff?.main).toEqual(referenceMain);
    expect(seen.balance).toEqual(
      balanceOf(far.asked[0].input.craft, undefined, true, {
        model: tableAero,
        data: { tables: tables.tables },
      }),
    );

    /* And they are not the stock figures: the same craft flown by stock drag gives other ones. */
    expect(seen.takeoff?.main).not.toEqual(stockTakeoff?.main);
    expect(seen.takeoff?.main.profile).not.toEqual(stockTakeoff?.main.profile);
    expect(seen.balance).not.toEqual(stockBalance);
    await close();
  }, 180_000);

  it("drops the craft's balance once the plan has no steps to predict, rather than keeping the last one drawn", async () => {
    await open("stock", inThread(), false);
    expect(seen.balance).toBeDefined();
    await act(async () => {
      setPlanningSteps([]);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(seen.balance).toBeUndefined();
    await close();
  });

  it("keeps the same prediction's figures when only the comms it is drawn against change", async () => {
    await open("stock", inThread(), false);
    const before = seen.takeoff;
    expect(before).toBeDefined();
    await act(async () => {
      sayTopic?.("comms.groundStations", { stations: [] });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(seen.takeoff).toBe(before);
    await close();
  });

  it("says why when the worker cannot work out the balance, and draws none", async () => {
    register();
    const far = inThread();
    const warned: string[] = [];
    const refusing: PredictionClient = {
      ...far.client,
      balance: () => Promise.reject(new Error("the aero model did not load")),
    };
    render(<Readout />);
    await act(async () => {
      setPredictionClient(refusing, (message) => warned.push(message));
      setPathSource(keplerSource);
      setPlanningSteps(takeOff as never);
      const started = startPlanning();
      stop = started.stop;
      started.say("aero.editorTables", tables);
      sayEditor(started.say, "far");
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      await far.idle();
    });
    expect(seen.balance).toBeUndefined();
    expect(warned).toContain("The craft's balance could not be worked out");
    await close();
  }, 180_000);

  it("shows no take-off figures at all, and flies nothing, while FAR's table has not arrived", async () => {
    register();
    const far = inThread();
    await open("far", far, false);
    expect(far.asked).toHaveLength(0);
    expect(far.balances).toHaveLength(0);
    expect(seen.takeoff).toBeUndefined();
    expect(seen.balance).toBeUndefined();
    await close();
  });
});
