import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  type AnyBoundCommand,
  classifyCommandRejection,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef, useState } from "react";

/**
 * Fly-by-wire as the craft last answered it, or the command still travelling.
 * `unconfirmed` is an arm or disarm that got no answer: the craft may be
 * holding the stick or may not. `unread` is before the mod has said anything.
 */
export type FbwState =
  | "unread"
  | "off"
  | "arming"
  | "armed"
  | "disarming"
  | "unconfirmed";

/** The mod drops an override it has not heard of for 5 s, so this is well inside it. */
const FBW_LEASE_RENEWAL_MS = 1500;

type Settled = "unread" | "off" | "armed" | "unconfirmed";

/**
 * FBW's state is the outcome of the latest arm or disarm command until the mod
 * reports otherwise: `readback` is `vessel.control.flyByWire`, the truth about
 * whether the override is armed on this craft, and every change in it settles
 * the state once no command is travelling. That is what a page reload relies
 * on, since the reload loses the command outcomes and the unmount disarm never
 * ran. The mod drops the override when the reported craft changes, so a new
 * `vesselId` reads as off. It disarms on unmount, and from the arm press on it
 * renews the mod's lease on the override, so a page that dies does not leave it
 * armed. A renewal takes as long as the arm to reach the craft, so one sent
 * only after the arm is answered would arrive a round trip too late; the mod
 * ignores one that finds nothing armed.
 */
export function useFlyByWire(
  vesselId: string | undefined,
  readback: boolean | undefined,
): {
  fbwState: FbwState;
  armFbw: () => void;
  disarmFbw: () => void;
  /** Arms the override, for the control that shows what became of the press. */
  armFbwCommand: AnyBoundCommand;
  /** Disarms the override, for the control that shows what became of the press. */
  disarmFbwCommand: AnyBoundCommand;
} {
  const fbwCmd = useCommand("vessel.control.setFlyByWire");
  const holdCmd = useCommand("vessel.control.holdFlyByWire");
  const [fbwState, setFbwState] = useState<FbwState>("unread");
  /** Only the page that armed the override renews it, never one that merely reads it back. */
  const [armedHere, setArmedHere] = useState(false);
  const settled = useRef<Settled>("unread");
  const latest = useRef(0);
  const stateRef = useRef<FbwState>("unread");
  const travelling = useRef(false);
  useEffect(() => {
    stateRef.current = fbwState;
  }, [fbwState]);

  const vesselRef = useRef(vesselId);
  useEffect(() => {
    const previous = vesselRef.current;
    vesselRef.current = vesselId;
    if (previous === undefined || previous === vesselId) return;
    settled.current = "off";
    setArmedHere(false);
    setFbwState("off");
  }, [vesselId]);

  useEffect(() => {
    if (readback === undefined || travelling.current) return;
    settled.current = readback ? "armed" : "off";
    if (!readback) setArmedHere(false);
    setFbwState(settled.current);
  }, [readback]);

  const holdSend = holdCmd.dangerouslySendWithoutInput;
  const holding =
    armedHere &&
    (fbwState === "arming" ||
      fbwState === "armed" ||
      fbwState === "unconfirmed");
  useEffect(() => {
    if (!holding) return;
    const timer = setInterval(() => {
      holdSend().catch(() => {});
    }, FBW_LEASE_RENEWAL_MS);
    return () => clearInterval(timer);
  }, [holding, holdSend]);

  useEffect(() => {
    return () => {
      if (stateRef.current === "off" || stateRef.current === "unread") return;
      void fbwCmd.dangerouslySendWithoutInput(
        { enabled: false },
        { label: "Disarm FBW" },
      );
    };
  }, [fbwCmd.dangerouslySendWithoutInput]);

  const begin = (enabled: boolean) => {
    const seq = ++latest.current;
    travelling.current = true;
    setArmedHere(enabled);
    setFbwState(enabled ? "arming" : "disarming");
    return seq;
  };
  const confirm = (seq: number, enabled: boolean) => {
    if (seq !== latest.current) return;
    travelling.current = false;
    settled.current = enabled ? "armed" : "off";
    setFbwState(settled.current);
  };
  const reject = (seq: number, err: unknown) => {
    if (seq !== latest.current) return;
    travelling.current = false;
    // A refusal or a failed send left the craft as it was; only a loss leaves it unknown.
    if (classifyCommandRejection(err).kind === "lost") {
      settled.current = "unconfirmed";
    }
    // Nothing is armed, so a later armed readback is another console's and is not renewed here.
    if (settled.current === "off" || settled.current === "unread") {
      setArmedHere(false);
    }
    setFbwState(settled.current);
  };
  const labelOf = (enabled: boolean) => (enabled ? "Arm FBW" : "Disarm FBW");
  const dispatch = (enabled: boolean) => {
    const seq = begin(enabled);
    fbwCmd
      .dangerouslySendWithoutInput({ enabled }, { label: labelOf(enabled) })
      .then(
        () => confirm(seq, enabled),
        (err: unknown) => reject(seq, err),
      );
  };

  /* The press that starts a command sets the sequence its answer is matched to. */
  const pressSeq = useRef(0);
  const options = (enabled: boolean) => ({
    label: labelOf(enabled),
    before: () => {
      pressSeq.current = begin(enabled);
    },
    onConfirmed: () => confirm(pressSeq.current, enabled),
    onRejected: (err: unknown) => reject(pressSeq.current, err),
  });
  const armFbwCommand = fbwCmd.with({ enabled: true }, options(true));
  const disarmFbwCommand = fbwCmd.with({ enabled: false }, options(false));

  return {
    fbwState,
    armFbw: () => dispatch(true),
    disarmFbw: () => dispatch(false),
    armFbwCommand,
    disarmFbwCommand,
  };
}
