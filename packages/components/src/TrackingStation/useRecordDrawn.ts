import { useEffect, useState } from "react";

/** How long a record has to stay newer than the reports of a craft in contact, without a break, before it places the craft. */
export const RECORD_LEADS_MS = 5_000;

/**
 * Whether the flown craft is drawn from its command centre's record, given
 * whether the record is newer than the craft's own report. With no contact it
 * is at once. While `reporting`, only a record that stays newer for five
 * seconds without a break is. Either way it ends with the first report as new
 * as the record. Useful for keeping the operator's picture of the route steady
 * while reports keep coming. Used by the system view.
 */
export function useRecordDrawn({
  vesselId,
  newer,
  reporting,
}: {
  /** The flown craft, so a switch to another one starts afresh. */
  vesselId: string | null;
  newer: boolean;
  /** The centre is in contact with the craft and has a report from it. */
  reporting: boolean;
}): boolean {
  /*
   * The record and the report of one instant arrive apart, the record often
   * first, so for a craft in contact the record is newer for a moment again and
   * again without the centre knowing anything the report will not say.
   */
  const [drawnFor, setDrawnFor] = useState<string | null>(null);
  const drawn = newer && (!reporting || drawnFor === vesselId);
  const settled = drawn ? vesselId : null;
  /* Set while rendering, so the frame drawn never carries a record that has ended. */
  if (settled !== drawnFor) setDrawnFor(settled);
  const leading = newer && !drawn;
  useEffect(() => {
    if (!leading) return;
    const timer = setTimeout(() => setDrawnFor(vesselId), RECORD_LEADS_MS);
    return () => clearTimeout(timer);
  }, [leading, vesselId]);
  return drawn;
}
