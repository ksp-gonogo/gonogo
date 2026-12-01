import {
  type CommsConfiguration,
  type CommsModel,
  type CommsModelInput,
  isTopicId,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  getCommsModels,
  onCommsModelsChange,
} from "@ksp-gonogo/sitrep-sdk/registry";

/** Loads the module a comms model is registered with, so a test can give one without a URL. */
export type ModuleLoader = (url: string) => Promise<Record<string, unknown>>;

/** Whether an export of a comms model's module is the model: it has a `configure`. */
function isCommsModel(value: unknown): value is CommsModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "configure" in value &&
    typeof value.configure === "function"
  );
}

/**
 * A comms model the app carries itself, used when no registered model applies:
 * the model object, the Topics its `data` reads, and `data` itself, as a
 * registered model's definition gives them.
 */
export interface BuiltinCommsModel {
  id: string;
  model: CommsModel;
  deps: readonly string[];
  data: (topics: {
    readonly [topic: string]: unknown;
  }) => CommsModelInput | null;
}

/** A comms model by where it is found, a registered model's module or the id of one the app carries, with what it is set up with. */
export type CommsModelSource =
  | { module: { url: string; export: string }; value: unknown }
  | { builtin: string; value: unknown };

/** A Topic's payload as a widget reads it, with its quantities in their units; a flag or anything else that is not an object stays as sent. */
function heard(topic: string, payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || !isTopicId(topic))
    return payload ?? undefined;
  return wrapTopicPayload<unknown>(topic, payload);
}

const importModule: ModuleLoader = (url) =>
  import(/* @vite-ignore */ url) as Promise<Record<string, unknown>>;

/**
 * Follows the comms model in force, set up for the craft now: the first
 * registered model whose Domain is present and whose `data` gives an input from
 * the Topics it reads is loaded and configured with that input, and where none
 * is, the first of `builtins` that has an input is configured with it. Gives
 * the model's configuration to `linkAt` readers, and calls `onChange` when it
 * changes.
 *
 * A registered model that names a Domain it requires is considered only while
 * that Domain's `available` Topic says it is present.
 *
 * The configuration is `undefined` while no model has an input yet and while a
 * registered model's module is loading.
 */
export function followCommsModel(
  watch: (
    topic: string,
    onValue: (
      payload: unknown,
      validAt: number | undefined,
      current: boolean,
    ) => void,
  ) => () => void,
  onChange: () => void,
  load: ModuleLoader = importModule,
  builtins: readonly BuiltinCommsModel[] = [],
): {
  current: () => CommsConfiguration | undefined;
  /** Where the model `current` was set up from is found and what it was set up with, for setting the same one up on another thread. */
  source: () => CommsModelSource | undefined;
  stop: () => void;
} {
  let configuration: CommsConfiguration | undefined;
  let source: CommsModelSource | undefined;
  let stopped = false;
  let key: string | undefined;
  const payloads = new Map<string, unknown>();
  const watching = new Map<string, () => void>();
  const modules = new Map<string, Promise<CommsModel | undefined>>();

  const modelOf = (url: string, name: string) => {
    const id = `${url}#${name}`;
    let loaded = modules.get(id);
    if (!loaded) {
      loaded = load(url)
        .then((m) => (isCommsModel(m[name]) ? m[name] : undefined))
        .catch(() => undefined);
      modules.set(id, loaded);
    }
    return loaded;
  };

  const topicsOf = (deps: readonly string[]) =>
    Object.fromEntries(deps.map((t) => [t, payloads.get(t)]));

  const present = (requires: string | undefined) =>
    requires === undefined || payloads.get(`${requires}.available`) === true;

  const settle = () => {
    for (const model of getCommsModels()) {
      if (!present(model.requires)) continue;
      const input = model.data(topicsOf(model.deps) as never);
      if (input === null) continue;
      const next = JSON.stringify([
        model.id,
        model.module.url,
        model.module.export,
        input.value,
      ]);
      if (next === key) return;
      key = next;
      void modelOf(model.module.url, model.module.export).then((loaded) => {
        if (stopped || key !== next) return;
        configuration = loaded?.configure(input.value);
        source = configuration && {
          module: { url: model.module.url, export: model.module.export },
          value: input.value,
        };
        onChange();
      });
      return;
    }
    for (const builtin of builtins) {
      const input = builtin.data(topicsOf(builtin.deps));
      if (input === null) continue;
      const next = JSON.stringify([builtin.id, input.value]);
      if (next === key) return;
      key = next;
      configuration = builtin.model.configure(input.value);
      source = { builtin: builtin.id, value: input.value };
      onChange();
      return;
    }
    if (key !== undefined) {
      key = undefined;
      configuration = undefined;
      source = undefined;
      onChange();
    }
  };

  const watchTopic = (topic: string) => {
    if (watching.has(topic)) return;
    watching.set(
      topic,
      watch(topic, (payload, _at, current) => {
        if (stopped || !current) return;
        payloads.set(topic, heard(topic, payload));
        settle();
      }),
    );
  };

  const follow = () => {
    for (const model of getCommsModels()) {
      if (model.requires) watchTopic(`${model.requires}.available`);
      for (const topic of model.deps) watchTopic(topic);
    }
    for (const builtin of builtins)
      for (const topic of builtin.deps) watchTopic(topic);
    settle();
  };

  const unlisten = onCommsModelsChange(follow);
  follow();

  return {
    current: () => configuration,
    source: () => source,
    stop: () => {
      stopped = true;
      unlisten();
      for (const release of watching.values()) release();
    },
  };
}
