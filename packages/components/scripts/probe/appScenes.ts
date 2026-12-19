/*
 * Registers the scenes for widgets that live in the app, whose providers
 * (station identity, the log, the radio) only the app has. The probe page
 * bundles this like it does the Uplink clients, so the widget's own
 * registration and its scene arrive together.
 */
import "../../../app/src/commcast/CommcastComponent";
import { commcastScene } from "../../../app/scripts/probe/commcastScene";
import { registerProbeScene } from "./probeScenes";

registerProbeScene("commcast", commcastScene);
