import type { AnyAugment } from "@ksp-gonogo/core";
import { useAugmentAvailable } from "@ksp-gonogo/core";
import { useStream } from "@ksp-gonogo/sitrep-client";
import { useEffect } from "react";

/**
 * Reports one `ground-track.base` augment's live Domain availability, through the
 * same `useAugmentAvailable` gate `<AugmentSlot>` applies. One component per
 * augment so the hook underneath keeps a stable position. Renders nothing.
 */
export function VanillaSuppressionProbe({
  augment,
  onAvailableChange,
}: Readonly<{
  augment: AnyAugment;
  onAvailableChange: (id: string, available: boolean) => void;
}>) {
  const available = useAugmentAvailable(augment);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports on every value change; onAvailableChange is a stable host callback (useCallback with an empty dep list)
  useEffect(() => {
    onAvailableChange(augment.id, available);
    return () => onAvailableChange(augment.id, false);
  }, [augment.id, available]);
  return null;
}

/**
 * Reports whether a suppressing augment's Domain has yet to answer. Until it
 * does the stock texture is held back, since a picture drawn and then replaced
 * has already shown the operator the unscanned ground.
 */
export function VanillaHoldProbe({
  id,
  domain,
  onPendingChange,
}: Readonly<{
  id: string;
  domain: string;
  onPendingChange: (id: string, pending: boolean) => void;
}>) {
  const pending = useStream(`${domain}.available`).state === "pending";
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports on every value change; onPendingChange is a stable host callback
  useEffect(() => {
    onPendingChange(id, pending);
    return () => onPendingChange(id, false);
  }, [id, pending]);
  return null;
}
