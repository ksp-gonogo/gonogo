import type { ReactNode } from "react";
import { NULL_DISPLAY } from "./nullDisplay";
import { Text } from "./Text";

export { NULL_DISPLAY };

/**
 * The null token {@link NULL_DISPLAY} as muted text, so an empty figure reads
 * as having no value rather than as ordinary body text. Useful for showing the
 * operator that a field has nothing to show. Used by the control frame
 * settings. Where a wrapper already carries a placeholder look, interpolate
 * {@link NULL_DISPLAY} into it instead.
 *
 * @category Unit
 */
export function NullValue(): ReactNode {
  return <Text level="muted">{NULL_DISPLAY}</Text>;
}
