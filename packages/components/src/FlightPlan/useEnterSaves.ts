import { type KeyboardEvent, useEffect, useState } from "react";

/**
 * Makes Enter in a step dialog's field do what its Save button does. Returns
 * the key handler for the element round the fields. An Enter a field used for
 * itself, such as picking a suggestion, saves nothing.
 */
export function useEnterSaves(
  save: () => void,
  blocked: boolean,
): (event: KeyboardEvent) => void {
  const [pressed, setPressed] = useState(false);
  /* A field may commit its draft on this same Enter, so the save waits for the render that holds it. */
  useEffect(() => {
    if (!pressed) return;
    setPressed(false);
    if (!blocked) save();
  }, [pressed, blocked, save]);
  return (event) => {
    if (
      event.key === "Enter" &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      event.target instanceof HTMLInputElement
    ) {
      setPressed(true);
    }
  };
}
