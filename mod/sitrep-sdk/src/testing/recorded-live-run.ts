import { setLiveRun } from "../spine/live-run";
import { type RelayedRun, runFromRelay } from "../spine/live-run-relay";

/**
 * Makes a flown live run the run the store reads, from the recording of one, in
 * the form the app relays a run to a station. Returns the function that takes it
 * away again. A recording is made by flying the app's own live run from a set of
 * readings, so the modelled figures a widget reads under it are the ones it
 * reads in the app, with no figure written by hand.
 *
 * Useful for a widget test that shows where a craft is now from the last reading
 * the command centre has, such as a mark placed from a modelled altitude, which
 * has nothing to show until a run is installed. Used alongside
 * {@link setupStreamFixture}, which supplies the readings the widget also
 * observes.
 *
 * @intent a widget test in an Uplink installs a run recorded from the app's own live run, so the widget reads the modelled figures the app does
 * @category Testing
 */
export function installRecordedLiveRun(recorded: RelayedRun): () => void {
  setLiveRun(runFromRelay(recorded));
  return () => setLiveRun(undefined);
}
