import {
  registerActionHandler,
  unregisterActionHandler,
  useGameContext,
  useTelemetry,
} from "@ksp-gonogo/core";
import { getActiveTimelineEpoch, useViewUt } from "@ksp-gonogo/sitrep-client";
import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PeerClient } from "../peer/PeerClientContext";
import type { GoNoGoNotice } from "./notice";
import { DEFAULT_ON_GO, useOnGoOptions } from "./onGo";
import { useStageCountdownFeed } from "./stageCountdownFeed";
import { stationCountdownEvents } from "./stationCountdownEvents";
import { VOTE_INSTANCE_ID } from "./voteInput";

/** One station's part in the poll, as its header draws it. */
export interface StationPoll {
  /** The vote this station holds while it is in the poll. */
  vote: "go" | "no-go";
  /** False while the main screen has not approved this station: its vote goes nowhere. */
  inPoll: boolean;
  /** True while the flight scene is loaded and the poll is open: the vote button is drawn. */
  voting: boolean;
  /** True after liftoff, until the craft is back on the pad: the abort is offered. */
  launched: boolean;
  /** The station that aborted this flight, once the craft has taken the abort. */
  abortedBy: string | null;
  /** The T-0 instant on this screen's clock while a countdown runs. */
  countdownT0: number | null;
  notice: GoNoGoNotice | null;
  /** The action fired at T-0, `null` for none, `undefined` until the main screen has said. */
  onGoLabel: string | null | undefined;
  toggleVote: () => void;
  abort: () => void;
}

/**
 * The liftoff time of the craft now flying, or undefined or null when it has
 * not lifted off or nothing has been read of it.
 *
 * A vessel reading can outlive its flight and still be on hand when the next
 * flight scene loads, naming a craft that launched long ago. One observed no
 * later than the game was last seen outside flight is that leftover, so it
 * says nothing about the craft now flying.
 */
function useLaunchUtOfThisFlight() {
  const identity = useTelemetry("vessel.identity");
  const scene = useTelemetry("spaceCenter.scene");
  const epoch = getActiveTimelineEpoch()?.epoch;
  const outsideFlight = useRef<{ atUt: Value<"ut">; epoch?: number }>(
    undefined,
  );
  if (
    (scene.state === "observed" || scene.state === "held") &&
    scene.value.scene !== "Flight"
  ) {
    const atUt = scene.state === "observed" ? scene.atUt : scene.asOfUt;
    outsideFlight.current = { atUt, epoch };
  }
  if (identity.state !== "observed" && identity.state !== "held") {
    return undefined;
  }
  const readAt =
    identity.state === "observed" ? identity.atUt : identity.asOfUt;
  const left = outsideFlight.current;
  // A quickload can go back past the time recorded, so it counts only on the timeline it was read on.
  if (left && left.epoch === epoch && !readAt.greaterThan(left.atUt)) {
    return undefined;
  }
  return identity.value.launchUt;
}

/**
 * This screen's vote in the main screen's GO/NO-GO poll, kept for as long as
 * the screen is open. Mount it once per screen: it sends the vote, answers the
 * main screen's resets and countdowns, and takes the bound key or controller
 * button for the vote and the abort.
 *
 * Outside the flight scene the screen is not in the poll, so a station
 * sitting in the editor neither holds a countdown up nor counts towards one,
 * and there is nothing to abort. The vessel's identity outlives a recovery,
 * so the scene is also what ends the abort.
 */
export function useStationPoll(client: PeerClient | null): StationPoll {
  const [onGoLabel, setOnGoLabel] = useState<string | null | undefined>(
    undefined,
  );
  useEffect(() => {
    if (!client) return;
    return client.onGonogoOnGo(setOnGoLabel);
  }, [client]);
  const { inFlight } = useGameContext();
  // Launched once the view clock is past liftoff, so it runs against the same clock this screen reads everything else against. Never before the clamps release, `launchUt` being null until then.
  const launchUt = useLaunchUtOfThisFlight();
  const viewUt = useViewUt();
  const launched =
    launchUt != null && viewUt?.minus(launchUt).greaterThan(0) === true;
  const stageLabel = useOnGoOptions().find(
    (o) => o.id === DEFAULT_ON_GO,
  )?.label;
  const subscribeCountdown = useCallback(
    (listener: Parameters<typeof stationCountdownEvents>[1]) =>
      client ? stationCountdownEvents(client, listener) : () => {},
    [client],
  );
  useStageCountdownFeed({
    subscribe: client ? subscribeCountdown : null,
    stagesAtGo: onGoLabel != null && onGoLabel === stageLabel,
    launched,
  });
  const [vote, setVote] = useState<"go" | "no-go">("no-go");
  const [approval, setApproval] = useState(() => client?.getApproval());
  // The host refuses a vote or an abort from a station it has not approved, so nothing is sent until this link's host has said so.
  const approvedRef = useRef(client?.getApproval() === "approved");
  const inPoll = approval !== "pending" && approval !== "refused";
  const [notice, setNotice] = useState<GoNoGoNotice | null>(null);
  // Set when the host resets the poll after launch, so the vote is offered again beside ABORT until the craft is back on the pad.
  const [pollOpen, setPollOpen] = useState(false);
  const [countdownT0, setCountdownT0] = useState<number | null>(null);
  const [abortedBy, setAbortedBy] = useState<string | null>(null);
  // Whether this station pressed abort, so it can tell a main screen that restarted mid-flight.
  const iAbortedRef = useRef(false);
  /* The timeline each was cast on travels with every resend, so a main screen that started a new timeline while this station was away refuses them. */
  const voteEpochRef = useRef<number | undefined>(undefined);
  const abortEpochRef = useRef<number | undefined>(undefined);

  const polling = inFlight && (!launched || pollOpen);
  // A launched station has left the poll: null is "not voting", where a stale NO-GO would draw a red box on the main screen.
  const effectiveVote = polling && inPoll ? vote : null;

  // Split from the lifecycle effect below so a vote flip never transiently sends null, which would cancel a countdown in flight.
  useEffect(() => {
    if (!client || !approvedRef.current) return;
    client.sendGonogoVote(effectiveVote, voteEpochRef.current);
  }, [client, effectiveVote]);

  const effectiveVoteRef = useRef(effectiveVote);
  useEffect(() => {
    effectiveVoteRef.current = effectiveVote;
  }, [effectiveVote]);
  // Each approval is a new link, so the vote and any abort pressed before it are sent again here, after the restart reset on hello has cleared a stale GO.
  useEffect(() => {
    if (!client) return;
    approvedRef.current = client.getApproval() === "approved";
    setApproval(client.getApproval());
    return client.onApprovalChange((next) => {
      approvedRef.current = next === "approved";
      setApproval(next);
      if (next !== "approved") return;
      if (effectiveVoteRef.current !== null) {
        client.sendGonogoVote(effectiveVoteRef.current, voteEpochRef.current);
      }
      if (iAbortedRef.current) {
        client.sendGonogoAbort(abortEpochRef.current);
        setNotice({ kind: "outcome", action: "Abort", sent: true });
      }
    });
  }, [client]);
  const launchedRef = useRef(launched);
  useEffect(() => {
    launchedRef.current = launched;
  }, [launched]);
  // Whether a vote from this screen would count at all, read by the resends below.
  const eligibleRef = useRef(inFlight && inPoll);
  useEffect(() => {
    eligibleRef.current = inFlight && inPoll;
  }, [inFlight, inPoll]);

  // Back on the pad, the abort is a fresh slate.
  useEffect(() => {
    if (!launched) {
      iAbortedRef.current = false;
      setPollOpen(false);
      setAbortedBy(null);
      // The vote and banner of the flight that ended must not carry into the next poll.
      setVote("no-go");
      setNotice(null);
    }
  }, [launched]);

  useEffect(() => {
    if (!client) return;
    // A main screen that restarted has forgotten every vote, so a GO held here from before would otherwise come back as if it still stood.
    const unsubRestart = client.onHostRestart(() => {
      iAbortedRef.current = false;
      // The new main screen holds no countdown, so one still ticking here would run out and sit at T-0 with nothing to end it.
      setCountdownT0(null);
      setNotice(null);
      effectiveVoteRef.current = eligibleRef.current ? "no-go" : null;
      setVote("no-go");
    });
    return () => {
      unsubRestart();
      if (approvedRef.current) client.sendGonogoVote(null);
    };
  }, [client]);

  useEffect(() => {
    if (!client) return;
    const unsubs = [
      client.onGonogoCountdownStart((t0Ms) => {
        setNotice(null);
        setCountdownT0(t0Ms);
      }),
      client.onGonogoCountdownCancel((_reason, hold) => {
        setCountdownT0(null);
        setNotice(hold ? { kind: "held", ...hold } : null);
      }),
      client.onGonogoOutcome((action, sent, why) => {
        // A refused abort is not one to send again to a new main screen.
        if (action === "Abort" && !sent) iAbortedRef.current = false;
        setNotice({ kind: "outcome", action, sent, ...(why ? { why } : {}) });
      }),
      client.onGonogoReset((reopened) => {
        // The host has forgotten every vote, and a vote already at NO-GO would not change and so would not be sent again: resend it, or this screen drops out of the poll.
        const next =
          eligibleRef.current && (reopened || !launchedRef.current)
            ? "no-go"
            : null;
        effectiveVoteRef.current = next;
        setVote("no-go");
        setCountdownT0(null);
        setNotice(null);
        setPollOpen(reopened);
        // A poll closed again has no abort on record: the host drops it with the poll.
        if (!reopened) {
          iAbortedRef.current = false;
          setAbortedBy(null);
        }
        if (approvedRef.current) client.sendGonogoVote(next);
      }),
      client.onGonogoAbortNotify((stationName) => setAbortedBy(stationName)),
    ];
    return () => {
      for (const u of unsubs) u();
    };
  }, [client]);

  const toggleVote = () => {
    if (!polling || !inPoll) return;
    voteEpochRef.current = getActiveTimelineEpoch()?.epoch;
    setVote((prev) => (prev === "go" ? "no-go" : "go"));
  };

  const abort = () => {
    if (!inFlight || !launched || !inPoll || !client) return;
    iAbortedRef.current = true;
    abortEpochRef.current = getActiveTimelineEpoch()?.epoch;
    if (!approvedRef.current) return;
    client.sendGonogoAbort(abortEpochRef.current);
    // Said at the press: the main screen's answer is two signal delays away.
    setNotice({ kind: "outcome", action: "Abort", sent: true });
  };

  const voteRef = useRef(vote);
  voteRef.current = vote;
  const handlersRef = useRef({ toggleVote, abort });
  handlersRef.current = { toggleVote, abort };
  useEffect(() => {
    registerActionHandler(VOTE_INSTANCE_ID, "toggle-vote", (payload) => {
      if (payload.kind === "button" && payload.value !== true) return;
      handlersRef.current.toggleVote();
      return { Status: voteRef.current === "go" ? "NO-GO" : "GO" };
    });
    registerActionHandler(VOTE_INSTANCE_ID, "abort", (payload) => {
      if (payload.kind === "button" && payload.value !== true) return;
      handlersRef.current.abort();
      return { Status: "ABORTING" };
    });
    return () => {
      unregisterActionHandler(VOTE_INSTANCE_ID, "toggle-vote");
      unregisterActionHandler(VOTE_INSTANCE_ID, "abort");
    };
  }, []);

  return {
    vote,
    inPoll,
    voting: polling,
    launched: inFlight && launched,
    abortedBy,
    countdownT0,
    notice,
    onGoLabel,
    toggleVote,
    abort,
  };
}
