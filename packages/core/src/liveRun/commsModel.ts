import {
  type CommsConfiguration,
  type CommsModel,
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

const importModule: ModuleLoader = (url) =>
  import(/* @vite-ignore */ url) as Promise<Record<string, unknown>>;

/**
 * Follows the comms model an Uplink registered, set up for the craft now: the
 * first registered model whose `data` gives an input from the Topics it reads
 * is loaded and configured with that input. Gives the model's configuration to
 * `linkAt` readers, and calls `onChange` when it changes.
 *
 * The configuration is `undefined` while no model is registered, while none
 * has an input yet, and while its module is loading.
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
): { current: () => CommsConfiguration | undefined; stop: () => void } {
  let configuration: CommsConfiguration | undefined;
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

  const settle = () => {
    for (const model of getCommsModels()) {
      const topics = Object.fromEntries(
        model.deps.map((t) => [
          t,
          payloads.has(t)
            ? wrapTopicPayload(t as never, payloads.get(t) as never)
            : undefined,
        ]),
      );
      const input = model.data(topics as never);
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
        onChange();
      });
      return;
    }
    if (key !== undefined) {
      key = undefined;
      configuration = undefined;
      onChange();
    }
  };

  const follow = () => {
    for (const model of getCommsModels())
      for (const topic of model.deps) {
        if (watching.has(topic)) continue;
        watching.set(
          topic,
          watch(topic, (payload, _at, current) => {
            if (stopped || !current) return;
            payloads.set(topic, payload ?? undefined);
            settle();
          }),
        );
      }
    settle();
  };

  const unlisten = onCommsModelsChange(follow);
  follow();

  return {
    current: () => configuration,
    stop: () => {
      stopped = true;
      unlisten();
      for (const release of watching.values()) release();
    },
  };
}
