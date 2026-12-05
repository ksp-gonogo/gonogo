import { registerLiveRunReckoners } from "./live-run-reckoners";

/**
 * Core's forward models, registered through the same seam an Uplink registers
 * one through. Every modelled figure is read off the live run, so there is one
 * to register.
 */
export function registerCoreReckoners(): void {
  registerLiveRunReckoners();
}

registerCoreReckoners();
