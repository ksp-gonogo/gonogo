// Re-exported from the SDK, which now owns the event lane: an Uplink producing
// an event topic could not reach the spine copy. Kept here so spine-side callers
// keep their existing import site.
// Re-exported from the SDK, which now owns the clock formula: the delayed-media
// worker evaluates the same formula off-thread and could not reach a spine copy.
// The contract's own enum name tables now live in the SDK, beside KSP's: a
// widget resolving an ordinal it read off the wire needs them, and so does an
// Uplink. Kept here so app-side callers keep their existing import site.
export type {
  ClockFormulaInputs,
  ClockFormulaSnapshot,
  CommsDelayLike,
  ConnectivityAt,
  ControlStateName,
  DelayMode,
  EventOccurrence,
  EventRevealOptions,
  EventTimelineOptions,
  InFlightCommand,
  PathConnectedDuring,
  PendingEntry,
  PredictedPhase,
  SasModeName,
  SituationName,
  TargetKindName,
} from "@ksp-gonogo/sitrep-sdk";
export {
  CONTROL_STATE_NAMES,
  classifyRetained,
  collapseControlStateLevel,
  computeConfirmedEdgeUt,
  computeUtNowEstimate,
  currentMode,
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  deriveInFlight,
  EventTimeline,
  enumNameOf,
  latchForward,
  SAS_MODE_NAMES,
  SITUATION_NAMES,
  TARGET_KIND_NAMES,
} from "@ksp-gonogo/sitrep-sdk";
// Generic delayed-media infrastructure (buffer, per-frame pipeline, per-camera
// sharing). Now published as `@ksp-gonogo/sitrep-sdk/media`; re-exported here so
// spine-side call sites keep their import site.
export * from "@ksp-gonogo/sitrep-sdk/media";
export type {
  ActionGroupStatePayload,
  BodyRadiusTable,
  ImpactPoint,
  ImpactPointInput,
  OrbitalSolve,
  PredictionRef,
  VesselFlightPayload,
  VesselOrbitPayload,
  VesselPropulsionPayload,
  WireOrbitElements,
} from "@ksp-gonogo/sitrep-sdk/spine";
export {
  BODY_EPHEMERIS,
  type BodyEphemeris,
  type BodyEphemerisDemand,
  type BodyEphemerisSource,
  type BodyPose,
  type BodyPoseCurrency,
  bodyOrbitCurveFrom,
  bodyRadiusOf,
  buildElements,
  conicApsides,
  type EphemerisState,
  ephemerisGrid,
  findImpactPoint,
  getPathSource,
  impactPathAsk,
  impactPointOnPath,
  keyframeAck,
  type OrbitSolveAnswer,
  type PathSource,
  phaseAngleBetween,
  poseAtIndex,
  predictImpactPoint,
  ROTATION_PERIOD_SECONDS,
  type SentTransmission,
  SYSTEM_POSES,
  type SystemPoses,
  setPathSource,
  solveOrbitAtEpoch,
  solveOrbitStatedAt,
  solveOrbitViaProvider,
  solveSelfOrbit,
  subscribePathSource,
  systemPosesAt,
  systemPosesFrom,
  type UseTransmissionsResult,
  useBodyEphemerisRevision,
  useObservedVantage,
  useOrbitSolveAt,
  useOrbitStates,
  usePathSource,
  useSelectedVantage,
  useSystemInstant,
  useTransmissions,
} from "@ksp-gonogo/sitrep-sdk/spine";
export {
  type AutoCommandOptions,
  type AutoCommandStatus,
  type AutoDispatchDecision,
  decideAutoDispatch,
  useAutoCommand,
} from "./auto-command";
// The two almanac values behind CELESTIAL_FACTS the GAME cannot answer: escape
// velocity (no such member on CelestialBody) and a true anomaly solved for a
// delayed view time (Orbit.trueAnomaly is the live one).
export {
  deriveEscapeVelocity,
  derivePeriod,
  deriveTrueAnomalyDeg,
  trueAnomalyOfStateDeg,
} from "./body-derivations";
export {
  type ContactPhase,
  contactPhase,
  expectedReturnUt,
  overdueSeconds,
} from "./catalog";
// The two shared Processors and their result types. Also on the SDK's ROOT
// barrel, which is what an Uplink imports; here so app-side call sites read the
// same as every other spine name.
export {
  ANALYTIC_BODY_HORIZON,
  type BodyAtmosphere,
  type BodyFigures,
  type BodyHorizon,
  bodyAtIndex,
  bodyNamed,
  CELESTIAL_FACTS,
  type CelestialBody,
  type CelestialFacts,
  deriveCelestialFacts,
} from "./celestial-facts";
export { LOSS_MARGIN, TelemetryClient } from "./client";
export type { Clock } from "./clock";
export { RealTimeClock } from "./clock";
export type { CommsLinkLike } from "./connectivity-history";
export { ConnectivityHistory } from "./connectivity-history";
export {
  CORE_PUBLISHED_PROCESSORS,
  type DispatchActiveCommandResult,
  type DispatchCommandRefusal,
  dispatchActiveCommandTopic,
  estimateOneWayDelaySeconds,
  getActiveTelemetryClient,
  getActiveTimelineEpoch,
  getContractsActive,
  getGameUtNow,
  getOrbitSolve,
  getSystemBodies,
  getValue,
  getVesselIdentity,
  getVesselOrbit,
  getVesselTarget,
  getVesselTargetAt,
  getViewUt,
  getWarpState,
  hasActiveCraftReadingArrived,
  holdActiveTopicRead,
  lightSecondsPerMetre,
  onActiveTimelineFrame,
  ProviderOrbitSolver,
  sampleActiveReading,
  sampleActiveTopic,
  setActiveTelemetryClientForTests,
  setActiveTimelineStoreForTests,
  setActiveViewClockForTests,
  subscribeActiveTelemetryClient,
  TelemetryProvider,
  type TelemetryProviderProps,
  useActiveTelemetryClient,
  useStreamConnected,
  useStreamRecorder,
  useTelemetryClient,
  useTelemetryClientOptional,
  useTelemetryStore,
  useTelemetryStoreOptional,
  useUtNow,
  useViewClock,
  useViewClockOptional,
  useViewUt,
  type ViewClockView,
} from "./context";
export type {
  ControlRange,
  ControlSample,
  DerivedStrip,
  DeriveStripArgs,
  LoggedSample,
} from "./control-stream-model";
export {
  commandedAt,
  DEVIATION_EPSILON,
  deriveStrip,
  hasDeviation,
  MIN_DELAY_SECONDS,
  normalize01,
} from "./control-stream-model";
export {
  type AgedScienceCredit,
  type ReputationLossEvent,
  reputationLossTopic,
  type ScienceCreditEvent,
  scienceCreditTopic,
  useReputationLossEvents,
  useRevealedScience,
  useScienceCredit,
  useStickyVesselGuids,
} from "./currency-events";
export {
  CENTRE_DELAY_TOPIC,
  COMMS_DELAY_TOPIC,
  DelayAuthority,
  type DelaySubscribable,
  readCentreDelays,
  readOneWaySeconds,
} from "./delay-authority";
export {
  type BudgetProvenance,
  DELTA_V_BUDGET,
  type DeltaVBudget,
  type DeltaVStage,
  deriveDeltaVBudget,
  normaliseStage,
} from "./delta-v-budget";
export type { ResourceAmountMap } from "./dv-stage-resources";
export {
  DV_CURRENT_STAGE_RESOURCE,
  DV_CURRENT_STAGE_RESOURCE_MAX,
  deriveCurrentStageResourceCurrent,
  deriveCurrentStageResourceMax,
} from "./dv-stage-resources";
export {
  backToMain,
  buildFullHistory,
  buildFullHistoryAsync,
  buildFullHistoryStore,
  InstantClock,
  SLICE_MS,
  stripEpochs,
} from "./full-history-replay";
export type { HeartbeatTrackerOptions } from "./heartbeat-tracker";
export {
  DEFAULT_KEYFRAME_INTERVAL_UT,
  HeartbeatTracker,
} from "./heartbeat-tracker";
export type {
  Anomalies,
  ArcFarEnd,
  BodyWithdrawal,
  FrameCoordinates,
  FrameInstant,
  FrameSides,
  LagrangePointName,
  LibrationAnswer,
  LibrationOffset,
  LibrationPair,
  LibrationPoint,
  LibrationRefusal,
  OrbitElements,
  OrbitTrajectory,
  OrbitTrajectoryInput,
  PropagationHorizonLike,
  PropagationRefusal,
  ReadFrameChoice,
  ReadFrameKind,
  StateVector,
  SystemInstant,
  TrajectoryFrame,
  TrajectoryPoint,
  TrajectoryScaleConvention,
  Vec3Tuple,
} from "./kepler";
export {
  arcInOrbitPlane,
  bodyOrbitCurve,
  bodyOrbitInput,
  CONTROL_FRAME_TOPIC,
  canPropagate,
  controlFrameToReadFrameChoice,
  drawnFrame,
  eccentricFromTrueAnomaly,
  frameCoordinatesArePulsating,
  frameInstantAt,
  frameSides,
  fromFrame,
  LAGRANGE_POINT_NAMES,
  LIBRATION_REFUSALS,
  lagrangePointsAt,
  librationOffsetOf,
  librationPairLabel,
  librationPairsOf,
  librationPositionsFor,
  meanAnomalyAt,
  ORBIT_RING_SAMPLES,
  openOrbitArc,
  orbitRing,
  orbitTrajectory,
  PropagationHorizonKindLike,
  pastTrack,
  READ_FRAME_KINDS,
  readFrameChoicesEqual,
  resolveReadFrame,
  rotateInertialToPerifocal,
  rotatePerifocalToInertial,
  solve,
  solveAnomalies,
  solveConic,
  solveEccentricAnomaly,
  systemInstantAt,
  systemInstantOf,
  TRAJECTORY_SCALE_CONVENTIONS,
  TrajectoryFrameKindLike,
  TrajectoryKindLike,
  toFrame,
  trajectoryFrameKindFor,
  trajectoryFrameLabel,
  trueAnomalyFromEccentric,
  useLivePhaseAngles,
  useOrbitCurve,
  useOrbitTrajectory,
  usePhaseAngle,
} from "./kepler";
export type { CommandStatus } from "./lifecycle";
export {} from "./map-command";
export {
  isKnownFieldPath,
  mapTopic,
  resolveValueTopic,
} from "./map-topic";
export {
  applyLayerDelta,
  buildModeLayer,
  buildModeLayerSliced,
  getModeLayer,
  getRelayedModeLayer,
  joinedSummary,
  type LayerReuse,
  type LayerRun,
  type LayerSummary,
  type LiveWorld,
  layerDelta,
  type ModeLayer,
  missingTopicField,
  modeFrames,
  modeRuns,
  onModeLayerChange,
  recordedModeFrames,
  sampleModeBands,
  setModeLayer,
  setRelayedModeLayer,
  stampedModeFrames,
  stampedSummary,
  withModeRuns,
} from "./mode-layer";
export type { NeverReckonable } from "./never-reckonable";
export { isNeverReckonable, NEVER_RECKONABLE } from "./never-reckonable";
export type {
  GeoState,
  InertialState,
  PatchConic,
  PatchSpan,
  PropagablePatch,
  TrackSample,
} from "./orbit-patches";
export {
  canPropagatePatch,
  geoFromInertial,
  groundTrackSamples,
  patchArc,
  patchHolds,
  patchStateAt,
  wrap180,
} from "./orbit-patches";
export { localStorageOutstandingCommands } from "./outstanding-commands-storage";
export { PACKED_POINT_BYTES } from "./packed-reply";
export type {
  PatchChain,
  PatchChainArc,
  PatchChainPatch,
  PatchChainPoint,
  SoiCrossing,
  SoiCrossingKind,
} from "./patch-chain";
export {
  bodyOffsetAt,
  patchChain,
  soiCrossingKind,
  usePatchChain,
} from "./patch-chain";
export {
  type PendingObjectiveRow,
  pendingObjectiveTopic,
  unsettledObjectiveRows,
  usePendingObjectiveRows,
} from "./pending-objectives";
export {
  // The uncomparable-result gate lives beside the evaluator (see its own doc
  // for why it is not wired core-side like the other two processor budgets);
  // named here so `@ksp-gonogo/core` can keep all three in one place.
  PROCESSOR_UNCOMPARABLE_BUDGET,
  ProcessorRuntime,
  processorRuntimeFor,
  setProcessorEvaluationRecorder,
  setProcessorNotificationRecorder,
  setProcessorUncomparableRecorder,
} from "./processorEvaluator";
export {
  type AnyProcessorDefinition,
  clearProcessors,
  type Dep,
  defineProcessor,
  getAllProcessors,
  getProcessor,
  getPublishedProcessors,
  getPublishedTopicConflicts,
  getPublishedTopics,
  onPublishedProcessorsChange,
  type ProcessorDefinition,
  type ProcessorFrame,
  type ProcessorHandle,
  type PublishedProcessorDefinition,
  type PublishedTopicConflict,
  publishedDefinitionOf,
  type ReadingDep,
  type ResolvedDeps,
} from "./processors";
export { orbitalPeriod, STANDARD_GRAVITY } from "./propagation";
export type {
  HeldGrade,
  ReadingState,
  ReckonableReading,
  ReckonerFor,
  Reckoning,
  ReckoningBasis,
  ReckoningDecline,
  TopicReading,
  UnmodelledReading,
} from "./reading";
/**
 * Re-exported from `./reading`, which re-exports them from `@ksp-gonogo/sitrep-sdk`.
 * They ended up on the devkit surface because every consumer of `useTelemetry` needs
 * them and an Uplink client cannot import this package.
 */
/**
 * The fact-versus-verdict accessors are gone: whether a value is a standing fact or a
 * decaying verdict is context-dependent rather than a property of the field, so a
 * shared helper forced one answer on every reader. Each widget branches on the arms
 * and decides for itself. What remains answers questions that have one answer.
 *
 * `observedValue` is one of those and not a return of the verdict accessor: it names
 * an arm rather than a policy, and a widget that wants the last-known figure still
 * branches on `held` itself and captions it.
 */
export {
  bandIn,
  bandIsWellFormed,
  bandSide,
  observedAt,
  observedValue,
  readingFrom,
  readingOf,
  withoutReckoning,
} from "./reading";
export type { ReckonerConflict } from "./reckoners";
export {
  clearReckoners,
  getReckoner,
  getReckonerConflicts,
  registerReckoner,
} from "./reckoners";
export type { StreamRecorderOptions } from "./replay-recorder";
export { StreamRecorder } from "./replay-recorder";
export type {
  RecordedSpan,
  ReplayFixture,
  ReplayTransportOptions,
} from "./replay-transport";
export { ReplayTransport } from "./replay-transport";
export type { SpaceCenterState } from "./space-center-state";
export {
  deriveSpaceCenterState,
  SPACE_CENTER_STATE,
} from "./space-center-state";
export type { StreamStatusValue } from "./stream-status";
export { worstStatus } from "./stream-status";
export type {
  ReadTopicResolver,
  ReadTopicSubscriber,
} from "./subscribe-read";
export { subscribeTopicRead } from "./subscribe-read";
export type { SystemState } from "./system-state";
export { deriveSystemState, SYSTEM_STATE } from "./system-state";
export type { ClientTimelineOptions, TimelinePoint } from "./timeline";
export { ClientTimeline } from "./timeline";
export type {
  FrameToken,
  GapModel,
  ReckonedBound,
  ReckonedSample,
  TimelineStoreOptions,
} from "./timeline-store";
export { type GameStatus, TimelineStore } from "./timeline-store";
export {
  type TrackedVesselLink,
  useTrackedVesselLink,
} from "./tracked-vessel-link";
export {
  type TrackedVesselResource,
  trackedVesselResourceList,
  useTrackedVesselResources,
} from "./tracked-vessel-resources";
export type {
  LostCommand,
  Transport,
  TransportStatus,
  UndeliveredCommand,
} from "./transport";
export {
  UNAGED_DELTA_V_BUDGET,
  type UnagedDeltaVBudget,
} from "./unaged-delta-v-budget";
export type {
  ContractVersionReading,
  SystemUplinkHealth,
  UplinkHealthEntry,
  UplinkHealthFact,
  UplinkHealthStateName,
} from "./uplink-health";
export {
  deriveSystemUplinkHealth,
  SYSTEM_UPLINK_HEALTH,
} from "./uplink-health";
export {
  BODY_STATES_COMMAND,
  type BodyStatesQuery,
  useBodyStates,
} from "./use-body-states";
export { useCertainty } from "./use-certainty";
export {
  type CommandGroupHandle,
  sendTogether,
  type UseCommandResult,
  useCommand,
} from "./use-command";
export {
  type ControlStream,
  type ControlStreamOptions,
  useControlStream,
} from "./use-control-stream";
export { useFrameSelect, utNowOf } from "./use-frame-select";
export { useFrameViewUt } from "./use-frame-view-ut";
export { useGameStatus } from "./use-game-status";
export {
  LAST_KNOWN_PATH_COMMAND,
  type LastKnownPathQuery,
  useLastKnownPath,
} from "./use-last-known-path";
export {
  type LateTelemetrySubscribe,
  type Unsubscribe,
  useLateTelemetrySubscribe,
} from "./use-late-telemetry-subscribe";
export { useProcessor } from "./use-processor";
export type {
  PendingUplinkQueueLike,
  UseRouteCommandsResult,
} from "./use-route-commands";
export { useRouteCommands } from "./use-route-commands";
export { useLatestValue, useStream } from "./use-stream";
export { useStreamEvent } from "./use-stream-event";
export { useStreamStatus } from "./use-stream-status";
export { useTimelineStream } from "./use-timeline-stream";
export { useTopicClock } from "./use-topic-clock";
export { CLIENT_VERSION } from "./version.generated";
export type {
  Certainty,
  ViewClockConfidence,
  ViewClockOptions,
} from "./view-clock";
export { VISIBLE_GAP_SECONDS, ViewClock } from "./view-clock";
export type {
  BinaryFrameInfo,
  StreamDropInfo,
  StreamFrameInfo,
  WebSocketCloseEventLike,
  WebSocketCtor,
  WebSocketErrorEventLike,
  WebSocketLike,
  WebSocketTransportOptions,
} from "./websocket-transport";
export { WebSocketTransport } from "./websocket-transport";
