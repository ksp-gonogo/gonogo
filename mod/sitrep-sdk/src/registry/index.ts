// ---------------------------------------------------------------------------
// `@ksp-gonogo/sitrep-sdk/registry`: the ORCHESTRATION half of the component registry.
//
// The registry itself lives in this package (`../api/registry.ts`), because every
// Uplink writes to it and an Uplink's tests reset and read it. Its author-facing
// half is on the root barrel. This subpath carries the rest: the reads a
// DASHBOARD does when it decides which widgets to render, which an Uplink author
// has no business calling.
//
// Deliberately NOT re-exported from the root barrel, for the reason `/spine` gives
// about `TimelineStore`: widget-level replacement, conflict resolution and theme
// enumeration are app orchestration rules, and publishing them on the author
// surface would freeze them as third-party API, where every future change to how
// the dashboard picks widgets becomes someone else's breaking change.
//
// It is a subpath rather than staying in `@ksp-gonogo/core` because the STATE
// cannot be in two places: one Map, one home, and this is where the Map is now.
// The app reaches these through `@ksp-gonogo/core`'s re-export, unchanged.
// ---------------------------------------------------------------------------

export { getAeroModels, onAeroModelsChange } from "../api/aero-models";
/** The planning source's read of where the operator knows the biomes of a body. */
export {
  getBiomeKnowledge,
  onBiomeKnowledgeChange,
} from "../api/biome-knowledge";
export { getCommsModels, onCommsModelsChange } from "../api/comms-models";
export {
  getFlightSources,
  onFlightSourcesChange,
} from "../api/flight-sources";
/**
 * The planning source's half of `registerPredictionModel`: the read that builds
 * each model into a prediction, for the same reason as the reads above.
 */
export { getPilots, onPilotsChange } from "../api/pilots";
export { setPlanningPilotEvents } from "../api/planning-events";
export { setPlanningResources } from "../api/planning-resources";
export {
  getPredictionModels,
  onPredictionModelsChange,
} from "../api/prediction-models";
export {
  type AnyDef,
  type AnySource,
  getComponents,
  getReplacementConflicts,
  getResolvedComponents,
  getTheme,
  getThemes,
  type ReplacementConflict,
} from "../api/registry";
/**
 * The station screen's half of `registerStationBroker`: the orchestration read
 * that hands each registration a broker, for the same reason as the reads above.
 */
export { watchStationBrokers } from "../api/station-brokers";
export { getWaitEnds, onWaitEndsChange } from "../api/wait-ends";
