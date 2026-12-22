import type { AnyBoundCommand } from "@ksp-gonogo/sitrep-sdk";
import { CommandedPaddle } from "@ksp-gonogo/ui-kit";
import type { FbwState } from "./useFlyByWire";

/**
 * What each state of fly-by-wire lights and what it means for the stick. The
 * craft is still in the state it was while a command travels, and nobody knows
 * which side it is on while the last one is unanswered or nothing has been read.
 */
export const FBW_VIEW: Record<
  FbwState,
  { armed: boolean | null; hint: string }
> = {
  unread: { armed: null, hint: "Not read yet" },
  off: { armed: false, hint: "Stick inputs off" },
  arming: { armed: false, hint: "Stick inputs off" },
  armed: { armed: true, hint: "Stick inputs live" },
  disarming: { armed: true, hint: "Stick inputs live" },
  unconfirmed: { armed: null, hint: "Stick inputs may be live" },
};

/** Whether the craft has, or may have, the override armed or on its way. */
export function fbwMayBeLive(state: FbwState): boolean {
  return state !== "off" && state !== "unread";
}

/** Fly-by-wire's switch. "OFF" can be pressed in every state, since disarming is the one action that is always safe. */
export function FbwSwitch({
  fbwState,
  arm,
  disarm,
  advise,
}: Readonly<{
  fbwState: FbwState;
  /** The command that arms the override. */
  arm: AnyBoundCommand;
  /** The command that disarms the override. */
  disarm: AnyBoundCommand;
  advise?: string | null;
}>) {
  const view = FBW_VIEW[fbwState];
  return (
    <CommandedPaddle
      on={arm}
      off={disarm}
      state={view.armed}
      name="Fly-by-wire"
      onWord="ARMED"
      offWord="OFF"
      tone="warn"
      pressableUnlit
      advise={advise}
      tip={view.hint}
      aria-label="Fly-by-wire"
    />
  );
}
