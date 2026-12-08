import "./core-span-models";
import { registerLiveRunReckoners } from "./live-run-reckoners";

/**
 * Core's forward models, registered through the same seam an Uplink registers
 * one through. Every modelled figure is read off the live run, so there is one
 * to register. The span between two samples already recorded is answered by
 * the models in `core-span-models.ts`, which this module loads.
 */
export function registerCoreReckoners(): void {
  registerLiveRunReckoners();
}

registerCoreReckoners();
