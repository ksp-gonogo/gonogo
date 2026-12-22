import {
  type BodyPlaces,
  type PredictionInput,
  placesSent,
  placesToSend,
  type SentPlaces,
  SolarSystem,
  stockCommsModel,
  type TrackPoint,
} from "@ksp-gonogo/prediction";
import {
  type CommsConfiguration,
  type CommsEditorLinks,
  type CommsGroundStations,
  type CommsModel,
  type CommsOcclusion,
  hydratePayload,
} from "@ksp-gonogo/sitrep-sdk";
import type { CommsModelSource } from "../liveRun/commsModel";
import {
  type DelayColumns,
  type DelaySample,
  type DelayWorldHeard,
  delayColumnsOf,
  delayWorldWith,
  type RelayAsks,
} from "../liveRun/delay";
import { delayHover } from "../liveRun/delayReasons";
import {
  type ContactRelay,
  type ContactSpan,
  type ContactWorld,
  contactFrame,
  contactsFor,
  contactWorld,
  type PlanningContacts,
  runDelay,
  runSpans,
} from "./commsContacts";

/** What a provider said of how the bodies turn, as a solar system takes it. */
export type BodyOrientations = Parameters<SolarSystem["withOrientations"]>[0];

/**
 * What a comms world is built from, as it crosses to a worker, which builds
 * the world from it as the page builds its own.
 */
export interface ContactWorldInputs {
  bodyName: string;
  /** What `comms.occlusion`, `comms.groundStations` and `comms.editorLinks` last said, absent where the Topic has said nothing. A copy that crossed to a worker has lost the methods of its quantities, which the worker restores. */
  occlusion?: CommsOcclusion;
  stations?: CommsGroundStations;
  links?: CommsEditorLinks;
  relays?: readonly ContactRelay[];
  antenna: boolean;
  model?: CommsModelSource;
  /** The id the comms model names the craft by, absent for the craft in the vehicle editor. */
  craftId?: string;
}

/** One flight to sweep: its track, the game time its run starts at, and whether it is the run the tiles read. */
export interface ContactSweepAsk {
  track: readonly TrackPoint[];
  baseUt: number;
  /** The seconds between the moments the run's delay is stated at. */
  delayEvery: number;
  /** True for the run the tiles read, which is swept for every figure. A drawn run is swept for its stretches in contact alone. */
  reading: boolean;
}

/** What a sweep found: the contacts of the run the tiles read or a drawn run's stretches, and the run's delay. */
export interface ContactSweepAnswer {
  contacts?: PlanningContacts;
  spans?: ContactSpan[];
  delay: { ut: number; seconds: number | null }[];
}

/**
 * One pass over the live run's route home: what the comms Topics said, the
 * comms model set up for the craft, the run's samples and the run times the
 * delay is stated at, and the bodies and other craft as the provider placed
 * and turned them.
 */
export interface LiveDelayAsk {
  world: DelayWorldHeard;
  model?: CommsModelSource;
  samples: readonly DelaySample[];
  times: readonly number[];
  placed: Pick<PredictionInput, "body" | "system">;
  turns: BodyOrientations;
  baseUt: number;
  relays: RelayAsks;
}

/** The delay along the live run's route home at each time asked, why it is not stated, or nothing where the bodies are not placed. */
export type LiveDelayAnswer = DelayColumns | { notKnown: string } | undefined;

/** A delay pass as it comes back: the answer, and the reasons a sample's delay is not known that have no sentence an operator reads, each once, for the page's debug log. */
export interface LiveDelayWorked {
  delay: LiveDelayAnswer;
  unworded: readonly string[];
}

/** What a page asks the contact worker. Rounds and worlds are named by numbers the page chooses. */
export type ContactSweepRequest =
  | ({
      /** The provider's places of the bodies, for the worker to keep until the next ones and read into every `placed` that names them. */
      type: "places";
      key: number;
    } & Record<keyof BodyPlaces, SentPlaces>)
  | {
      type: "placed";
      round: number;
      placed: Pick<PredictionInput, "body" | "system">;
      /** Names the `"places"` whose bodies `placed` is among, where it was sent with none of its own. */
      places?: number;
    }
  | {
      type: "orientations";
      round: number;
      added: BodyOrientations;
    }
  | { type: "world"; round: number; world: number; inputs: ContactWorldInputs }
  | ({
      type: "sweep";
      /** Echoed on the answer. */
      id: number;
      round: number;
      world: number;
    } & ContactSweepAsk)
  /** Sweeps no longer wanted: those still waiting are answered as dropped. */
  | { type: "drop"; ids: readonly number[] }
  | { type: "end"; round: number }
  | ({
      type: "delay";
      id: number;
      /** As on `"placed"`. */
      places?: number;
    } & LiveDelayAsk);

/** What the contact worker answers: one answer to each sweep and each delay pass. */
export type ContactSweepResponse =
  | ({ type: "delayed"; id: number } & LiveDelayWorked)
  | ({ type: "swept"; id: number } & ContactSweepAnswer)
  /** The sweep's round ended, or the sweep was dropped, before it was made. */
  | { type: "dropped"; id: number }
  | { type: "error"; id: number; message: string };

type Sweep = Extract<ContactSweepRequest, { type: "sweep" }>;
type Delay = Extract<ContactSweepRequest, { type: "delay" }>;
type World = ContactWorld | "no-model" | "no-stations";

const isCommsModel = (value: unknown): value is CommsModel =>
  typeof value === "object" &&
  value !== null &&
  "configure" in value &&
  typeof value.configure === "function";

/**
 * Answers a page's contact sweeps through `post`, one sweep at a time. The
 * run the tiles read is swept before the drawn runs that wait, and a round
 * that ends takes its waiting sweeps with it. `builtins` are the comms models
 * the app carries, found by id, and `load` imports a registered model's module.
 */
export function createContactSweepHandler(
  post: (response: ContactSweepResponse) => void,
  builtins: readonly CommsModel[] = [stockCommsModel],
  load: (url: string) => Promise<Record<string, unknown>> = (url) =>
    import(/* @vite-ignore */ url),
): (request: ContactSweepRequest) => void {
  const rounds = new Map<
    number,
    {
      system?: SolarSystem;
      worlds: Map<number, Promise<{ world: World; bodyName: string }>>;
    }
  >();
  const roundOf = (id: number) => {
    let round = rounds.get(id);
    if (!round) {
      round = { worlds: new Map() };
      rounds.set(id, round);
    }
    return round;
  };

  const configured = async (
    source: CommsModelSource,
  ): Promise<CommsConfiguration> => {
    const value = hydratePayload(source.value);
    if ("builtin" in source) {
      const model = builtins.find((b) => b.id === source.builtin);
      if (!model)
        throw new Error(`no comms model ${source.builtin} is carried`);
      return model.configure(value);
    }
    const model = (await load(source.module.url))[source.module.export];
    if (!isCommsModel(model))
      throw new Error(
        `${source.module.url} has no comms model ${source.module.export}`,
      );
    return model.configure(value);
  };

  const built = async (inputs: ContactWorldInputs) => ({
    bodyName: inputs.bodyName,
    world: contactWorld({
      bodyName: inputs.bodyName,
      occlusion: hydratePayload(inputs.occlusion),
      stations: hydratePayload(inputs.stations),
      links: hydratePayload(inputs.links),
      link: inputs.model ? await configured(inputs.model) : undefined,
      relays: inputs.relays,
      antenna: inputs.antenna,
      craftId: inputs.craftId,
    }),
  });

  const sweep = async (job: Sweep): Promise<ContactSweepResponse> => {
    const round = rounds.get(job.round);
    const building = round?.worlds.get(job.world);
    if (!round || !building) return { type: "dropped", id: job.id };
    const { world: heard, bodyName } = await building;
    if (rounds.get(job.round) !== round) return { type: "dropped", id: job.id };
    if (typeof heard === "string")
      return {
        type: "swept",
        id: job.id,
        ...(job.reading
          ? { contacts: contactsFor(heard, bodyName, job.track, job.baseUt) }
          : { spans: [] }),
        delay: [],
      };
    const world = round.system ? { ...heard, system: round.system } : heard;
    /* A run's delay is stated at moments its sweep tests, so both are read on one frame. */
    const frame = contactFrame(world, job.baseUt);
    return {
      type: "swept",
      id: job.id,
      ...(job.reading
        ? {
            contacts: contactsFor(
              world,
              bodyName,
              job.track,
              job.baseUt,
              frame,
            ),
          }
        : { spans: runSpans(world, job.track, job.baseUt, frame) }),
      delay: runDelay(world, job.track, job.baseUt, job.delayEvery, frame),
    };
  };

  const delay = async (job: Delay): Promise<ContactSweepResponse> => {
    const system = SolarSystem.of(job.placed)?.withOrientations(job.turns);
    if (!system)
      return { type: "delayed", id: job.id, delay: undefined, unworded: [] };
    const world = delayWorldWith(
      hydratePayload(job.world),
      job.model ? await configured(job.model) : undefined,
    );
    const unworded = new Set<string>();
    try {
      const columns = delayColumnsOf(
        world,
        job.samples,
        job.times,
        system,
        job.baseUt,
        job.relays,
        (reason) => unworded.add(reason),
      );
      return {
        type: "delayed",
        id: job.id,
        delay: columns,
        unworded: [...unworded],
      };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const words = delayHover(reason);
      if (words === "" && reason !== "") unworded.add(reason);
      return {
        type: "delayed",
        id: job.id,
        delay: { notKnown: words },
        unworded: [...unworded],
      };
    }
  };

  const waiting: (Sweep | Delay)[] = [];
  let sweeping = false;
  const pump = async () => {
    if (sweeping) return;
    sweeping = true;
    for (let job = waiting.shift(); job; job = waiting.shift()) {
      try {
        post(await (job.type === "delay" ? delay(job) : sweep(job)));
      } catch (e) {
        post({
          type: "error",
          id: job.id,
          message: e instanceof Error ? e.message : String(e),
        });
      }
      /* The messages that arrived during the sweep are taken before the next one starts, so a round that ended is not swept. */
      await new Promise((taken) => setTimeout(taken, 0));
    }
    sweeping = false;
  };

  /* What the newest `"places"` gave. */
  let places: ({ key: number } & BodyPlaces) | undefined;
  /* `placed` among the places it names. Where the worker does not hold them it is left with none, and its bodies are not placed. */
  const among = (
    placed: Pick<PredictionInput, "body" | "system">,
    key: number | undefined,
  ): Pick<PredictionInput, "body" | "system"> => {
    const ephemeris = placed.system?.ephemeris;
    if (key === undefined || !placed.system || !ephemeris) return placed;
    if (places?.key !== key) return { ...placed, system: undefined };
    return {
      ...placed,
      system: {
        ...placed.system,
        ephemeris: {
          ...ephemeris,
          bodies: places.bodies,
          analyticBodies: places.analyticBodies,
        },
      },
    };
  };

  return (asked) => {
    if (asked.type === "places") {
      places = {
        key: asked.key,
        bodies: placesSent(asked.bodies),
        analyticBodies: placesSent(asked.analyticBodies),
      };
      return;
    }
    /* A delay pass waits its turn, so it is given its places as it arrives, before newer ones replace them. */
    const request =
      asked.type === "delay"
        ? { ...asked, placed: among(asked.placed, asked.places) }
        : asked;
    if (request.type === "placed") {
      roundOf(request.round).system = SolarSystem.of(
        among(request.placed, request.places),
      );
      return;
    }
    if (request.type === "orientations") {
      const round = roundOf(request.round);
      round.system = round.system?.withOrientations(request.added);
      return;
    }
    if (request.type === "world") {
      const building = built(request.inputs);
      /* A world that cannot be built is said by each sweep that waits on it. */
      building.catch(() => undefined);
      roundOf(request.round).worlds.set(request.world, building);
      return;
    }
    if (request.type === "drop") {
      for (let i = waiting.length - 1; i >= 0; i--) {
        const job = waiting[i];
        if (job.type !== "sweep" || !request.ids.includes(job.id)) continue;
        post({ type: "dropped", id: job.id });
        waiting.splice(i, 1);
      }
      return;
    }
    if (request.type === "end") {
      rounds.delete(request.round);
      for (let i = waiting.length - 1; i >= 0; i--) {
        const job = waiting[i];
        if (job.type !== "sweep" || job.round !== request.round) continue;
        post({ type: "dropped", id: job.id });
        waiting.splice(i, 1);
      }
      return;
    }
    /* A delay pass and the run the tiles read go ahead of the drawn runs that wait. */
    if (request.type === "delay" || request.reading) {
      const drawn = waiting.findIndex((w) => w.type === "sweep" && !w.reading);
      waiting.splice(drawn < 0 ? waiting.length : drawn, 0, request);
    } else waiting.push(request);
    void pump();
  };
}

/** The worker a contact sweeper talks to, as much of `Worker` as it uses. */
export interface ContactWorkerLike {
  postMessage(message: ContactSweepRequest): void;
  addEventListener(
    type: "message",
    listener: (event: { data: ContactSweepResponse }) => void,
  ): void;
  terminate(): void;
}

/** The contact sweeps of one round of predictions for a craft and plan. */
export interface ContactSweepRound {
  /** Gives the bodies the round's prediction placed, which its flights are swept among. */
  placed(placed: Pick<PredictionInput, "body" | "system">): void;
  /** Adds what the provider said of how the bodies turn. */
  orientations(added: BodyOrientations): void;
  /** Gives a comms world, and answers the number its sweeps name it by. */
  world(inputs: ContactWorldInputs): number;
  /**
   * Sweeps one flight in a world. `answer` settles with nothing where the
   * round ended or the sweep was dropped first, or it could not be made.
   * `drop` says the sweep is no longer wanted, which spares it where it has
   * not started.
   */
  sweep(
    world: number,
    ask: ContactSweepAsk,
  ): { answer: Promise<ContactSweepAnswer | undefined>; drop: () => void };
  /** Ends the round: its waiting sweeps answer nothing. */
  end(): void;
}

/** Sweeps predicted flights for contact, and works out the live run's delay, away from the page's own thread. */
export interface ContactSweeper {
  round(): ContactSweepRound;
  /** The delay along the live run's route home. Where the pass could not be made, the answer says the delay is not known. */
  delay(ask: LiveDelayAsk): Promise<LiveDelayWorked>;
  dispose(): void;
}

/**
 * A {@link ContactSweeper} over a worker that answers with
 * {@link createContactSweepHandler}. `onError` is told what a sweep that could
 * not be made said.
 */
export function createContactSweeper(
  worker: ContactWorkerLike,
  onError?: (message: string) => void,
): ContactSweeper {
  let nextRound = 1;
  let nextWorld = 1;
  let nextSweep = 1;
  const asked = new Map<
    number,
    (answer: ContactSweepAnswer | undefined) => void
  >();
  const delays = new Map<number, (answer: LiveDelayWorked) => void>();
  worker.addEventListener("message", ({ data }) => {
    const delayed = delays.get(data.id);
    if (delayed) {
      delays.delete(data.id);
      if (data.type === "error") onError?.(data.message);
      delayed(
        data.type === "delayed"
          ? { delay: data.delay, unworded: data.unworded }
          : {
              delay: { notKnown: "" },
              unworded: data.type === "error" ? [data.message] : [],
            },
      );
      return;
    }
    if (data.type === "delayed") return;
    const answer = asked.get(data.id);
    asked.delete(data.id);
    if (data.type === "error") onError?.(data.message);
    if (data.type !== "swept") {
      answer?.(undefined);
      return;
    }
    const { type: _type, id: _id, ...found } = data;
    answer?.(found);
  });
  /*
   * The provider's places of the bodies the worker holds. Each message to a
   * worker is copied on the page's own thread, the places are nearly all of
   * what `placed` holds, and one answer of the provider is swept among by
   * every round and every delay pass made while it holds, so the worker is
   * sent each answer once.
   */
  let placesHeld: ({ key: number } & BodyPlaces) | undefined;
  let nextPlaces = 1;
  const withPlacesHeld = (
    placed: Pick<PredictionInput, "body" | "system">,
  ): { placed: Pick<PredictionInput, "body" | "system">; places?: number } => {
    const ephemeris = placed.system?.ephemeris;
    if (!placed.system || !ephemeris) return { placed };
    const { bodies, analyticBodies } = ephemeris;
    if (
      placesHeld?.bodies !== bodies ||
      placesHeld.analyticBodies !== analyticBodies
    ) {
      placesHeld = { key: nextPlaces++, bodies, analyticBodies };
      worker.postMessage({
        type: "places",
        key: placesHeld.key,
        bodies: placesToSend(bodies),
        analyticBodies: placesToSend(analyticBodies),
      });
    }
    return {
      placed: {
        ...placed,
        system: {
          ...placed.system,
          ephemeris: { ...ephemeris, bodies: {}, analyticBodies: {} },
        },
      },
      places: placesHeld.key,
    };
  };
  return {
    round: () => {
      const round = nextRound++;
      let ended = false;
      return {
        placed: (placed) => {
          if (!ended)
            worker.postMessage({
              type: "placed",
              round,
              ...withPlacesHeld(placed),
            });
        },
        orientations: (added) => {
          if (!ended)
            worker.postMessage({ type: "orientations", round, added });
        },
        world: (inputs) => {
          const world = nextWorld++;
          if (!ended)
            worker.postMessage({ type: "world", round, world, inputs });
          return world;
        },
        sweep: (world, ask) => {
          if (ended)
            return { answer: Promise.resolve(undefined), drop: () => {} };
          const id = nextSweep++;
          return {
            answer: new Promise((answer) => {
              asked.set(id, answer);
              worker.postMessage({ type: "sweep", id, round, world, ...ask });
            }),
            drop: () => {
              if (asked.has(id) && !ended)
                worker.postMessage({ type: "drop", ids: [id] });
            },
          };
        },
        end: () => {
          if (ended) return;
          ended = true;
          worker.postMessage({ type: "end", round });
        },
      };
    },
    delay: (ask) => {
      const id = nextSweep++;
      return new Promise((answer) => {
        delays.set(id, answer);
        worker.postMessage({
          type: "delay",
          id,
          ...ask,
          ...withPlacesHeld(ask.placed),
        });
      });
    },
    dispose: () => {
      for (const answer of asked.values()) answer(undefined);
      asked.clear();
      for (const answer of delays.values())
        answer({ delay: undefined, unworded: [] });
      delays.clear();
      worker.terminate();
    },
  };
}
