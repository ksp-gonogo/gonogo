import { createContext, useContext } from "react";

/** What says where a session stands: the centre it asked for and the one its frames name. */
interface StandingReader {
  readonly selectedVantage?: string;
  readonly observedVantage?: string;
}

/**
 * `session` while the mod refuses the centre it chose. It stands where a fresh
 * connection starts, so it has no chosen centre, and until the first frame from
 * there arrives the last one still names the refused centre and is not believed.
 */
export function withoutRefusedCentre(session: StandingReader): StandingReader {
  return {
    get observedVantage() {
      const observed = session.observedVantage;
      return observed === session.selectedVantage ? undefined : observed;
    },
  };
}

/**
 * Whether the mod has refused this screen's chosen command centre on the
 * current connection, so the session sits wherever a fresh connection starts
 * and every reading on screen is that centre's, not the chosen one's.
 */
export const VantageRefusedContext = createContext(false);

export function useVantageRefused(): boolean {
  return useContext(VantageRefusedContext);
}
