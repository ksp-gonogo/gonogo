import type { AnyBoundCommand } from "@ksp-gonogo/sitrep-sdk";
import { Cluster, StatusIndicator, Text } from "@ksp-gonogo/ui-kit";
import { FBW_VIEW, FbwSwitch } from "./FbwSwitch";
import type { FbwState } from "./useFlyByWire";

/**
 * Fly-by-wire's switch, drawn wherever the control surface is not, so an armed override is never live with nothing on screen to say so.
 */
export function FbwBanner({
  fbwState,
  arm,
  disarm,
  compact = false,
}: Readonly<{
  fbwState: FbwState;
  /** The command that arms the override. */
  arm: AnyBoundCommand;
  /** The command that disarms the override. */
  disarm: AnyBoundCommand;
  /** The short name and the switch, with the hint in its tooltip, for a tile too small for the sentence. */
  compact?: boolean;
}>) {
  const control = <FbwSwitch fbwState={fbwState} arm={arm} disarm={disarm} />;
  if (compact) {
    return (
      <Cluster justify="start" wrap={false}>
        <Text level="muted" size="xs">
          FBW
        </Text>
        {control}
      </Cluster>
    );
  }
  return (
    <Cluster justify="start" wrap>
      <StatusIndicator tone="warn">
        Fly-by-wire{" "}
        <span role="status" aria-live="polite">
          ({FBW_VIEW[fbwState].hint.toLowerCase()})
        </span>
      </StatusIndicator>
      {control}
    </Cluster>
  );
}
