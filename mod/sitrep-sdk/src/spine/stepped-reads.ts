import { useCallback, useRef, useSyncExternalStore } from "react";
import type { TopicReading } from "../reading";
import { ROUTE_TOPIC, readRouteRows } from "./comms-route";
import {
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "./context";
import { useClaimCapability } from "./lock-scope";
import {
  readNextLossUt,
  type SendStatus,
  sendStatusFromRoutes,
} from "./send-status";
import { subscribeTopicRead } from "./subscribe-read";
import { useTelemetrySourceFor } from "./telemetry-overlay";

/** The step a delay figure is held to between draws, in seconds. */
export const DELAY_STEP_SECONDS = 0.001;

const NEXT_LOSS_TOPIC = "comms.nextLoss";

const steppedTextOf = new WeakMap<object, string>();

/**
 * `payload` as text with every number rounded to {@link DELAY_STEP_SECONDS},
 * so two payloads that differ by less than a step give the same text.
 */
export function steppedText(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) return String(payload);
  const known = steppedTextOf.get(payload);
  if (known !== undefined) return known;
  const text = JSON.stringify(payload, (_key, held: unknown) =>
    typeof held === "number" && Number.isFinite(held)
      ? Math.round(held / DELAY_STEP_SECONDS)
      : held,
  );
  steppedTextOf.set(payload, text);
  return text;
}

/**
 * The latest raw value of `topic`, as `useLatestValue` reads it, with the
 * caller rendered again only when a number in it has moved by a step or
 * anything else in it has changed. The value returned is the exact one at the
 * render that reads it.
 */
export function useSteppedLatestValue<Payload>(
  topic: string,
): Payload | undefined {
  /*
   * A delay that moves in its sixth decimal place every second would
   * otherwise draw every control that sends a command again on every sample,
   * for a figure no control shows to more than a millisecond.
   */
  const client = useTelemetryClientOptional();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      client ? client.subscribe(topic, onStoreChange) : () => {},
    [client, topic],
  );
  useSyncExternalStore(subscribe, () => steppedText(client?.getValue(topic)));
  return client?.getValue(topic) as Payload | undefined;
}

/** Renders the caller again on every sample of `topic` while `on`, and never while it is off. */
export function useSampleTick(topic: string, on: boolean): void {
  const client = useTelemetryClientOptional();
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      client && on ? client.subscribe(topic, onStoreChange) : () => {},
    [client, topic, on],
  );
  useSyncExternalStore(subscribe, () =>
    on ? client?.getValue(topic) : undefined,
  );
}

/**
 * `topic` as `useStream` reads it, with an observed reading kept as it is
 * until the Topic stops being observed. For a caller that draws the reading's
 * state and takes the figure from elsewhere.
 */
export function useStreamState<Payload>(
  topic: string,
): TopicReading<Payload> | undefined {
  const { client, store } = useTelemetrySourceFor(topic);
  useClaimCapability("topic", topic);
  const kept = useRef<TopicReading<Payload>>();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!client || !store) return () => {};
      const releaseInputs = subscribeTopicRead(client, store, topic);
      const unsubscribeFrame = store.subscribeFrame(onStoreChange);
      return () => {
        unsubscribeFrame();
        releaseInputs();
      };
    },
    [client, store, topic],
  );

  const getSnapshot = useCallback(() => {
    if (!store) return undefined;
    const reading = store.sampleReading<Payload>(topic, store.currentFrame());
    const bothObserved =
      reading.state === "observed" && kept.current?.state === "observed";
    if (!bothObserved) kept.current = reading;
    return kept.current;
  }, [store, topic]);

  return useSyncExternalStore(subscribe, getSnapshot);
}

/** What `status` says, with its countdown to the whole second and its delay to the step. */
export function sendStatusStep(status: SendStatus | undefined): string {
  if (status === undefined) return "";
  const contact = status.contact;
  const countdown =
    "seconds" in contact ? Math.round(contact.seconds.magnitude) : "";
  const stepped = (at: { magnitude: number } | undefined) =>
    at === undefined ? "" : Math.round(at.magnitude / DELAY_STEP_SECONDS);
  const held = status.sends === "held";
  return [
    contact.kind,
    countdown,
    status.arrival,
    status.sends ?? "",
    stepped(status.signalDelay),
    held ? stepped(status.heldUntilUt) : "",
    held ? stepped(status.arrivesUt) : "",
  ].join("|");
}

/**
 * The status of an order sent now from `vantage`, from `comms.route` and
 * `comms.nextLoss`, with the caller rendered again only when what it says
 * changes: the contact state, a countdown by a whole second, the signal delay
 * by a step, or the times of a held order. `undefined` for an instant command.
 */
export function useSendStatus(
  isInstant: boolean,
  vantage: string | undefined,
): SendStatus | undefined {
  /*
   * The route's times move with the clock on every sample, so the arrival
   * time of an order that goes at once is not part of the step: it is the
   * arrival of an order sent when the status was last worked out.
   */
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  const kept = useRef<{ step: string; status: SendStatus | undefined }>();

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!client || isInstant) return () => {};
      const releaseRoute = client.subscribe(ROUTE_TOPIC, onStoreChange);
      const releaseLoss = client.subscribe(NEXT_LOSS_TOPIC, onStoreChange);
      return () => {
        releaseRoute();
        releaseLoss();
      };
    },
    [client, isInstant],
  );

  const getSnapshot = useCallback(() => {
    if (!client || isInstant) return undefined;
    const status = sendStatusFromRoutes(
      readRouteRows(client.getValue(ROUTE_TOPIC)),
      store?.clock.utNowEstimate() ?? 0,
      vantage,
      readNextLossUt(client.getValue(NEXT_LOSS_TOPIC)),
    );
    const step = sendStatusStep(status);
    if (kept.current?.step !== step) kept.current = { step, status };
    return kept.current.status;
  }, [client, store, isInstant, vantage]);

  return useSyncExternalStore(subscribe, getSnapshot);
}
