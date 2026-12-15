import { useEffect, useState } from "react";
import { onlyOnChange } from "../peer/onlyOnChange";
import type { CommcastLog } from "./CommcastLog";

/** How many messages this log has dropped at the cap, reactively. */
export function useDroppedCount(log: CommcastLog | null): number {
  const [dropped, setDropped] = useState(
    () => log?.snapshot().droppedCount ?? 0,
  );
  useEffect(() => {
    if (!log) return;
    const show = onlyOnChange(setDropped);
    show(log.snapshot().droppedCount);
    return log.subscribe((snap) => show(snap.droppedCount));
  }, [log]);
  return dropped;
}
