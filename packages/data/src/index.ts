// The coverage mask cache and context moved to `@ksp-gonogo/sitrep-sdk`.
// The Uplink that contributes coverage is the only consumer, and its own tests
// mount a `CoverageMaskCacheProvider` to assert what a scan revealed; reaching it
// meant importing this package, which is `private: true`.
// `useCoverageMaskCache` was published as a host shim, so the read half was reachable and
// the construction half was not.
//
// The CONTEXT is why they had to move rather than staying shimmed: a provider from a
// second copy is invisible to a consumer of the other, silently, which is the
// failure the shim existed to prevent. With one context in one published package
// there is no second copy, so that shim retires.
//
// Re-exported so this package's importers keep their import site.
// The buffered-recording subsystem moved to `@ksp-gonogo/sitrep-sdk`: an Uplink's
// tests build a `BufferedDataSource` over a `MemoryStore` to assert what its
// widgets read, and this package is `private: true`, so that harness was
// unbuildable outside this repo. Its transitive closure was twelve files that
// named nothing above the sdk leaf, so nothing was reimplemented.
//
// Re-exported so this package's importers keep their import site.
export {
  type BodyMask,
  BufferedDataSource,
  CoverageMaskCache,
  CoverageMaskCacheProvider,
  clearDerivedKeys,
  DataSourceWrapper,
  DEFAULT_KEEP_COUNT,
  DEFAULT_MASK_HEIGHT,
  DEFAULT_MASK_WIDTH,
  type DerivedKeyDef,
  type DetectorDecision,
  type DetectorInput,
  debugFlight,
  type ExportFlightOptions,
  exportFlightToFixture,
  FLIGHT_FIXTURE_FORMAT,
  FLIGHTS_DESC,
  type FlightChapter,
  FlightDetector,
  type FlightFixture,
  type FlightStore,
  fixtureDurationMs,
  getDerivedKeys,
  getKeepCount,
  importFixtureToStore,
  isFlightFixture,
  type KeyEnricher,
  KeyedListenerSet,
  ListenerSet,
  LocalStorageStore,
  type LocalStorageStoreOptions,
  MemoryStore,
  registerDerivedKey,
  setKeepCount,
  subscribeAutoDelete,
  useBodyCoverageMask,
  useCoverageMaskCache,
} from "@ksp-gonogo/sitrep-sdk";
// Re-exported so this package's importers keep their import site.
export { useReplaySessionActive } from "@ksp-gonogo/sitrep-sdk/spine";
export * from "./FlightsFab";
export * from "./FlightsManager";
export type { AutoRecordControllerProps } from "./FlightsManager/AutoRecordController";
export { AutoRecordController } from "./FlightsManager/AutoRecordController";
export * from "./FlightsManager/autoRecordStatus";
export { MissionHistorySource } from "./FlightsManager/MissionHistorySource";
export * from "./hooks/useBodyTexture";
export * from "./hooks/useCraftFileTopology";
export * from "./hooks/useDataSeries";
export * from "./hooks/useFlight";
export * from "./hooks/useManeuverFeasibility";
export * from "./hooks/useManeuverNodes";
export * from "./hooks/usePartShape";
export * from "./hooks/usePartsLive";
export * from "./hooks/useSeriesReadings";
export * from "./hooks/useTimelineEpoch";
export * from "./hooks/useTimelineKey";
export * from "./hooks/useTopicFields";
export * from "./hooks/useTopology";
export * from "./hooks/useTrackedVesselTopology";
// `buildResourcesByFlightId`: the pure per-flightId resources lookup
// `usePartsLive` builds internally, also needed by VesselSchematic's built-in
// `vessel-schematic.part-meters` contribution (a plain function of the same
// `vessel.parts` Topic payload, evaluated outside React by the contribution
// aggregator, so it can't go through the hook).
export {
  buildPartStateByFlightId,
  buildResourcesByFlightId,
  deriveTopologyFromVesselParts,
} from "./hooks/vesselPartsAdapter";
export {
  REPLAY_FLIGHT_INPUT,
  REPLAY_MODE,
  REPLAY_TITLE_INPUT,
  replayOutput,
} from "./replaySession/replayMode";
export { registerBuiltinDerivedKeys } from "./schema/builtinDerivedKeys";
export {
  getCollectionTopics,
  getPublishedTopicIds,
  getTopicFieldCatalog,
  getUndescribedTopics,
  humaniseFieldPath,
  isNumericField,
  isPrintableField,
  type TopicFieldKey,
  withEnumName,
} from "./schema/topicFieldCatalog";
export { type SeriesChoice, seriesChoice } from "./schema/topicSubjects";
export { IndexedDbStore } from "./storage/IndexedDbStore";
export type {
  ContractFinish,
  MissionMeta,
  MissionRecord,
  VideoRecordingRef,
} from "./storage/MissionStore";
export { MissionStore } from "./storage/MissionStore";
export * from "./types";
