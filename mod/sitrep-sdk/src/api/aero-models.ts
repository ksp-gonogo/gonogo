import type { TopicId } from "../topics";
import {
  builtPilotUrl,
  type PilotModule,
  type PilotSettingsTopics,
} from "./pilots";
import type { PredictionGap } from "./prediction-models";

/**
 * A place or direction in the craft's frame, as `[x, y, z]`. Used by
 * {@link AeroFlow} and {@link AeroLoads}.
 *
 * @category Prediction
 */
export type AeroVector = readonly [x: number, y: number, z: number];

/**
 * A part's turn from its own frame to the craft's frame, as `[x, y, z, w]`.
 * Used by {@link AeroPart}.
 *
 * @category Prediction
 */
export type AeroRotation = readonly [
  x: number,
  y: number,
  z: number,
  w: number,
];

/**
 * The fields of a part an aero model may read: where it sits on the craft and
 * how it is turned, in metres. Used by {@link AeroPartState}.
 *
 * @category Prediction
 */
export interface AeroPart {
  /** The part's id, unique on the craft. */
  id: string;
  /** Where the part sits, in metres, in the craft's frame. */
  position: AeroVector;
  /** The turn from the part's frame to the craft's frame. */
  rotation: AeroRotation;
}

/**
 * A part still on the craft, with the state that changes how the air meets
 * it. Passed to {@link AeroModel.configure}.
 *
 * @category Prediction
 */
export interface AeroPartState<Part extends AeroPart = AeroPart> {
  /** The part, as the model's own part type describes it. */
  part: Part;
  /** The state of the part's parachute, for a part that has one. */
  parachute?: "stowed" | "semi-deployed" | "deployed";
}

/**
 * The air meeting the craft at one instant, in the craft's frame. Speeds are
 * in m/s, density in kg/m³, pressure in kPa and masses in tonnes. Passed to
 * {@link AeroConfiguration.loads}.
 *
 * @category Prediction
 */
export interface AeroFlow {
  /** The craft's velocity through the air, at its centre of mass. */
  velocity: AeroVector;
  /** The craft's rate of turn, in rad/s. */
  angularVelocity: AeroVector;
  /** The craft's centre of mass, in metres. */
  centreOfMass: AeroVector;
  /** The density of the air the craft is in, in kg/m³. Read by {@link AeroConfiguration.loads} to scale the forces. */
  density: number;
  /** The pressure of the air the craft is in, in kPa. Read by {@link AeroConfiguration.loads}, for a model whose figures depend on it. */
  pressure: number;
  /** The craft's speed through the air as a multiple of the speed of sound in that air, a pure number. Read by {@link AeroConfiguration.loads} to find the coefficients at this speed. */
  mach: number;
  /** Each part's mass now, in the order the parts were given to {@link AeroModel.configure}. */
  partMass: readonly number[];
  /** The pitch control, -1 to 1, with a positive turn pitching the nose up about `pitchAxis`. Absent leaves every control surface neutral. */
  pitchControl?: number;
  /** The axis in the craft's frame a nose-up turn is about, for `pitchControl`. */
  pitchAxis?: AeroVector;
}

/**
 * The air's push on the craft, in the craft's frame: force in kN and torque
 * about the centre of mass in kN·m. Returned by {@link AeroConfiguration.loads}.
 *
 * @category Prediction
 */
export interface AeroLoads {
  /** The force of the air on the craft, in kN along the craft's axes. Drag is its component against the velocity. */
  force: AeroVector;
  /** The torque of the air on the craft, in kN·m about its centre of mass, along the craft's axes. */
  torque: AeroVector;
}

/**
 * An aero model set up for one arrangement of the craft's parts. Made by
 * {@link AeroModel.configure}.
 *
 * @category Prediction
 */
export interface AeroConfiguration {
  /**
   * The loads for this flow, or `undefined` where the model has no answer,
   * which ends the run there. The same flow must always give the same loads,
   * because a rewound run restores this object and the simulation asks it
   * about flows the craft never flies.
   */
  loads(flow: AeroFlow): AeroLoads | undefined;
  /** True when a pitch command changes the loads. Absent counts as false. */
  readonly pitchControl?: boolean;
  /** Where the lift acts at this flow, in the craft's frame, or `undefined` when the air gives no lift. */
  centreOfLift?(flow: AeroFlow): AeroVector | undefined;
}

/**
 * One parachute a model opens: the pressure it opens at and the height it
 * opens at. Returned by {@link AeroModel.parachutes}.
 *
 * @category Prediction
 */
export interface AeroParachute {
  /** The id of the part that carries the parachute. */
  partId: string;
  /** The air pressure the parachute opens at, in atmospheres. */
  minPressure: number;
  /** The height above the ground the parachute opens at, in metres. */
  deployAltitude: number;
}

/**
 * How the air acts on a craft the game flies with a mod's aerodynamics.
 * Loaded by the prediction worker. Useful for predicting a flight the way
 * the mod's own model would fly it. Made by an {@link AeroModelDefinition}'s
 * module.
 *
 * @category Prediction
 */
export interface AeroModel<Part extends AeroPart = AeroPart> {
  /** The id the mod's `aerodynamics` capability publishes. */
  id: string;
  /** Called at the start of a run and again whenever a part leaves or a parachute changes state. `data` is what the registration built, and is absent for a model that registers none. */
  configure(
    parts: readonly AeroPartState<Part>[],
    data?: unknown,
  ): AeroConfiguration;
  /** The parachutes this model opens, where the craft's own part data names none. */
  parachutes?(data: unknown): readonly AeroParachute[];
  /** What this model leaves out for this craft. */
  gaps?(parts: readonly Part[], data: unknown): readonly PredictionGap[];
}

/**
 * The input an aero model flies a craft by, with the craft revision it was
 * made for. Returned by an {@link AeroModelDefinition}'s `data`.
 *
 * @category Prediction
 */
export interface AeroModelInput {
  /** The revision of the editor craft the data was made for. Data for another revision is not flown. */
  forRevision?: number;
  /** The plain data the model's `configure` receives. */
  value: unknown;
}

/**
 * An aero model an Uplink adds to the prediction of a flight from the vehicle
 * editor, for the `aerodynamics` id the Uplink's mod publishes. Exactly one
 * model flies a craft. Useful for predicting a craft the game flies with a
 * mod's aerodynamics instead of the stock ones. Registered with
 * {@link registerAeroModel}.
 *
 * @category Prediction
 */
export interface AeroModelDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** The id the mod's `aerodynamics` capability publishes. Unique across every Uplink. */
  id: string;
  /** A Domain id: the model flies only while that Domain is present. */
  requires?: string;
  /** Where the prediction worker finds the model. Built from the `gonogo.pilots` entry of the same id when it gives no url. */
  module: PilotModule;
  /** The Topics `data` reads. */
  deps: Deps;
  /** The model's input for the craft now, or `null` while the Topics give it none. */
  data: (topics: PilotSettingsTopics<Deps>) => AeroModelInput | null;
}

const AERO_MODELS_KEY = "__GONOGO_AERO_MODELS__" as const;

type RegisteredAeroModel = Omit<AeroModelDefinition, "module"> & {
  module: Required<PilotModule>;
};

interface AeroModelRegistry {
  entries: Map<string, { def: object; model: RegisteredAeroModel }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): AeroModelRegistry {
  const slot = globalThis as typeof globalThis & {
    [AERO_MODELS_KEY]?: AeroModelRegistry;
  };
  slot[AERO_MODELS_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[AERO_MODELS_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds an aero model to the prediction of a flight from the vehicle editor,
 * for the `aerodynamics` id the Uplink's mod publishes. Useful for predicting
 * a craft the game flies with a mod's aerodynamics. Used by Uplinks whose mod
 * replaces the game's aerodynamics.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerAeroModel<const Deps extends readonly TopicId[]>(
  def: AeroModelDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had) throw new Error(`Aero model "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    model: {
      ...(def.requires ? { requires: def.requires } : {}),
      id: def.id,
      module: {
        url: def.module.url ?? builtPilotUrl(def.id),
        export: def.module.export,
      },
      deps: def.deps,
      data: (topics) => def.data(topics as PilotSettingsTopics<Deps>),
    },
  });
  changed();
}

/**
 * Removes every registered aero model, so a test starts with none.
 *
 * @category Prediction
 */
export function clearAeroModels(): void {
  state().entries.clear();
  changed();
}

/** Every registered aero model, in the order registered. */
export function getAeroModels(): readonly RegisteredAeroModel[] {
  return [...state().entries.values()].map((e) => e.model);
}

/** Calls `cb` whenever an aero model is registered or they are cleared, and returns the function that stops it. */
export function onAeroModelsChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
