import {
  keyframeAck,
  type TelemetryClient,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
  type ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  type CrashReport,
  type EventMsg,
  type Meta,
  magnitudeOf,
  type RecoveryReport,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef, useState } from "react";

/**
 * How a flight ended, as reported. `crash.lastCrash` only ever carries craft
 * worth a report: the mod leaves out debris and flags, so nothing here judges
 * one by its name or type.
 */
export type Outcome = {
  /** The same for every version of one report, and different for two reports. */
  key: string;
  ut: number | null;
} & (
  | { kind: "recovered"; report: RecoveryReport }
  | { kind: "crashed"; report: CrashReport }
);

/**
 * How old a report may be and still count as news where its arrival says
 * nothing, and how long ago one may have arrived to count as just arrived.
 */
const STALE_AFTER_UT = 60;

/** How much real time a frame may take to get here and still have just arrived, which under time warp is many seconds of game time. */
const ARRIVAL_SLACK_SECONDS = 2;

const ANNOUNCED_KEY = "gonogo.announcedOutcomes";

/** More than the reports a reloaded page can be handed over again. */
const ANNOUNCED_KEPT = 20;

/** The reports this tab has announced, which a reload keeps. */
function announcedKeys(): string[] {
  const text = sessionStorage.getItem(ANNOUNCED_KEY);
  return text === null ? [] : JSON.parse(text);
}

function rememberAnnounced(outcomes: readonly Outcome[]): void {
  const keys = [...announcedKeys(), ...outcomes.map((o) => o.key)];
  sessionStorage.setItem(
    ANNOUNCED_KEY,
    JSON.stringify(keys.slice(-ANNOUNCED_KEPT)),
  );
}

interface Waiting {
  outcome: Outcome;
  meta: Meta;
  /** Whether it reached the command centre just now, rather than being handed over again. */
  justArrived: boolean;
}

interface OutcomeNewsHandlers {
  /** A flight has ended and this is the first the screen has heard of it. */
  onNews: (outcome: Outcome) => void;
  /** A report already handed over has gained detail. */
  onUpdate: (outcome: Outcome) => void;
  /** The game has gone back to an earlier moment, so what was last announced has not happened. */
  onUndone: () => void;
}

/**
 * Hands over each crash and recovery report once, as the view reaches it.
 *
 * The reports are taken as they arrive and not read as the Topic's present
 * value. A crash is sent over the lost craft's own link, and what the mod says
 * later can arrive first: the report of a nearer craft lost after it, or the
 * blank a 1.2.1 mod sends when the game moves to another craft. A view at the
 * present then reads the later one and never the report.
 *
 * A report the mod sends while this screen is listening is news however long it
 * took, since the mod sends a command centre each report once. The one it hands
 * over in answer to a subscribe may be from any time in the save, so that one is
 * news only when the view says it has just happened. A report this tab has
 * announced is not news again, after a reload included.
 */
export function useOutcomeNews(handlers: OutcomeNewsHandlers): void {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  const clock = store?.clock;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const waiting = useRef<Waiting[]>([]);
  const [seen] = useState(() => new Set(announcedKeys()));
  const lastEpoch = useRef<number | undefined>(undefined);
  const crashArrival = useJustArrived("crash.lastCrash", client, clock);
  const recoveryArrival = useJustArrived("recovery.lastSummary", client, clock);

  useReportsSent<CrashReport>("crash.lastCrash", client, {
    onHeld: (report, meta) => seen.add(crashed(report, meta).key),
    onSent: (report, meta) =>
      waiting.current.push({
        outcome: crashed(report, meta),
        meta,
        justArrived: crashArrival(meta),
      }),
  });
  useReportsSent<RecoveryReport>("recovery.lastSummary", client, {
    onHeld: (report, meta) => seen.add(recovered(report, meta).key),
    onSent: (report, meta) =>
      waiting.current.push({
        outcome: recovered(report, meta),
        meta,
        justArrived: recoveryArrival(meta),
      }),
  });

  useEffect(() => {
    if (!store) return;
    return store.subscribeFrame(() => {
      const epoch = clock?.getEpoch();
      if (
        epoch !== undefined &&
        lastEpoch.current !== undefined &&
        epoch > lastEpoch.current
      ) {
        handlersRef.current.onUndone();
        /* A report still waiting for the view is from the abandoned timeline, which the new one will reach in time. */
        waiting.current = waiting.current.filter(
          ({ meta }) => (meta.timelineEpoch ?? 0) >= epoch,
        );
      }
      lastEpoch.current = epoch;
      if (waiting.current.length === 0) return;
      const viewUt = clock ? clock.viewUt() : Number.POSITIVE_INFINITY;
      const reached = waiting.current.filter(
        ({ meta }) => meta.validAt <= viewUt,
      );
      if (reached.length === 0) return;
      waiting.current = waiting.current.filter((w) => !reached.includes(w));

      const news: Outcome[] = [];
      for (const { outcome, justArrived } of reached) {
        if (seen.has(outcome.key)) {
          handlersRef.current.onUpdate(outcome);
          continue;
        }
        seen.add(outcome.key);
        const old =
          clock != null &&
          outcome.ut !== null &&
          viewUt - outcome.ut > STALE_AFTER_UT;
        if (justArrived || !old) news.push(outcome);
      }
      if (news.length > 0) rememberAnnounced(news);
      const latest = latestOf(news);
      if (latest) handlersRef.current.onNews(latest);
    });
  }, [store, clock, seen]);
}

function crashed(report: CrashReport, meta: Meta): Outcome {
  const ut = magnitudeOf(report.ut);
  const key = `crashed:${meta.timelineEpoch ?? 0}:${report.vesselId}:${ut}`;
  return { kind: "crashed", key, ut, report };
}

function recovered(report: RecoveryReport, meta: Meta): Outcome {
  const ut = magnitudeOf(report.capturedAtUT);
  const key = `recovered:${meta.timelineEpoch ?? 0}:${report.vesselName}:${ut}`;
  return { kind: "recovered", key, ut, report };
}

/**
 * Hands over every report sent on `topic`, and the one the client already held
 * when this mounted.
 *
 * The frames are read as the transport delivers them. A subscriber is handed
 * only what is newer than the last value, and a report stamped before the blank
 * that overtook it is not.
 */
function useReportsSent<Report>(
  topic: string,
  client: TelemetryClient | undefined,
  handlers: {
    onHeld: (report: Report, meta: Meta) => void;
    onSent: (report: Report, meta: Meta) => void;
  },
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  useEffect(() => {
    if (!client) return;
    let mounting = true;
    const release = client.subscribeFrames(topic, (report, meta) => {
      if (!mounting || report == null || meta === undefined) return;
      handlersRef.current.onHeld(report as Report, meta);
    });
    mounting = false;
    const stop = client.onRawMessage((message) => {
      if (message.type !== "stream-data" || message.topic !== topic) return;
      if (message.payload == null) return;
      handlersRef.current.onSent(message.payload as Report, message.meta);
    });
    return () => {
      stop();
      release();
    };
  }, [client, topic]);
}

/**
 * The one to announce of several that the view reached together: the later
 * flight ended last, and a crash wins a tie or a missing time, since announcing
 * a recovery for a craft that was destroyed is the worse of the two ways to be
 * wrong.
 */
function latestOf(outcomes: readonly Outcome[]): Outcome | undefined {
  const crashesLast = [
    ...outcomes.filter((o) => o.kind === "recovered"),
    ...outcomes.filter((o) => o.kind === "crashed"),
  ];
  return crashesLast.reduce<Outcome | undefined>(
    (latest, o) =>
      latest === undefined ||
      o.ut === null ||
      latest.ut === null ||
      o.ut >= latest.ut
        ? o
        : latest,
    undefined,
  );
}

/**
 * Whether a frame of `topic` reached the command centre just now.
 *
 * The mod answers a subscribe with the Topic's last value and then a
 * `subscribed` event of the same moment, so a frame delivered after that moment
 * was sent because something happened. A connection that has dropped is
 * subscribed again, and so is a screen that changes command centre, and each
 * has a moment of its own. A station is also handed what the main screen has
 * kept, which bears the moment it reached the main screen.
 */
function useJustArrived(
  topic: string,
  client: TelemetryClient | undefined,
  clock: ViewClock | undefined,
): (meta: Meta) => boolean {
  const before = useRef<EventMsg | undefined>(undefined);
  useEffect(() => {
    if (!client) return;
    return client.onConnectionChange((connected) => {
      if (!connected) before.current = keyframeAck(client, topic);
    });
  }, [client, topic]);

  return (meta) => {
    if (!client || !clock) return false;
    const subscribed = keyframeAck(client, topic);
    if (subscribed === undefined || subscribed === before.current) return false;
    const since = subscribed.meta;
    if (meta.vantage !== since.vantage) return false;
    const sameTimeline =
      (meta.timelineEpoch ?? 0) === (since.timelineEpoch ?? 0);
    if (sameTimeline && meta.deliveredAt <= since.deliveredAt) return false;
    const { anchorUt, warpRate } = clock.snapshot();
    if (anchorUt === undefined) return false;
    const slack = Math.max(STALE_AFTER_UT, ARRIVAL_SLACK_SECONDS * warpRate);
    return clock.utNowEstimate() - meta.deliveredAt <= slack;
  };
}
