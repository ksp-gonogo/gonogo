#if SITREP_CODEGEN
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using Reinforced.Typings.Fluent;

namespace Sitrep.Contract;

public static class RtConfig
{
    public static void Configure(ConfigurationBuilder builder)
    {
        builder.Global(g => g
            .CamelCaseForProperties()
            .UseModules(true) // ES modules: `export interface`, no `module` wrapper
            .AutoOptionalProperties() // C# `T?` -> TS `prop?`
            // The contract's prose, carried onto the generated declarations.
            // GenerateDocumentation is what makes rtcli's DocumentationFilePath
            // (set in codegen.sh) reach the AST at all; RtDocVisitor is what
            // turns the raw XMLDOC markup it carries into TSDoc, and decides
            // which crefs an SDK reader can actually follow.
            .GenerateDocumentation()
            .UseVisitor<RtDocVisitor>());

        // Must precede any registration below: the fluent configuration runs
        // before the documentation is loaded, and that ordering is the whole
        // reason this can be done from here at all.
        RtDocText.MergeIntoSummaries(builder);

        // Register directly via ExportAsInterface<T>(), which shares the same
        // TypeBlueprint the [TsInterface] attribute already created for the type.
        // AutoI(false) keeps the plain C# name (no I-prefix); WithPublicProperties
        // emits DATA SHAPES ONLY, no constructors, no static factory methods
        // (e.g. Vec3's ctors, CommandResult.Ok/Fail) leak onto the wire type.
        builder.ExportAsInterface<Meta>().AutoI(false).WithPublicProperties().OverrideName("Meta");
        builder.ExportAsInterface<EventMsg>().AutoI(false).WithPublicProperties().OverrideName("EventMsg");
        builder.ExportAsInterface<ErrorMsg>().AutoI(false).WithPublicProperties().OverrideName("ErrorMsg");
        builder.ExportAsInterface<CommandAccepted>().AutoI(false).WithPublicProperties().OverrideName("CommandAccepted");
        builder.ExportAsInterface<Subscribe>().AutoI(false).WithPublicProperties().OverrideName("Subscribe");
        builder.ExportAsInterface<Unsubscribe>().AutoI(false).WithPublicProperties().OverrideName("Unsubscribe");
        builder.ExportAsInterface<SetVantage>().AutoI(false).WithPublicProperties().OverrideName("SetVantage");
        builder.ExportAsInterface<Hello>().AutoI(false).WithPublicProperties().OverrideName("Hello");
        builder.ExportAsInterface<GameState>().AutoI(false).WithPublicProperties().OverrideName("GameState");
        builder.ExportAsInterface<CommandGroupRequest>().AutoI(false).WithPublicProperties().OverrideName("CommandGroupRequest");
        builder.ExportAsInterface<ClaimRequest>().AutoI(false).WithPublicProperties().OverrideName("ClaimRequest");
        builder.ExportAsInterface<SetRate>().AutoI(false).WithPublicProperties().OverrideName("SetRate");
        builder.ExportAsInterface<CapRate>().AutoI(false).WithPublicProperties().OverrideName("CapRate");
        builder.ExportAsInterface<Ping>().AutoI(false).WithPublicProperties().OverrideName("Ping");
        builder.ExportAsInterface<Pong>().AutoI(false).WithPublicProperties().OverrideName("Pong");
        builder.ExportAsInterface<StreamBinary>().AutoI(false).WithPublicProperties().OverrideName("StreamBinary");

        // ExportAsInterface<StreamData<object>>() would target the CLOSED
        // constructed type (a distinct TypeBlueprint from the open generic definition
        // the attribute scan already registered), producing a redundant non-generic
        // duplicate with `any` in place of the type parameter. Registering the open
        // generic type definition via the Type-based ExportAsInterfaces overload
        // instead configures the SAME blueprint the attribute scan produced, so the
        // emitted interface keeps its generic parameter, which RtDocVisitor writes as a word.
        builder.ExportAsInterfaces(
            new[] { typeof(StreamData<>) },
            c => c.AutoI(false).WithPublicProperties().OverrideName("StreamData"));
        builder.ExportAsInterfaces(
            new[] { typeof(CommandRequest<>) },
            c => c.AutoI(false).WithPublicProperties().OverrideName("CommandRequest"));
        builder.ExportAsInterfaces(
            new[] { typeof(CommandResponse<>) },
            c => c.AutoI(false).WithPublicProperties().OverrideName("CommandResponse"));

        // The generic result carries a distinct name (CommandResultOf<T>) from its
        // non-generic base (CommandResult). Two `export interface CommandResult`
        // declarations of differing arity would be a TS2428 error ("all declarations
        // must have identical type parameters"), TS interface-merging cannot span a
        // generic/non-generic pair. Renaming the generic sidesteps the collision while
        // keeping the base name stable; CommandResultOf<T> still `extends CommandResult`.
        builder.ExportAsInterfaces(
            new[] { typeof(CommandResult<>) },
            c => c.AutoI(false).WithPublicProperties().OverrideName("CommandResultOf"));

        // Everything else marked [SitrepContract]/[TsInterface] that crosses the wire:
        // vessel.* channel payloads, comms.* channels, command args, and the
        // shared value shapes (Vec3, PayloadMeta, OrbitPayloadMeta, CommandResult).
        // Held in a local rather than passed inline because the unit-typing
        // pass below re-enters this set: only a type registered with rtcli may
        // have its properties retyped, so the two lists must not drift apart.
        var wirePayloadTypes = new[]
            {
                // shared value shapes
                typeof(Vec3),
                typeof(PayloadMeta),
                typeof(OrbitPayloadMeta),
                typeof(CommandResult),
                // eva.crew: which kerbals are currently outside
                typeof(EvaCrew),
                // trackingStation.bodies.statesAt: the elected provider's analytical answer
                // for a body at instants a planning search chose
                typeof(BodyStatesRequest),
                typeof(BodyStatesReply),
                typeof(LastKnownPathRequest),
                typeof(LastKnownPathReply),
                typeof(StatePathsRequest),
                typeof(StateSeed),
                typeof(ThrustWindow),
                typeof(StatePathsReply),
                // system.terrain.site, the ground at a place a client names
                typeof(TerrainSiteRequest),
                // vessel.* channels
                typeof(VesselAttitude),
                typeof(VesselComms),
                typeof(VesselControl),
                typeof(VesselCrew),
                typeof(VesselFlight),
                typeof(VesselIdentity),
                typeof(VesselManeuver),
                typeof(VesselOrbit),
                typeof(VesselOrbitTruth),
                typeof(VesselPropulsion),
                typeof(EngineThrustBuildUp),
                typeof(EngineThrottleResponse),
                typeof(VesselResources),
                typeof(VesselStructure),
                typeof(VesselSurface),
                typeof(VesselLanding),
                typeof(VesselTarget),
                typeof(VesselThermal),
                // target.available list channel + its entry + the mod-side
                // closest-approach payload carried on vessel.target
                typeof(TargetAvailable),
                typeof(TargetListEntry),
                typeof(ClosestApproach),
                // nested payload records
                typeof(OrbitEncounter),
                typeof(PropagationHorizon),
                typeof(PropagationDepartureKnot),
                typeof(OrbitPatch),
                typeof(ManeuverNode),
                typeof(ControlFrame),
                typeof(ControlFrameOption),
                typeof(SetControlFrameArgs),
                typeof(DockAlignment),
                typeof(VesselLight),
                typeof(ResourceAmount),
                typeof(ThermalHottestPart),
                typeof(WarpState),
                typeof(TimeCalendar),
                // settings.gonogo, and the one command that writes it
                typeof(SettingsModel),
                typeof(SettingsRowState),
                typeof(SettingsPersistence),
                typeof(SettingsDeclarationFailure),
                typeof(SaveSettingsArgs),
                typeof(SettingsChange),
                // settings.<uplink>, a host mod's own settings, and the command that writes one
                typeof(ModSettingsModel),
                typeof(ModSettingRow),
                typeof(WriteModSettingArgs),
                // host.record, the screen that hosts, and the commands that keep it
                typeof(HostRecordModel),
                typeof(ApprovedStationState),
                typeof(HostRoleReply),
                typeof(HostStationCheckReply),
                typeof(HostTokenArgs),
                typeof(HostApproveStationArgs),
                typeof(HostRevokeStationArgs),
                typeof(HostCheckStationArgs),
                // system.modes and mode.state, the mode the dashboard is in, and the commands that change it
                typeof(ModeDeclaration),
                typeof(ModeListing),
                typeof(ModesModel),
                typeof(ModeMark),
                typeof(ModeInput),
                typeof(ModeTimelineState),
                typeof(ModeStateModel),
                typeof(ModeRefArgs),
                typeof(ModeSeekArgs),
                typeof(ModePlayArgs),
                typeof(ModePauseArgs),
                typeof(ModeInputArgs),
                typeof(ModeRangeArgs),
                // comms.* channels
                typeof(CommsConnectivity),
                typeof(CommsSignal),
                typeof(CommsMeasuredPath),
                typeof(CommsControl),
                typeof(CommsPath),
                typeof(CommsHop),
                typeof(CommsNetwork),
                typeof(CommsNetworkNode),
                typeof(CommsNetworkEdge),
                typeof(CommsDelay),
                // comms.link connectivity MetaTopic (Delayed, freeze-exempt)
                typeof(CommsLink),
                // comms.occlusion: the elected backend's declared visibility
                // geometry, per body (see CommsOcclusion.cs)
                typeof(CommsOcclusion),
                typeof(CommsOcclusionBody),
                // comms.groundStations: the elected backend's ground stations, with
                // their places on their bodies (see CommsGroundStations.cs)
                typeof(CommsGroundStations),
                typeof(CommsEditorLinkNode),
                typeof(CommsEditorLinks),
                // comms.stockModel: the game's own link model, from the live network (see CommsStockModel.cs)
                typeof(CommsStockCurveKey),
                typeof(CommsStockPair),
                typeof(CommsStockNode),
                typeof(CommsStockOccluder),
                typeof(CommsStockModel),
                typeof(CommsGroundStation),
                // comms.degrade: the elected backend's declared 0..1 grading of
                // the link, with the rule that produced it named (see
                // CommsDegrade.cs)
                typeof(CommsDegrade),
                // comms.commandCentre: which centre the active vessel's own
                // ControlPath currently terminates at (see CommsCommandCentre)
                typeof(CommsCommandCentre),
                // trackingStation.vessel.<guid>.* per-craft dynamic channels:
                // the display-only delay/connectivity carried on .link
                typeof(TrackingStationVesselLink),
                // trackingStation.vessel.<guid>.resources: what is in one craft's tanks,
                // reusing ResourceAmount so a client reads a craft's resources
                // the same way whether or not it is the one being flown.
                typeof(TrackingStationVesselResources),
                // trackingStation.vessel.<guid>.parts: one craft's part tree, the
                // VesselPart rows vessel.parts carries, for any craft in the save.
                typeof(TrackingStationVesselParts),
                // currency.<guid>.* source-attributed currency events: a discrete
                // per-vessel delta revealed at its SOURCE vessel's light-time, so an
                // operator cannot infer a distant event from the instant career total.
                typeof(ScienceCreditEvent),
                typeof(ReputationLossEvent),
                // career.objectives.<guid>.pending: a contract objective change on its
                // way home, revealed at its source vessel's delay to each observer.
                typeof(CareerObjectivePending),
                // command args
                typeof(AddManeuverNodeArgs),
                typeof(UpdateManeuverNodeArgs),
                typeof(RemoveManeuverNodeArgs),
                typeof(SetActionGroupArgs),
                typeof(SetEnabledArgs),
                typeof(SetPausedArgs),
                // The empty args shape the five no-argument core commands carry
                // their [SitrepCommand] tags on. Registered like every other
                // args type so it emits AutoI(false), which is what lets the
                // generated command map name it.
                typeof(NoCommandArgs),
                typeof(SetSasModeArgs),
                typeof(SetTargetArgs),
                typeof(SetThrottleArgs),
                typeof(SetWarpIndexArgs),
                // alarm.activeList / alarm.scet.fired: the SCET alarm roster rows,
                // their condition shape and the fire notice, plus the
                // alarm.scet.arm and alarm.scet.disarm command args. Registered for AutoI(false) so the
                // generated interfaces stay I-prefix-free like every other
                // payload; the topic map names ScetAlarm and ScetAlarmFired, and
                // an I-prefixed emission would leave it naming types that do not
                // exist.
                typeof(ScetAlarm),
                typeof(ScetAlarmCondition),
                typeof(ScetAlarmAction),
                typeof(ScetAlarmFired),
                typeof(ScetAddressableTopic),
                typeof(ScetAlarmArmArgs),
                typeof(ScetAlarmDisarmArgs),
                typeof(PlanUploadStep),
                typeof(PlanUploadArgs),
                // alarm.game.list, alarm.game.craft.<guid>.list and alarm.game.delete
                typeof(GameAlarm),
                typeof(GameAlarmList),
                typeof(GameAlarmDeleteArgs),
                typeof(TrackingStationDismissArgs),
                // commcast command args
                typeof(CommcastGroupOpenArgs),
                typeof(CommcastGroupAddArgs),
                typeof(CommcastMessageSendArgs),
                typeof(CommcastMessageAckArgs),
                typeof(CommcastRadioTransmitArgs),
                // career-write / flight-ops / robotics / science command args
                typeof(ActivateStrategyArgs),
                typeof(DeactivateStrategyArgs),
                typeof(UnlockTechArgs),
                typeof(ContractActionArgs),
                typeof(UpgradeFacilityArgs),
                typeof(HireApplicantArgs),
                typeof(FireCrewArgs),
                typeof(RevertToEditorArgs),
                typeof(SwitchVesselArgs),
                typeof(RecoverVesselArgs),
                typeof(QuickloadArgs),
                typeof(LaunchArgs),
                typeof(LaunchEditorCraftArgs),
                typeof(ServoSetAngleArgs),
                typeof(ServoSetExtensionArgs),
                typeof(ServoSetEnabledArgs),
                typeof(RotorSetRpmLimitArgs),
                typeof(RotorSetTorqueLimitArgs),
                typeof(RotorSetBrakeArgs),
                typeof(RotorReverseArgs),
                typeof(RotorSetDirectionArgs),
                typeof(ExperimentActionArgs),
                typeof(ConverterSwitchArgs),
                // vessel.invokePartAction args (fire one PAW button)
                typeof(InvokePartActionArgs),
                // vessel.setPartField args (set one PAW field)
                typeof(SetPartFieldArgs),
                // vessel.gameWindows channel payload and vessel.gameWindow.press args
                typeof(GameWindows),
                typeof(GameWindow),
                typeof(GameWindowOpener),
                typeof(GameWindowNode),
                typeof(PressGameWindowControlArgs),
                // vessel.control fly-by-wire command args
                typeof(SetFlyByWireArgs),
                typeof(SetControlAxesArgs),
                // career.status channel payload + sub-groups
                typeof(CareerStatus),
                typeof(CareerBalances),
                // career.facilities channel payload + its entry
                typeof(CareerFacilities),
                typeof(CareerContractEvent),
                typeof(CareerFacility),
                typeof(CareerContracts),
                typeof(CareerContract),
                typeof(CareerContractParameter),
                typeof(CareerObjectiveSettled),
                typeof(CareerStrategies),
                typeof(CareerStrategy),
                typeof(CareerTech),
                typeof(CareerTechNode),
                typeof(CareerTechPart),
                // parts.* channel payloads + entries
                typeof(PartsPower),
                typeof(ServoEntry),
                // science.* channel payload entries
                typeof(ExperimentEntry),
                typeof(LabEntry),
                typeof(DeployedStation),
                typeof(DeployedStationExperiment),
                // missions.active payload and its objective rows
                typeof(MissionStatus),
                typeof(MissionObjectiveEntry),
                typeof(MissionObjectiveTest),
                typeof(MissionTestFields),
                // science.experimentBreakdown per-subject rollup
                typeof(ExperimentBreakdownEntry),
                // science.archive per-subject career-wide archive entry
                typeof(ArchiveEntry),
                // science.transmissions, one finished transmission
                typeof(ScienceArrival),
                // system.* channel payloads + entries
                // system.uplink.pending, the in-transit command queue snapshot
                // (engine-declared channel, no [SitrepTopic]; hand-declared in
                // topics.ts). Registered here for AutoI(false) so the generated
                // interfaces stay I-prefix-free like every other payload.
                typeof(PendingUplink),
                typeof(PendingUplinkQueue),
                // Its settled outcomes, on the same payload.
                typeof(SettledUplink),
                typeof(ClearedUplink),
                // A declared command gate's verdict: the refusal payload and the
                // per-command entry of the addressability set. Registered here
                // for AutoI(false) so the generated interfaces stay I-prefix-free
                // like every other payload. CommandRequirement is deliberately
                // ABSENT: it is the Uplink-facing registration surface that
                // carries the declaration, not a wire type, and a client never
                // sees one. It sees the verdict.
                typeof(GateVerdict),
                typeof(LimitBreach),
                // system.uplink.gates, the standing addressability set: every
                // gated command's verdict evaluated with no arguments, so a
                // control knows it is gated without dispatching. Same
                // engine-declared, hand-mapped-in-topics.ts treatment as
                // system.uplink.pending above.
                typeof(CommandGate),
                typeof(CommandGateItem),
                typeof(CommandGateItemSet),
                typeof(CommandGateReport),
                // system.uplink.delays, each delayed command's delay to its own target
                typeof(UplinkDelay),
                typeof(UplinkDelayReport),
                typeof(ChannelGate),
                typeof(MissingUnlock),
                typeof(LockedValue),
                // system.channels, every declared channel's emission counters:
                // the reading that tells a channel the engine never considered
                // from one it considered and declined. Same engine-declared
                // treatment as system.uplink.gates above.
                typeof(ChannelEmissionEntry),
                typeof(ChannelEmissionReport),
                // system.dataRates, each rate tier and the Topics sent above base.
                typeof(DataRateTierEntry),
                typeof(TopicDataRate),
                typeof(DataRateReport),
                typeof(SystemBodies),
                typeof(BodyEntry),
                typeof(OrbitEntry),
                typeof(AtmosphereEntry),
                typeof(BodyThermal),
                typeof(AngleTemperatureKey),
                typeof(AngleRatioKey),
                typeof(ShareTemperatureKey),
                typeof(TrackingStationCatalog),
                typeof(CatalogEntry),
                // career.mode / game.dlc / ksp.revertAvailability / robotics.available
                typeof(CareerMode),
                typeof(GameDlc),
                typeof(RevertAvailability),
                typeof(ActiveVessel),
                typeof(SwitchableVessels),
                typeof(SwitchableVessel),
                // ksp.saves / ksp.gameLoaded, and the two commands' replies
                typeof(SaveSlots),
                typeof(SaveSummary),
                typeof(GameLoaded),
                typeof(SaveWritten),
                typeof(LoadScheduled),
                typeof(RoboticsAvailability),
                // vessel.physics.mode + vessel.crew nested roster entry
                typeof(VesselPhysicsMode),
                typeof(CrewMember),
                // eva.crew nested roster entry, and the eva.kerbal.<vessel id>.state payload
                typeof(EvaCrewMember),
                typeof(EvaKerbal),
                typeof(EvaHeldData),
                typeof(SetEvaLampArgs),
                // surface.sites, one planted flag
                typeof(PlantedFlag),
                // trackingStation.bodies.statesAt reply entry
                typeof(BodyState),
                typeof(PropagatedPath),
                // science.instruments / science.sensors entries
                typeof(InstrumentEntry),
                typeof(SensorEntry),
                // science.experiment.transmit reply payload
                typeof(ScienceTransmission),
                // science.experiment.start/stop and science.lab.start/stop reply payload
                typeof(RunStateChange),
                // system.log.recent args and reply payload
                typeof(RecentLogArgs),
                typeof(RecentLog),
                // system.terrain.heights args and reply payload
                typeof(TerrainHeightsArgs),
                typeof(TerrainPoint),
                typeof(TerrainHeights),
                // system.terrain.site args and reply payload
                typeof(TerrainSite),
                // vessel.inventory channel payload + nested value shapes: stock
                // cargo carried on parts AND on kerbals, which share one KSP
                // module and so share one channel.
                typeof(VesselInventory),
                typeof(InventoryStore),
                typeof(InventoryItem),
                // vessel.parts channel payload + nested value shapes
                typeof(VesselParts),
                typeof(CrewTransferArgs),
                typeof(PartSeats),
                typeof(ResourceTransfers),
                typeof(ResourceTransferJob),
                typeof(ResourceTransferStartArgs),
                typeof(ResourceTransferStarted),
                typeof(ResourceTransferStopArgs),
                typeof(TransferReach),
                typeof(CrossfeedSet),
                typeof(TankReach),
                typeof(VesselPart),
                typeof(PartBounds),
                typeof(PartShapePose),
                typeof(FairingShell),
                // parts.shape.<key>: one kind of part's reduced meshes
                typeof(PartShape),
                typeof(PartShapeMesh),
                // vessel.parts per-part live data (resources and module state)
                typeof(PartResourceFlow),
                typeof(PartModuleState),
                // vessel.parts per-part action-group bindings
                typeof(ActionBinding),
                // vessel.partActions.<flightId> payload + its entry shape: a part's
                // right-click PAW buttons. A dynamic per-part namespace, so neither
                // type carries [SitrepTopic] (there is no fixed topic name to tag);
                // registered here so both get the plain no-I-prefix name every other
                // wire payload has.
                typeof(PartActions),
                typeof(PartActionEntry),
                typeof(PartWindowItem),
                // spaceCenter.launchSites / spaceCenter.scene
                typeof(LaunchSiteEntry),
                typeof(SpaceCenterScene),
                // spaceCenter.crewRoster / spaceCenter.savedShips / spaceCenter.partsAvailable
                typeof(CrewRosterEntry),
                typeof(SavedShipEntry),
                // spaceCenter.craft.<facility>.<file>.parts: one saved craft's part tree,
                // the VesselPart rows vessel.parts carries.
                typeof(CraftFileParts),
                // editor.craft and editor.parts: the craft open in the vehicle editor
                typeof(EditorCraft),
                typeof(EditorActionGroup),
                typeof(EditorGroupAction),
                typeof(EditorParts),
                typeof(EditorPhysics),
                typeof(EditorPartPhysics),
                typeof(EditorDragCube),
                typeof(EditorResourceDensity),
                typeof(EditorPartThermal),
                typeof(EditorFairingPanels),
                typeof(EditorShroud),
                typeof(EditorAblator),
                typeof(EditorStackAttachment),
                typeof(EditorEngine),
                typeof(EditorEngineModes),
                typeof(EditorPropellant),
                typeof(EditorCurveKey),
                typeof(EditorLiftingSurface),
                typeof(EditorAirbrake),
                typeof(EditorReactionWheel),
                typeof(EditorRcs),
                typeof(EditorParachute),
                typeof(EditorCanopyOpening),
                typeof(EditorCanopy),
                typeof(EditorWheel),
                typeof(EditorPowerFlow),
                typeof(EditorSolarPanel),
                typeof(EditorPanelSunRay),
                typeof(EditorLaunch),
                typeof(EditorAtmosphere),
                // vessel.flightModel: the active vessel's figures for a flight model
                typeof(VesselFlightModel),
                typeof(SpaceCenterPartsAvailable),
                // spaceCenter.pois: the map points-of-interest union
                typeof(SpaceCenterPoiEntry),
                // spaceCenter.astronautComplex: the hire pool (CrewRosterEntry,
                // shared with spaceCenter.crewRoster) + roster cap + next-hire cost
                // (Value<"funds">)
                typeof(AstronautComplexInfo),
                // commandCentre.roster: the vantage/authority union
                typeof(CommandCentreEntry),
                // commandCentre.unreachable: centres that left the roster, with
                // when each was last reachable
                typeof(UnreachableCentreEntry),
                // commandCentre.separation: how far each vantage is from each
                // other, the number a human at one needs to know how long their
                // words take to reach a human at another
                typeof(CommandCentreSeparation),
                typeof(CentreSeparationEntry),
                // commandCentre.activeVesselDelay: each centre's own delay to
                // the active craft, the number that centre's telemetry and
                // commands are timed by
                typeof(CommandCentreActiveVesselDelay),
                typeof(CentreDelayEntry),
                // comms.contacts: the predicted contact plan, per pair
                typeof(CommsContacts),
                typeof(CommsContactPair),
                typeof(CommsContactWindow),
                typeof(CommsNotKnownSpan),
                typeof(CommsRetargetWindow),
                // comms.route: the predicted route each way between every centre and the active craft
                typeof(CommsRoutes),
                typeof(CommsRoute),
                typeof(CommsRouteHold),
                // comms.nextLoss: the next predicted loss of the whole route to each centre
                typeof(CommsNextLoss),
                // comms.journey and the store-and-forward commands
                typeof(CommsJourney),
                typeof(CommsJourneyEvent),
                typeof(UplinkCancelRequest),
                typeof(UplinkResendRequest),
                typeof(UplinkDismissRequest),
                typeof(UplinkActionReply),
                typeof(GateCheckRequest),
                // commcast.ledger, and the descriptor that opens every
                // commcast.radio frame on the binary lane
                typeof(CommcastLedger),
                typeof(CommcastLedgerItem),
                typeof(CommcastRead),
                typeof(CommcastSendReceipt),
                typeof(CommcastAuthor),
                typeof(CommcastRadioBatch),
                // commcast.transmissions: what a vantage can detect
                typeof(CommcastTransmissionRow),
                // dv.stages / dv.summary
                typeof(StageDeltaVEntry),
                typeof(StageDeltaVSummary),
                // crash.lastCrash payload + nested value shapes
                typeof(CrashReport),
                typeof(CrashPartLost),
                typeof(CrashFlightStats),
                typeof(CrashRecent),
                // recovery.lastSummary payload + nested value shapes
                typeof(RecoveryReport),
                typeof(RecoveryRecent),
                typeof(RecoveryScienceEntry),
                typeof(RecoveryPartEntry),
                typeof(RecoveryResourceEntry),
                typeof(RecoveryCrewEntry),
                typeof(RecoveryAward),
                // flight.current / flight.started / flight.ended / flight.vesselChanged,
                // the flight-lifecycle domain.
                typeof(FlightCurrent),
                typeof(FlightStarted),
                typeof(FlightEnded),
                typeof(FlightVesselChanged),
                // One named custom action group on vessel.control.actionGroups
                typeof(ActionGroupState),
                // isru.* capability channels (Domain-neutral; see Isru.cs) + the
                // nested recipe-flow shape both converter sides are lists of
                typeof(IsruDrillEntry),
                typeof(IsruConverterEntry),
                typeof(IsruResourceFlow),
            };
        builder.ExportAsInterfaces(wirePayloadTypes, c => c.AutoI(false).WithPublicProperties());

        // Declared units become TYPES, not just a lookup: retypes every quantity-bearing property to Value<"<token>"> so the unit
        // travels in the type system rather than in a map a caller has to
        // remember to consult. Runs last: it configures properties on blueprints
        // the registrations above already created.
        //
        /*
         * The ENVELOPE is deliberately absent from this list. Meta.validAt/deliveredAt are never
         * rendered, only used for ordering and heartbeats, so a Value wrapper would get in the way of
         * transport arithmetic and allocate twice on every stream-data message. The unit declaration
         * stays on the C# property for the coverage gate; it just does not become a type, and
         * `generated.test.ts` carries the matching exemption.
         */
        //
        // CommandResult<T> rides along despite being registered above rather than
        // in the list: AppendCommandResult writes the payload key on every
        // generic result and writes it as null on a refusal, which is exactly
        // the failure branch a caller guards, so the type has to admit it.
        ApplyUnitValueTypes(builder, wirePayloadTypes.Concat(new[] { typeof(CommandResult<>) }));

        // Provider extension bags become the opaque ProviderExtensions type. Same shape of pass as the unit retyping above, and for the same reason:
        // the declaration lives on the C# property (a [ProviderExtensionBag]
        // attribute) and the generated TYPE has to carry it. Left as the default
        // Dictionary emission the bag would be `{ [key: string]: any }`, which is
        // both wider than intended and unnamed, so nothing could hang a doc comment
        // or a provider parser off it.
        ApplyProviderExtensionTypes(builder, wirePayloadTypes);

        // Enums emit as numeric `export enum`, the Quality/Staleness convention.
        builder.ExportAsEnums(
            new[]
            {
                typeof(Quality),
                typeof(Staleness),
                typeof(CommsControlSource),
                typeof(CommsControlStateKind),
                typeof(SignalQuantity),
                typeof(CommsDelaySource),
                typeof(CommsHopKind),
                typeof(JourneyEventKind),
                typeof(ControlState),
                typeof(SasMode),
                typeof(Situation),
                typeof(TargetKind),
                typeof(TransitionType),
                typeof(UnreachableReason),
                typeof(PropagationCertification),
                typeof(PathSpacing),
                typeof(PropagationHorizonKind),
                typeof(TrajectoryKind),
                typeof(ControlFrameKind),
                typeof(VesselType),
                typeof(WarpMode),
                typeof(GameMode),
                typeof(PhysicsMode),
                typeof(FlightEndReason),
                typeof(RosterCommsControlSource),
                typeof(CatalogContact),
                typeof(DeployedPowerState),
                typeof(MissionObjectiveState),
                typeof(SettingKind),
                typeof(SettingsPersistenceState),
                // A kerbal's standing (CrewStanding.cs). Sitrep's OWN
                // vocabulary, so it sits above the mirrors rather than among
                // them: it deliberately does not share KSP's numbering, because
                // Applicant and Resting have no roster status of their own.
                typeof(CrewStanding),
                // KSP's own enums (KspEnums.cs), exported so the client's
                // ordinal→name tables and closed unions are DERIVED from the
                // same declaration the mirror test holds to KSP's.
                typeof(KspRosterStatus),
                typeof(KspParameterState),
                typeof(KspContractPrestige),
                typeof(KspPartCategory),
                typeof(KspActionGroup),
                typeof(KspEditorFacility),
                typeof(KspSpaceCenterFacility),
                typeof(KspResourceFlowMode),
                typeof(KspTankFlowMode),
                typeof(TransferJobState),
                typeof(TransferEndReason),
            });

        // The topic -> payload map, the single source of truth for the SDK registry.
        // Reinforced.Typings emits the payload INTERFACES above but has no notion
        // of the TopicId -> payload string-keyed map the SDK's topics.ts needs.
        // codegen.sh sets SITREP_TOPICMAP_OUT to the generated map's path; when it
        // is present we reflect over every [SitrepTopic]-tagged type in this
        // assembly and write that map alongside contract.ts, so ONE `codegen.sh`
        // run regenerates both committed artifacts from the same contract source.
        // No-op (and no dependency) when the env var is unset, e.g. a bare rtcli
        // invocation that only wants contract.ts.
        var topicMapOut = Environment.GetEnvironmentVariable("SITREP_TOPICMAP_OUT");
        if (!string.IsNullOrEmpty(topicMapOut))
        {
            EmitTopicMap(topicMapOut!, documentationPath: builder.Context.DocumentationFilePath);
        }

        // The field -> unit map (see SitrepUnitAttribute). Same shape of problem, and same solution, as the topic map above:
        // Reinforced.Typings emits TYPES, and a unit is a runtime VALUE a
        // formatter has to look up, so it cannot live in contract.ts at all
        // (rtcli emits interfaces + enums; there is no hook for an arbitrary
        // const map). codegen.sh sets SITREP_UNITMAP_OUT and we reflect over
        // the [SitrepUnit]-tagged properties to write units.ts alongside.
        // Keeping it a SEPARATE artifact also means contract.ts stays exactly
        // what rtcli produced, with no post-processing step to drift.
        var unitMapOut = Environment.GetEnvironmentVariable("SITREP_UNITMAP_OUT");
        if (!string.IsNullOrEmpty(unitMapOut))
        {
            // SITREP_UNITJSON_OUT is the same reflection pass's second output:
            // the SAME data with no TypeScript around it. Everything the unit
            // system knows is otherwise a TypeScript artifact, and none of it
            // survives the wire, so a consumer in any other language receives
            // {"heatShieldFlux": 3400.0} with no way to learn it is kilowatts.
            // The JSON is what a generator in another language reads, what a
            // test can assert the contract against without importing the SDK,
            // and what the mod serves beside the telemetry socket.
            EmitUnitMap(unitMapOut!, Environment.GetEnvironmentVariable("SITREP_UNITJSON_OUT"));
        }

        // The control-channel map (see SitrepControlChannelAttribute). Same shape of problem, and same solution, as the topic and unit maps:
        // rtcli emits TYPES, and a control channel is a runtime pairing (read
        // topic field + write command) the SDK looks up, so it needs its own
        // artifact. codegen.sh sets SITREP_CHANNELMAP_OUT and we reflect over the
        // [SitrepControlChannel]-tagged read properties to write control-channels.ts
        // alongside. No-op when the env var is unset.
        var channelMapOut = Environment.GetEnvironmentVariable("SITREP_CHANNELMAP_OUT");
        if (!string.IsNullOrEmpty(channelMapOut))
        {
            EmitChannelMap(channelMapOut!);
        }

        // The command -> args/reply map (see SitrepCommandAttribute), the write-side
        // twin of the topic map above, so `useCommand` is typed by command rather
        // than taking a bare string and returning `Promise<unknown>`. codegen.sh sets
        // SITREP_COMMANDMAP_OUT and we reflect over the [SitrepCommand]-tagged
        // args types to write command-map.ts alongside. No-op when unset.
        var commandMapOut = Environment.GetEnvironmentVariable("SITREP_COMMANDMAP_OUT");
        if (!string.IsNullOrEmpty(commandMapOut))
        {
            EmitCommandMap(commandMapOut!, documentationPath: builder.Context.DocumentationFilePath);
        }

        // Error codes are values a client switches on and a sentence it reads,
        // so they need their own artifact rather than a type in contract.ts,
        // which imports the two unions from it. codegen.sh sets
        // SITREP_ERRORCODES_OUT; no-op when unset.
        builder.AddImport("{ CommandErrorCode, FaultCode }", "./error-codes");
        var errorCodesOut = Environment.GetEnvironmentVariable("SITREP_ERRORCODES_OUT");
        if (!string.IsNullOrEmpty(errorCodesOut))
        {
            EmitErrorCodeMap(errorCodesOut!, builder.Context.DocumentationFilePath);
        }

        // The reckonable-value map takes the same approach as the four maps
        // above, to the same problem: rtcli emits TYPES, and a reckonability
        // declaration is a runtime record (which model, which published
        // inputs) the SDK looks up to build the projection type and to name an
        // input that never arrived. codegen.sh sets SITREP_RECKONABILITY_OUT
        // and we reflect over the [SitrepReckonable]-tagged properties to
        // write reckonability.ts alongside. No-op when the env var is unset.
        var reckonabilityOut = Environment.GetEnvironmentVariable("SITREP_RECKONABILITY_OUT");
        if (!string.IsNullOrEmpty(reckonabilityOut))
        {
            EmitReckonability(reckonabilityOut!);
        }

        // The frame map: which reference frame each [SitrepFrame]-tagged Vec3
        // property is expressed in, so a widget or a test can ask rather than
        // read prose. codegen.sh sets SITREP_FRAMEMAP_OUT; no-op when unset.
        var frameMapOut = Environment.GetEnvironmentVariable("SITREP_FRAMEMAP_OUT");
        if (!string.IsNullOrEmpty(frameMapOut))
        {
            EmitFrameMap(frameMapOut!);
        }
    }

    /// <summary>
    /// Writes every error code an assembly declares as typed TypeScript: one
    /// string-valued const object per holder class (so <c>CommandErrorCode.NoVessel</c>
    /// reads the same in both languages and a switch over it stays exhaustive),
    /// and one table of every code with its kind, root, sentence and meaning.
    ///
    /// <para>The meaning is the code's doc comment, read from the assembly's
    /// documentation file, so the published description and the C# one are the
    /// same text. The sentence is the code's own constructor argument.</para>
    /// </summary>
    /// <param name="outPath">Where to write the generated file.</param>
    /// <param name="documentationPath">The assembly's XML documentation file.</param>
    /// <param name="assembly">
    /// Which assembly to reflect over. Defaults to this one; an Uplink's own
    /// <c>Configure</c> passes its contract slice and writes into its own
    /// generated directory.
    /// </param>
    /// <param name="declarationImportFrom">
    /// Where <c>UplinkErrorCodeDeclaration</c> comes from. Null for core, which
    /// declares it; an Uplink passes the published package name.
    /// </param>
    /// <param name="tableName">The name of the exported table of every code.</param>
    public static void EmitErrorCodeMap(
        string outPath,
        string documentationPath,
        Assembly assembly = null,
        string declarationImportFrom = null,
        string tableName = "CORE_ERROR_CODES")
    {
        var target = assembly ?? typeof(RtConfig).Assembly;
        var docs = ReadFieldSummaries(documentationPath);
        var holders = target.GetTypes()
            .Where(t => ErrorCodeCatalog.NamedFieldsOf<RefusalCode>(t).Count > 0
                || ErrorCodeCatalog.NamedFieldsOf<FaultCode>(t).Count > 0)
            .OrderBy(t => t.MetadataToken)
            .ToList();

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract error-code codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitErrorCodeMap, invoked from mod/codegen.sh).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n\n");

        if (declarationImportFrom == null)
        {
            sb.Append("/**\n * One declared error code, as a client reads it.\n *\n * @category Error codes\n */\n");
            sb.Append("export interface ErrorCodeDeclaration {\n");
            sb.Append("  /** The camelCase id. A refinement is written `owner.name`, where `owner` is the Uplink or core domain that declares it, and every code an Uplink declares is a refinement. A core root or a fault is one segment. */\n");
            sb.Append("  readonly id: string;\n");
            sb.Append("  /** `refusal`: the game ran the command and said no. `fault`: nothing was decided, the request could not be carried. */\n");
            sb.Append("  readonly kind: \"refusal\" | \"fault\";\n");
            sb.Append("  /** The root a refinement refines. Always set on a code an Uplink declares; `null` on a core root and on every fault. */\n");
            sb.Append("  readonly refines: string | null;\n");
            sb.Append("  /** Where a fault is minted; `null` on a refusal. */\n");
            sb.Append("  readonly origin: \"mod\" | \"client\" | null;\n");
            sb.Append("  /** What an operator reads after \"refused:\" or \"failed:\", lower case and without a full stop. */\n");
            sb.Append("  readonly sentence: string;\n");
            sb.Append("  /** A longer explanation of what the code means, written for a developer rather than the operator. Empty for a code learnt from the running mod, which carries only its sentence. */\n");
            sb.Append("  readonly meaning: string;\n");
            sb.Append("}\n\n");
            sb.Append("/**\n * One error code an Uplink declares: always a refusal, since an Uplink's codes refine a root and faults are declared by Gonogo.\n *\n * @category Error codes\n */\n");
            sb.Append("export interface UplinkErrorCodeDeclaration extends ErrorCodeDeclaration {\n");
            sb.Append("  /** Always `\"refusal\"`: an Uplink declares refusals and never faults. */\n");
            sb.Append("  readonly kind: \"refusal\";\n");
            sb.Append("  /** Always `null`: only a fault has an origin. */\n");
            sb.Append("  readonly origin: null;\n");
            sb.Append("}\n\n");
        }
        else
        {
            sb.Append("import type { UplinkErrorCodeDeclaration } from \"").Append(declarationImportFrom).Append("\";\n\n");
        }
        var tableType = declarationImportFrom == null ? "ErrorCodeDeclaration" : "UplinkErrorCodeDeclaration";

        var rows = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var holder in holders)
        {
            var typeDoc = docs.TryGetValue("T:" + holder.FullName, out var td) ? td : null;
            if (typeDoc != null) AppendDocBlock(sb, "", typeDoc, ErrorCodeCategory);
            sb.Append("export const ").Append(holder.Name).Append(" = {\n");
            foreach (var (name, code) in ErrorCodeCatalog.NamedFieldsOf<RefusalCode>(holder))
            {
                var meaning = FieldMeaning(docs, holder, name, sb);
                sb.Append("  ").Append(name).Append(": ").Append(JsString(code.Id)).Append(",\n");
                AddRow(rows, seen, code.Id, "refusal", code.IsRoot ? null : code.Root.Id, null, code.Sentence, meaning);
            }
            foreach (var (name, code) in ErrorCodeCatalog.NamedFieldsOf<FaultCode>(holder))
            {
                var meaning = FieldMeaning(docs, holder, name, sb);
                sb.Append("  ").Append(name).Append(": ").Append(JsString(code.Id)).Append(",\n");
                AddRow(rows, seen, code.Id, "fault", null, code.Origin == FaultOrigin.Client ? "client" : "mod", code.Sentence, meaning);
            }
            sb.Append("} as const;\n");
            sb.Append("export type ").Append(holder.Name).Append(" = (typeof ").Append(holder.Name)
                .Append(")[keyof typeof ").Append(holder.Name).Append("];\n\n");
        }

        sb.Append("/**\n * Every code in this table, the refusals and the faults together as one flat list, each with the sentence an operator reads for it.\n *\n * @category ").Append(ErrorCodeCategory).Append("\n */\n");
        sb.Append("export const ").Append(tableName).Append(": readonly ").Append(tableType).Append("[] = [\n");
        foreach (var row in rows) sb.Append(row);
        sb.Append("];\n");

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (error codes): " + rows.Count + " codes from " + holders.Count + " holders -> " + outPath);
    }

    private static void AddRow(
        List<string> rows, HashSet<string> seen, string id, string kind, string? refines, string? origin, string sentence, string meaning)
    {
        if (!seen.Add(id))
        {
            throw new InvalidOperationException("codegen (error codes): '" + id + "' is declared twice. An error code has one meaning.");
        }
        rows.Add("  {\n    id: " + JsString(id)
            + ",\n    kind: " + JsString(kind)
            + ",\n    refines: " + (refines == null ? "null" : JsString(refines))
            + ",\n    origin: " + (origin == null ? "null" : JsString(origin))
            + ",\n    sentence: " + JsString(sentence)
            + ",\n    meaning: " + JsString(meaning)
            + ",\n  },\n");
    }

    /// <summary>A field's doc comment as a TSDoc block on the member, and as one string for the table.</summary>
    private static string FieldMeaning(Dictionary<string, string> docs, Type holder, string field, StringBuilder sb)
    {
        if (!docs.TryGetValue("F:" + holder.FullName + "." + field, out var summary))
        {
            throw new InvalidOperationException(
                "codegen (error codes): " + holder.Name + "." + field + " has no doc comment. Every error code says what it means.");
        }
        var lines = AppendDocBlock(sb, "  ", summary);
        var paragraphs = new List<string>();
        var current = new List<string>();
        foreach (var line in lines)
        {
            if (line.Length == 0)
            {
                if (current.Count > 0) paragraphs.Add(string.Join(" ", current));
                current.Clear();
                continue;
            }
            current.Add(line.StartsWith("  ", StringComparison.Ordinal) ? line.Trim() : line);
        }
        if (current.Count > 0) paragraphs.Add(string.Join(" ", current));
        return string.Join("\n\n", paragraphs);
    }

    /// <summary>The reference-site page every generated error-code export belongs on.</summary>
    private const string ErrorCodeCategory = "Error codes";

    private static List<string> AppendDocBlock(StringBuilder sb, string indent, string summaryXml, string? category = null)
    {
        var lines = RtDocText.ToDocLines(summaryXml, ErrorCodeCref, out _);
        sb.Append(indent).Append("/**\n");
        foreach (var line in lines)
        {
            sb.Append(indent).Append(line.Length == 0 ? " *" : " * " + line).Append('\n');
        }
        if (category != null)
        {
            sb.Append(indent).Append(" *\n");
            sb.Append(indent).Append(" * @category ").Append(category).Append('\n');
        }
        sb.Append(indent).Append(" */\n");
        return lines;
    }

    /// <summary>A cref inside an error code's doc, as a code-form name: the type, or the type and member.</summary>
    private static string ErrorCodeCref(string cref)
    {
        var segments = RtDocText.CrefSegments(cref);
        if (segments.Length == 0) return string.Empty;
        var kind = cref.Length > 1 && cref[1] == ':' ? cref[0] : 'T';
        var last = segments[segments.Length - 1];
        if (kind == 'T' || kind == 'N' || segments.Length < 2) return "`" + last + "`";
        var member = kind == 'P' ? char.ToLowerInvariant(last[0]) + last.Substring(1) : last;
        return "`" + segments[segments.Length - 2] + "." + member + "`";
    }

    /// <summary>Every member summary in a documentation file, by its doc id, with any remarks folded in as a trailing paragraph.</summary>
    private static Dictionary<string, string> ReadFieldSummaries(string documentationPath)
    {
        var summaries = new Dictionary<string, string>(StringComparer.Ordinal);
        if (string.IsNullOrEmpty(documentationPath) || !File.Exists(documentationPath)) return summaries;
        var doc = System.Xml.Linq.XDocument.Load(documentationPath);
        foreach (var member in doc.Descendants("member"))
        {
            var name = (string?)member.Attribute("name");
            var summary = member.Element("summary");
            if (name == null || summary == null) continue;
            var inner = string.Concat(summary.Nodes().Select(n => n.ToString()));
            var remarks = member.Element("remarks");
            if (remarks != null) inner += "<para>" + string.Concat(remarks.Nodes().Select(n => n.ToString())) + "</para>";
            summaries[name] = inner;
        }
        return summaries;
    }

    private static string JsString(string value)
    {
        var sb = new StringBuilder("\"");
        foreach (var c in value)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': break;
                case '\t': sb.Append("\\t"); break;
                default: sb.Append(c); break;
            }
        }
        return sb.Append('"').ToString();
    }

    /// <summary>
    /// Tokens that declare a property has no physical dimension and is not a
    /// number you would ever scale, add or compare. They stay bare on the wire
    /// type: <c>Value</c> carries a magnitude, and a vessel name, a flag or a
    /// flightID has none. <see cref="Units.Count"/>, <see cref="Units.Ratio"/>,
    /// <see cref="Units.Percent"/> and <see cref="Units.Dimensionless"/> are
    /// deliberately not here: each is a real number with a real presentation
    /// rule (integral, x100 with a %, bare to two decimals), and that rule is
    /// exactly what the unit system exists to hold in one place.
    /// </summary>
    private static readonly HashSet<string> NonQuantityUnits = new HashSet<string>(StringComparer.Ordinal)
    {
        Units.Text,
        Units.Flag,
        Units.Enumeration,
        Units.Id,
        Units.NotApplicable,
    };

    /// <summary> Retypes each quantity-bearing property from a bare
    /// <c>number</c> to <c>Value&lt;"&lt;token&gt;"&gt;</c>, so the declared
    /// unit is carried by the generated type rather than only by the <see
    /// cref="EmitUnitMap"/> lookup.
    ///
    /// <para>Reinforced.Typings has no notion of a generic type argument built
    /// from an attribute value, but <c>PropertyExportBuilder.Type(string)</c>
    /// takes a raw TS type name, and a raw name is all this needs. That string
    /// overload is the whole mechanism.</para>
    ///
    /// <para>Three shapes, one rule. A scalar becomes <c>Value&lt;U&gt;</c>. A
    /// sequence of same-unit readings takes the unit inside the array, since a
    /// terrain profile is a list of distances rather than one distance. A
    /// <see cref="Vec3"/> becomes <c>Vec3Of&lt;U&gt;</c>, carrying the unit down
    /// to its x/y/z leaves: the unit is declared per use site because one
    /// canonical Vec3 shape is reused at sites carrying three different units,
    /// which is the same reason <see cref="EmitUnitMap"/> propagates onto dotted
    /// leaf keys.</para>
    ///
    /// <para>A NON-NUMERIC property is the one thing that cannot be handled: a
    /// magnitude it does not have cannot be wrapped, so a quantity token on one
    /// is a contract defect and throws rather than emitting something that would
    /// not compile.</para>
    ///
    /// <para><b>The same pass also widens a nullable value type to
    /// <c>T | null</c></b>, since both rules address the same question (what does
    /// the emitted type have to say about this wire value) and both want the one
    /// <c>Type(string)</c> call per property: two passes would fight over it,
    /// last writer winning. A quantity that is also nullable composes, giving
    /// <c>Value&lt;U&gt; | null</c>. See <see cref="NullUnionApplies"/> for the
    /// wire rule behind it and for what is deliberately left alone.</para>
    /// </summary>
    /// <param name="builder">The Reinforced.Typings configuration being built.</param>
    /// <param name="exportedTypes">The types this pass retypes, from any assembly.</param>
    /// <param name="valueImportFrom">
    /// Where the emitted file should import <c>Value</c>/<c>Vec3Of</c> from.
    /// Defaults to the first party's own layout. An uplink passes the path
    /// that reaches the SDK from its generated file.
    /// </param>
    /// <remarks>
    /// <para><b>Public, and reusable against any assembly's types.</b> An
    /// Uplink's own <c>Configure</c> calls this with its own exported types and
    /// gets the same retyping as the first party, so no author hand-writes
    /// <c>Value&lt;&gt;</c> types, and <see cref="UnitDescriptor.ToJson(Assembly)"/>
    /// gives it the matching descriptor.</para>
    /// </remarks>
    public static void ApplyUnitValueTypes(
        ConfigurationBuilder builder,
        IEnumerable<Type> exportedTypes,
        string valueImportFrom = "../value")
    {
        // One emitted file, so the import is declared once globally rather
        // than per-type.
        builder.AddImport("{ Value, Vec3Of }", valueImportFrom);

        var retyped = 0;
        var vectors = 0;
        var nulled = 0;
        foreach (var type in exportedTypes)
        {
            // A COMMAND ARGS type is a wire-WRITE, and both rules below are
            // inbound only. A widget builds these and they go straight to
            // JSON.stringify, so a Value would serialise as
            // {"magnitude":80,"unit":"count"} and the mod's deserialiser
            // would reject it. There is no unwrap step on the way out, and
            // adding one would put a conversion between a slider and the
            // command it fires for no reading anyone takes. The null union is
            // skipped for the matching reason from the other direction: a
            // client leaves an argument it is not setting OUT, and a type
            // offering `| null` invites it to transmit an absence instead.
            //
            // Same rule as the envelope, from the same direction: both describe
            // what the client RECEIVES.
            if (type.Name.EndsWith("Args", StringComparison.Ordinal))
            {
                continue;
            }

            var targets = new List<KeyValuePair<PropertyInfo, string>>();
            foreach (var prop in type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
            {
                // A nullable VALUE type reaches a client as `"key":null` with
                // the key kept, so the emitted type has to be able to hold the
                // null; see NullUnionApplies.
                var nullable = NullUnionApplies(prop);
                // A field a requirement gates can arrive as the LockedValue
                // naming what is missing, so its type carries that arm too.
                var lockable = prop.GetCustomAttributes(typeof(SitrepRequiresAttribute), false).Length > 0;
                var lockedArm = lockable ? " | LockedValue" : "";

                var unit = prop.GetCustomAttribute<SitrepUnitAttribute>();
                if (unit == null || NonQuantityUnits.Contains(unit.Unit))
                {
                    // No quantity to wrap. Still retyped when the null union
                    // applies, over whatever bare type rtcli would have emitted.
                    if (nullable || lockable)
                    {
                        if (nullable) nulled++;
                        targets.Add(new KeyValuePair<PropertyInfo, string>(
                            prop, BareTsType(type, prop) + lockedArm + (nullable ? " | null" : "")));
                    }

                    continue;
                }

                // Vec3 is a class, so `Vec3?` is the same runtime type; one
                // comparison covers the required and the optional field alike.
                if (prop.PropertyType == typeof(Vec3)) vectors++;
                // The locked arm goes before the null, so `| null` stays last
                // where styleguide-generated-null-unions reads it.
                var tsType = QuantityTsType(type, prop, unit) + lockedArm;

                if (nullable)
                {
                    // Composes with every branch above: a nullable sequence
                    // becomes Value<Unit>[] | null, a nullable Vec3 becomes
                    // Vec3Of<Unit> | null.
                    nulled++;
                    tsType += " | null";
                }

                retyped++;
                targets.Add(new KeyValuePair<PropertyInfo, string>(prop, tsType));
            }

            if (targets.Count == 0)
            {
                continue;
            }

            builder.ExportAsInterfaces(
                new[] { type },
                c =>
                {
                    foreach (var target in targets)
                    {
                        // One call per property: WithProperties applies ONE
                        // configuration to every property it is given, and each
                        // of these needs its own type argument.
                        c.WithProperties(new[] { target.Key }, p => p.Type(target.Value));
                    }
                });
        }

        Console.WriteLine(
            "codegen (unit types) -> " + retyped + " properties carry their unit (" +
            vectors + " as Vec3Of<...>)");
        Console.WriteLine(
            "codegen (null unions) -> " + nulled + " nullable properties can hold the null the wire sends");
    }

    private static string QuantityTsType(Type type, PropertyInfo prop, SitrepUnitAttribute unit)
    {
        var value = "Value<\"" + unit.Unit + "\">";
        if (prop.PropertyType == typeof(Vec3))
        {
            // The unit sits on the WHOLE vector, because one canonical
            // Vec3 shape is reused at sites carrying three different
            // units (its own X/Y/Z are annotated NotApplicable for
            // exactly that reason). Vec3Of<Unit> carries the per-use-site
            // unit down to the leaves, which is the same propagation
            // EmitUnitMap does below, expressed as a type.
            return "Vec3Of<\"" + unit.Unit + "\">";
        }
        if (IsNumeric(prop.PropertyType)) return value;
        if (IsNumeric(UnitDescriptor.NumericSequenceElement(prop.PropertyType)))
        {
            // A sequence of same-unit readings (a terrain profile, a
            // per-stage delta-v list). The unit belongs to each ELEMENT,
            // so it lands inside the array rather than on it.
            return value + "[]";
        }
        if (IsNumeric(UnitDescriptor.DictionaryValueType(prop.PropertyType)))
        {
            // A name-keyed map of same-unit readings (a rate per resource
            // name). Same rule as the sequence above: the unit belongs to
            // each VALUE, so it lands inside the map rather than on it,
            // and the key is just a name.
            return "{ [key: string]: " + value + " }";
        }

        throw new InvalidOperationException(
            "[SitrepUnit(\"" + unit.Unit + "\")] on " + type.Name + "." + prop.Name +
            " declares a quantity, but the property is " + prop.PropertyType.Name +
            ", which has no magnitude to carry. Use a non-quantity token (text/flag/enum/id/n/a) " +
            "or make the property numeric.");
    }

    /// <summary>
    /// True when a property's emitted TypeScript must be able to hold an
    /// explicit <c>null</c>, rather than only the <c>?</c> that says "absent".
    ///
    /// <para><b>On this wire the two are the same event and the key is kept.</b>
    /// <c>JsonWriter.AppendObject</c> walks every pair of a payload dictionary
    /// and calls <c>AppendValue</c> unconditionally, and <c>AppendValue</c>'s
    /// <c>case null:</c> writes the four bytes <c>null</c>. So a reading nobody
    /// could take arrives as <c>"key":null</c>, and a type that says
    /// <c>T | undefined</c> makes the correct guard (<c>=== null</c>) a compile
    /// error while the substitution (<c>?? false</c>) compiles clean.</para>
    ///
    /// <para>A nullable reference type is the same question with the same
    /// answer. <c>JsonWriter</c> never consults a C# nullable annotation, so a
    /// <c>string?</c>, a <c>T[]?</c> or a POCO reaches a client as
    /// <c>"key":null</c> exactly as a <c>double?</c> does, and a generated type
    /// that spells the union for one and not the other implies the
    /// difference is meaningful when there is none.</para>
    ///
    /// <para><see cref="SitrepOmittedWhenNullAttribute"/> opts a property back
    /// out, for the few whose key a flattener leaves out entirely. The marker is
    /// the only thing that excludes one: nothing about a property's type says
    /// whether its flattener writes the key.</para>
    /// </summary>
    private static bool NullUnionApplies(PropertyInfo prop)
    {
        if (prop.GetCustomAttribute<SitrepOmittedWhenNullAttribute>() != null)
        {
            return false;
        }

        return Nullable.GetUnderlyingType(prop.PropertyType) != null
            || IsNullableReference(prop);
    }

    /// <summary>
    /// True when a property is declared as a nullable reference type
    /// (<c>string?</c> rather than <c>string</c>) under <c>#nullable enable</c>.
    ///
    /// <para>Read out of the compiler's own metadata rather than from
    /// <c>NullabilityInfoContext</c>, which needs net6.0 while every contract
    /// assembly is netstandard2.0. Roslyn encodes the annotation as a
    /// <c>NullableAttribute</c> whose first flag is 1 for "not null" and 2 for
    /// "nullable", and leaves the attribute off entirely when a
    /// <c>NullableContextAttribute</c> on an enclosing scope already says the
    /// same thing, so both have to be consulted. Both are compiler-synthesised
    /// and internal to the assembly that carries them, which is why they are
    /// matched by full name rather than referenced.</para>
    /// </summary>
    private static bool IsNullableReference(PropertyInfo prop)
    {
        if (prop.PropertyType.IsValueType)
        {
            return false;
        }

        foreach (var attribute in prop.CustomAttributes)
        {
            if (attribute.AttributeType.FullName != NullableAttributeName)
            {
                continue;
            }

            return FirstNullableFlag(attribute) == NullableAnnotated;
        }

        // No attribute on the property means the enclosing context decides.
        // Nested types carry their own, so the walk goes outwards before it
        // reaches the module.
        for (var scope = prop.DeclaringType; scope != null; scope = scope.DeclaringType)
        {
            foreach (var attribute in scope.GetTypeInfo().CustomAttributes)
            {
                if (attribute.AttributeType.FullName == NullableContextAttributeName)
                {
                    return (byte)attribute.ConstructorArguments[0].Value! == NullableAnnotated;
                }
            }
        }

        return false;
    }

    private const string NullableAttributeName = "System.Runtime.CompilerServices.NullableAttribute";

    private const string NullableContextAttributeName =
        "System.Runtime.CompilerServices.NullableContextAttribute";

    /// <summary>The flag byte Roslyn writes for an annotated (nullable)
    /// reference type.</summary>
    private const byte NullableAnnotated = 2;

    /// <summary>
    /// The flag describing the outermost type of a <c>NullableAttribute</c>'s
    /// subject. The attribute takes either a single byte or, for a generic or
    /// array type whose arguments carry their own annotations, the flattened
    /// array of them with the outermost first.
    /// </summary>
    private static byte FirstNullableFlag(CustomAttributeData attribute)
    {
        var argument = attribute.ConstructorArguments[0];
        if (argument.Value is byte single)
        {
            return single;
        }

        var flags = (IReadOnlyList<CustomAttributeTypedArgument>)argument.Value!;
        return flags.Count == 0 ? (byte)0 : (byte)flags[0].Value!;
    }

    /// <summary>
    /// The TypeScript rtcli would emit for a nullable property that carries no
    /// quantity token, so the <c>| null</c> can be appended to it.
    ///
    /// <para>Reinforced.Typings resolves the type itself and offers no way to
    /// ask what it decided, so this mirrors the cases a nullable property can
    /// actually be in these contracts and throws on anything else. An
    /// unmirrored case would otherwise emit a type that does not compile, or
    /// worse, one that does and is wrong.</para>
    /// </summary>
    private static string BareTsType(Type declaringType, PropertyInfo prop)
    {
        var underlying = Nullable.GetUnderlyingType(prop.PropertyType);
        if (underlying == null)
        {
            return BareReferenceTsType(declaringType, prop.PropertyType, declaringType.Name + "." + prop.Name);
        }

        if (underlying == typeof(bool))
        {
            return "boolean";
        }

        if (underlying.IsEnum)
        {
            // An enum declared in the assembly being exported is emitted into
            // the same file under its plain C# name (nothing in any RtConfig
            // overrides an enum's name), so the name resolves. An enum declared
            // ELSEWHERE is not emitted into this file at all and rtcli falls
            // back to its ordinal, which is why an Uplink slice reading one of
            // core's enums gets `number`: naming it here would emit an
            // identifier the generated file never declares.
            return underlying.Assembly == declaringType.Assembly ? underlying.Name : "number";
        }

        if (IsNumeric(underlying))
        {
            return "number";
        }

        throw new InvalidOperationException(
            declaringType.Name + "." + prop.Name + " is a nullable " + underlying.Name +
            ", which this pass has no TypeScript spelling for. Add the case to " +
            nameof(BareTsType) + " rather than letting the property emit without its null.");
    }

    /// <summary>
    /// The TypeScript rtcli emits for a reference type, resolved recursively so
    /// an element or a map value is spelled the same way the property is.
    ///
    /// <para>A type declared in the assembly being exported is emitted into the
    /// same file under its own name, so the name resolves. One declared
    /// elsewhere is not, and naming it would emit an identifier the generated
    /// file never declares, which is the same rule the enum case above follows
    /// and the same reason it falls back.</para>
    /// </summary>
    private static string BareReferenceTsType(Type declaringType, Type type, string site)
    {
        if (type == typeof(string))
        {
            return "string";
        }

        if (type == typeof(object))
        {
            // The untyped leaf of a provider's own value tree. rtcli spells an
            // unconstrained object `any`, and there is nothing more specific to
            // say: core never learns the shape.
            return "any";
        }

        if (type.IsGenericParameter)
        {
            // CommandResult<T>.Payload, where the union has to land on the type
            // ARGUMENT the interface declares.
            return type.Name;
        }

        if (type.IsArray)
        {
            return BareReferenceElementTsType(declaringType, type.GetElementType()!, site) + "[]";
        }

        var element = UnitDescriptor.NumericSequenceElement(type);
        if (element != null)
        {
            return BareReferenceElementTsType(declaringType, element, site) + "[]";
        }

        var dictionaryValue = UnitDescriptor.DictionaryValueType(type);
        if (dictionaryValue != null)
        {
            return "{ [key: string]: " + BareReferenceElementTsType(declaringType, dictionaryValue, site) + " }";
        }

        if (!type.IsGenericType && type.GetTypeInfo().Assembly == declaringType.GetTypeInfo().Assembly)
        {
            return type.Name;
        }

        throw new InvalidOperationException(
            site + " is a nullable " + type.Name + " declared outside " +
            declaringType.GetTypeInfo().Assembly.GetName().Name +
            ", which this pass has no TypeScript spelling for. Add the case to " +
            nameof(BareReferenceTsType) + " rather than letting the property emit without its null.");
    }

    /// <summary>
    /// The spelling for a type reached through a sequence or a map, where the
    /// value-type cases have no <c>Nullable&lt;T&gt;</c> wrapper to look
    /// through and so cannot go via <see cref="BareTsType"/>.
    /// </summary>
    private static string BareReferenceElementTsType(Type declaringType, Type type, string site)
    {
        if (type == typeof(bool))
        {
            return "boolean";
        }

        if (IsNumeric(type) || type.IsEnum)
        {
            // An enum element resolves to its ordinal for the same reason the
            // scalar enum case falls back to `number` outside its own assembly:
            // rtcli emits an ordinal unless the enum is exported into this file.
            return type.IsEnum && type.GetTypeInfo().Assembly == declaringType.GetTypeInfo().Assembly
                ? type.Name
                : "number";
        }

        return BareReferenceTsType(declaringType, type, site);
    }

    /// <summary>
    /// Retypes every <see cref="ProviderExtensionBagAttribute"/>-marked property
    /// from the default dictionary emission to the named, deliberately opaque
    /// <c>ProviderExtensions</c> type the SDK hand-writes.
    ///
    /// <para>The same <c>PropertyExportBuilder.Type(string)</c> mechanism
    /// <see cref="ApplyUnitValueTypes"/> uses, for the same reason: rtcli has no
    /// notion of a TS type chosen from an attribute, and a raw name is all this
    /// needs.</para>
    ///
    /// <para><b>This is what makes the bag one line per payload.</b> Adding the
    /// bag to a future elected payload is the attribute on
    /// the property; nothing here, in the SDK, or in the client runtime is
    /// edited again. That permanence is the contract, the same one the open
    /// <c>SitrepUnit</c> union keeps for unit tokens.</para>
    ///
    /// <para>Public and assembly-agnostic for the same reason <see
    /// cref="ApplyUnitValueTypes"/> is: an Uplink that puts a bag on a payload
    /// of its own calls this from its own <c>Configure</c> with its own types
    /// and its own import path, and gets the identical emission.</para>
    /// </summary>
    /// <param name="builder">The Reinforced.Typings configuration being built.</param>
    /// <param name="exportedTypes">The types this pass scans for a bag, from any assembly.</param>
    /// <param name="extensionsImportFrom">
    /// Where the emitted file should import <c>ProviderExtensions</c> from.
    /// Defaults to the first party's own layout; an Uplink passes the path that
    /// reaches the SDK from its generated file.
    /// </param>
    public static void ApplyProviderExtensionTypes(
        ConfigurationBuilder builder,
        IEnumerable<Type> exportedTypes,
        string extensionsImportFrom = ProviderExtensions.DefaultTsImportFrom)
    {
        var bags = 0;
        foreach (var type in exportedTypes)
        {
            var targets = type
                .GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
                .Where(p => p.GetCustomAttribute<ProviderExtensionBagAttribute>() != null)
                .ToArray();
            if (targets.Length == 0)
            {
                continue;
            }

            bags += targets.Length;
            builder.ExportAsInterfaces(
                new[] { type },
                c => c.WithProperties(targets, p => p.Type(ProviderExtensions.TsTypeName)));
        }

        if (bags == 0)
        {
            // No import when nothing uses it: an unused import in a generated file
            // is a lint failure in the consuming package, and an Uplink with no bag
            // should not gain a dependency on the SDK's extensions module.
            return;
        }

        builder.AddImport("{ " + ProviderExtensions.TsTypeName + " }", extensionsImportFrom);
        Console.WriteLine(
            "codegen (provider extensions) -> " + bags + " extension bags typed as " +
            ProviderExtensions.TsTypeName);
    }

    /// <summary> True for a CLR numeric type, looking through
    /// <c>Nullable&lt;T&gt;</c> so an optional quantity counts. Null (no
    /// sequence element) is false. Enums are excluded despite their numeric
    /// underlying type: a closed set of named states is not a magnitude, and
    /// the contract declares those with <see cref="Units.Enumeration"/> anyway.
    /// </summary>
    private static bool IsNumeric(Type? type)
    {
        if (type == null)
        {
            return false;
        }

        var t = Nullable.GetUnderlyingType(type) ?? type;
        if (t.IsEnum)
        {
            return false;
        }

        switch (Type.GetTypeCode(t))
        {
            case TypeCode.Byte:
            case TypeCode.SByte:
            case TypeCode.Int16:
            case TypeCode.UInt16:
            case TypeCode.Int32:
            case TypeCode.UInt32:
            case TypeCode.Int64:
            case TypeCode.UInt64:
            case TypeCode.Single:
            case TypeCode.Double:
            case TypeCode.Decimal:
                return true;
            default:
                return false;
        }
    }

    /// <summary>
    /// The names a <c>Reading</c>'s own currency members occupy, in the TS
    /// spelling codegen emits. Mirrors <c>ReservedReadingKey</c> in
    /// <c>mod/sitrep-sdk/src/reading.ts</c>; the two lists are short, stable and
    /// in different languages, so a test holds them in step rather than one
    /// generating the other.
    /// </summary>
    internal static readonly string[] ReservedReadingKeys =
    {
        "state",
        "value",
        "atUt",
        "asOfUt",
        "grade",
        "reckoning",
    };

    /// <summary>
    /// Core's excused reserved-name collisions, as <c>"&lt;topic&gt;.&lt;field&gt;"</c>. SHRINK-ONLY: a new one
    /// fails codegen, and an entry that has stopped colliding fails codegen too,
    /// so the list cannot outlive what it excuses.
    ///
    /// <para>No rename is free. A renamed member on a wire-visible type is
    /// breaking by definition (see <see cref="ContractVersion"/>), so clearing
    /// one costs a Major and a frozen shape. An entry is listed rather than
    /// quietly tolerated so the bill is visible.</para>
    ///
    /// <para>An uplink slice's own collisions are not listed here. It passes
    /// them to <see cref="EmitTopicMap"/> from its own <c>Configure</c>, so the
    /// excuse sits beside the field it excuses and core's contract does not
    /// learn the topic ids of slices it must not know about.</para>
    /// </summary>
    internal static readonly string[] ReservedFieldNameDebt =
    {
        // The element's alarm state is unreachable as a field reading; its third value, Unreachable, is about the craft, so a rename belongs with the alarm roster.
        "alarm.activeList.state",
    };

    /// <summary>
    /// Refuses a payload field spelled like a <c>Reading</c> currency member.
    ///
    /// <para><b>Why codegen and not the type system.</b> A topic reading is
    /// <c>TopicCurrency&lt;P&gt; &amp; TopicFields&lt;P&gt;</c>, so a field named
    /// <c>state</c> lands on the same property as the currency's own discriminant
    /// and the intersection collapses to <c>never</c>. The SDK dodges that with
    /// <c>Exclude&lt;keyof P, ReservedReadingKey&gt;</c>, which is silent: the
    /// field is simply not on the field-property surface, with no field reading
    /// and no explanation for the author who went looking for one. Here the
    /// collision has a name, a file and a line, at the moment someone writes it.
    /// </para>
    ///
    /// <para><b>An array topic's element fields are checked the same way.</b>
    /// <c>TopicFields</c> indexes an array payload, so each element is a
    /// <c>FieldReading</c> whose own fields exclude the reserved names, and an
    /// element field named <c>state</c> is as unreachable as a top-level one.
    /// </para>
    ///
    /// <para>Scoped to one assembly, like everything else reflective here, so
    /// each slice's codegen leg checks its own topics. That is also why the
    /// shrink half only judges a debt entry whose topic this assembly declares:
    /// core's run cannot see an Uplink's topic and must not read its own
    /// blindness as an entry to drop.</para>
    /// </summary>
    internal static void CheckReservedFieldNames(Assembly assembly, string[] sliceDebt = null)
    {
        var reserved = new HashSet<string>(ReservedReadingKeys, StringComparer.Ordinal);
        var excused = new HashSet<string>(ReservedFieldNameDebt, StringComparer.Ordinal);
        foreach (var entry in sliceDebt ?? Array.Empty<string>())
        {
            excused.Add(entry);
        }

        var collisions = new List<string>();
        var declaredTopics = new HashSet<string>(StringComparer.Ordinal);
        foreach (var type in assembly.GetTypes())
        {
            var attr = type.GetCustomAttribute<SitrepTopicAttribute>();
            if (attr == null)
            {
                continue;
            }

            declaredTopics.Add(attr.TopicId);
            foreach (var prop in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                var field = UnitDescriptor.CamelCase(prop.Name);
                if (reserved.Contains(field))
                {
                    collisions.Add(attr.TopicId + "." + field);
                }
            }
        }

        collisions.Sort(StringComparer.Ordinal);
        var offending = collisions.Where(c => !excused.Contains(c)).ToList();
        if (offending.Count > 0)
        {
            throw new InvalidOperationException(
                "✖ codegen: a payload field may not be spelled like a Reading currency member, and these are:\n  " +
                string.Join("\n  ", offending) +
                "\n\nA topic reading is TopicCurrency<P> & TopicFields<P>, so a field named " +
                string.Join(", ", ReservedReadingKeys) +
                " lands on the currency's own member and the intersection collapses to `never`. " +
                "The field cannot be reached as a field reading at all. Rename the property in the " +
                "contract; an array topic's element fields are held to the same rule.");
        }

        var stale = excused
            .Where(entry => declaredTopics.Contains(entry.Substring(0, entry.LastIndexOf('.'))))
            .Where(entry => !collisions.Contains(entry))
            .OrderBy(entry => entry, StringComparer.Ordinal)
            .ToList();
        if (stale.Count > 0)
        {
            throw new InvalidOperationException(
                "✖ codegen: ReservedFieldNameDebt excuses a collision that no longer exists:\n  " +
                string.Join("\n  ", stale) +
                "\n\nThe list is shrink-only. Delete the entry in the same commit as the rename that " +
                "cleared it, or the next collision spelled that way is excused by a line nobody read.");
        }
    }

    /// <summary> Writes the generated Topic -> payload map
    /// (<c>GeneratedTopicPayloadMap</c> + <c>GENERATED_TOPIC_IDS</c>) consumed
    /// by <c>mod/sitrep-sdk/src/topics.ts</c>. Each <c>[SitrepTopic]</c>-tagged
    /// contract type contributes one entry: the attribute's <c>TopicId</c> is
    /// the key and the type's generated interface name is the value (with
    /// <c>[]</c> appended for the <c>IsArray</c> channels, whose wire payload
    /// is a bare JSON array of the tagged element type). Every referenced
    /// interface is emitted into <c>./contract.ts</c> by the registrations
    /// above, so the map's imports always resolve.
    ///
    /// <para><c>GENERATED_COLLECTION_TOPIC_IDS</c> lists the <c>IsArray</c>
    /// channels again as runtime data, for a client that has to know a Topic's
    /// payload is a collection before any sample of it arrives.</para>
    ///
    /// <para>It also runs <see cref="CheckReservedFieldNames"/>, because this is
    /// the one leg every assembly that declares a Topic already goes through.
    /// </para>
    /// </summary>
    /// <param name="outPath">Where to write the generated map.</param>
    /// <param name="assembly">
    /// Which assembly to reflect over. Defaults to this one (first-party
    /// core). An Uplink's own <c>Configure</c> passes
    /// its own contract assembly and gets its own topic map, written into
    /// its own generated directory, never into <c>sitrep-sdk</c>: same
    /// per-assembly opt-in <see cref="ApplyUnitValueTypes"/> already
    /// established.
    /// </param>
    /// <param name="reservedFieldDebt">
    /// This slice's own entries for <see cref="CheckReservedFieldNames"/>, as
    /// <c>"&lt;topic&gt;.&lt;field&gt;"</c>. A slice declares its own rather
    /// than core listing every slice's, so the excuse sits beside the field and
    /// core never names an Uplink's topic. Shrink-only the same way core's is:
    /// an entry that has stopped colliding fails this leg.
    /// </param>
    /// <param name="documentationPath">
    /// The compiler's XML documentation file. When given, each row carries the
    /// first sentence of its payload type's summary, and its <c>deprecated</c>
    /// note when it has one. A payload type with neither leaves its row bare.
    /// The deprecated Topics and their notes are also written beside the map, as
    /// <c>deprecated-topics.json</c>, which is absent when there are none.
    /// </param>
    public static void EmitTopicMap(
        string outPath,
        Assembly assembly = null,
        string[] reservedFieldDebt = null,
        string documentationPath = null)
    {
        var docs = ReadFieldSummaries(documentationPath);
        var descriptions = new Dictionary<string, string>(StringComparer.Ordinal);
        var notes = ReadDeprecationNotes(documentationPath);
        var deprecated = new SortedDictionary<string, string>(StringComparer.Ordinal);
        CheckReservedFieldNames(assembly ?? typeof(RtConfig).Assembly, reservedFieldDebt);

        var entries = new List<KeyValuePair<string, string>>();
        var typeNames = new SortedSet<string>(StringComparer.Ordinal);
        var collectionTopics = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var type in (assembly ?? typeof(RtConfig).Assembly).GetTypes())
        {
            var attr = type.GetCustomAttribute<SitrepTopicAttribute>();
            if (attr == null)
            {
                continue;
            }

            entries.Add(new KeyValuePair<string, string>(
                attr.TopicId,
                type.Name + (attr.IsArray ? "[]" : "")));
            var description = FirstSentence(docs, type);
            if (description != null) descriptions[attr.TopicId] = description;
            if (notes.TryGetValue("T:" + type.FullName, out var note)) deprecated[attr.TopicId] = note;
            typeNames.Add(type.Name);
            if (attr.IsArray)
            {
                collectionTopics.Add(attr.TopicId);
            }
        }

        entries.Sort((a, b) => string.CompareOrdinal(a.Key, b.Key));

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract topic-map codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitTopicMap, run by codegen).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepTopic]-tagged payload type in the\n");
        sb.Append("// contract assembly: the attribute's TopicId is the map key and the tagged\n");
        sb.Append("// type's generated interface (its plain C# name in ./contract.ts) is the\n");
        sb.Append("// value, with `[]` appended for the IsArray channels whose payload is a\n");
        sb.Append("// bare JSON array of the element type.\n");
        sb.Append("//\n");
        sb.Append("// THIS IS NOT A LIST OF EVERY TOPIC ON THE WIRE, and it cannot become one.\n");
        sb.Append("// A DYNAMIC namespace is registered at RUNTIME through\n");
        sb.Append("// `IUplinkHost.RegisterDynamicNamespace` and materialises its topics per\n");
        sb.Append("// subject, so no [SitrepTopic]-tagged type exists for reflection to find and\n");
        sb.Append("// nothing about it appears below: `currency.<guid>.<currency>`,\n");
        sb.Append("// `vessel.partActions.<flightId>`, and each\n");
        sb.Append("// Uplink's own. So a per-subject topic missing from this file may still be\n");
        sb.Append("// published: `trackingStation.vessel.<guid>.link` is. To enumerate the dynamic half, grep\n");
        sb.Append("// the mod for `RegisterDynamicNamespace` instead.\n\n");

        sb.Append("import type {\n");
        foreach (var name in typeNames)
        {
            sb.Append("  ").Append(name).Append(",\n");
        }
        // `./contract.js`, with the extension. Type-only and beside contract.ts in
        // the same directory, so `.js` resolves under `bundler` as well, but
        // WITHOUT it a consumer on moduleResolution node16/nodenext gets TS2835
        // and cannot typecheck generated code it did not write.
        sb.Append("} from \"./contract.js\";\n\n");

        sb.Append("export interface GeneratedTopicPayloadMap {\n");
        foreach (var entry in entries)
        {
            descriptions.TryGetValue(entry.Key, out var description);
            deprecated.TryGetValue(entry.Key, out var note);
            AppendRowDoc(sb, description, note);
            sb.Append("  \"").Append(entry.Key).Append("\": ").Append(entry.Value).Append(";\n");
        }
        sb.Append("}\n\n");

        sb.Append("export const GENERATED_TOPIC_IDS = [\n");
        foreach (var entry in entries)
        {
            sb.Append("  \"").Append(entry.Key).Append("\",\n");
        }
        sb.Append("] as const;\n\n");

        sb.Append("// The Topics whose payload is a bare JSON array of the element type, so a\n");
        sb.Append("// field path under one names a field of an element and not of the Topic.\n");
        sb.Append("// The `[]` above says the same to the type system, and a type is erased.\n");
        sb.Append("export const GENERATED_COLLECTION_TOPIC_IDS = [");
        if (collectionTopics.Count > 0)
        {
            sb.Append("\n");
            foreach (var topic in collectionTopics)
            {
                sb.Append("  \"").Append(topic).Append("\",\n");
            }
        }
        sb.Append("] as const;\n");

        File.WriteAllText(outPath, sb.ToString());
        WriteDeprecatedTopics(Path.Combine(Path.GetDirectoryName(outPath), "deprecated-topics.json"), deprecated);
        Console.WriteLine("codegen (topic-map) -> " + outPath + " (" + deprecated.Count + " deprecated)");
    }

    /// <summary>A Topic row's doc comment: one line, or several when the Topic is deprecated.</summary>
    private static void AppendRowDoc(StringBuilder sb, string? description, string? note)
    {
        if (note == null)
        {
            if (description != null) sb.Append("  /** ").Append(description).Append(" */\n");
            return;
        }
        sb.Append("  /**\n");
        if (description != null) sb.Append("   * ").Append(description).Append("\n   *\n");
        sb.Append("   * @deprecated ").Append(note.Replace("*/", "*\\/")).Append("\n   */\n");
    }

    /// <summary>Each declaration's <c>deprecated</c> note as one line, by its doc id.</summary>
    private static Dictionary<string, string> ReadDeprecationNotes(string documentationPath)
    {
        var notes = new Dictionary<string, string>(StringComparer.Ordinal);
        if (string.IsNullOrEmpty(documentationPath) || !File.Exists(documentationPath)) return notes;
        var doc = System.Xml.Linq.XDocument.Load(documentationPath);
        foreach (var member in doc.Descendants("member"))
        {
            var name = (string?)member.Attribute("name");
            var element = member.Element(RtDocText.DeprecatedElement);
            if (name == null || element == null) continue;
            var inner = string.Concat(element.Nodes().Select(n => n.ToString()));
            var lines = RtDocText.PlainLines(inner, ErrorCodeCref);
            notes[name] = string.Join(" ", lines.Where(l => l.Length > 0).Select(l => l.Trim()));
        }
        return notes;
    }

    private static void WriteDeprecatedTopics(string outPath, SortedDictionary<string, string> deprecated)
    {
        if (deprecated.Count == 0)
        {
            File.Delete(outPath);
            return;
        }
        var rows = deprecated.Select(d => "  " + JsString(d.Key) + ": " + JsString(d.Value));
        File.WriteAllText(outPath, "{\n" + string.Join(",\n", rows) + "\n}\n");
    }

    /// <summary>
    /// Writes the generated field -> unit map (<c>SitrepUnit</c>,
    /// <c>GENERATED_TYPE_UNITS</c> and <c>GENERATED_TOPIC_UNITS</c>) consumed by
    /// <c>mod/sitrep-sdk/src/units.ts</c>. Every property carrying
    /// <see cref="SitrepUnitAttribute"/> contributes one entry under its
    /// declaring type's generated interface name, keyed by the CAMEL-CASED
    /// property name so the key matches the emitted TS field exactly
    /// (<c>CamelCaseForProperties</c> above lowercases the leading character and
    /// changes nothing else, hence the same one-character transform here).
    ///
    /// <para>Two views come out of the one scan. <c>GENERATED_TYPE_UNITS</c> is
    /// keyed by interface name and covers nested payload shapes too (e.g.
    /// <see cref="ThermalHottestPart"/>), which no Topic names directly.
    /// <c>GENERATED_TOPIC_UNITS</c> is the ergonomic view for a widget, which
    /// holds a Topic id rather than a type name; for an <c>IsArray</c> Topic the
    /// entry describes the element's fields, since that is what a consumer
    /// indexes into.</para>
    ///
    /// <para>The <c>SitrepUnit</c> union is emitted from the whole
    /// <see cref="Units"/> catalog, not merely the tokens currently in use, so
    /// it is the stable vocabulary a client-side formatter can switch over
    /// exhaustively.</para>
    /// </summary>
    /// <param name="outPath">Where to write the generated map.</param>
    /// <param name="jsonOutPath">Where to write the JSON twin, or null to skip it.</param>
    /// <param name="assembly">
    /// Which assembly to reflect over. Defaults to this one. See
    /// <see cref="EmitTopicMap"/>'s matching parameter: an Uplink's own
    /// <c>Configure</c> passes its own contract assembly.
    /// <see cref="UnitDescriptor.Collect"/> already scopes catalog
    /// validation to the first-party assembly regardless of this argument
    /// (an Uplink's token is never checked against <see cref="Units"/>, it
    /// cannot add to a const-string class compiled into this one), so
    /// passing <c>validateVocabulary: true</c> unconditionally below is safe
    /// for every caller.
    /// </param>
    public static void EmitUnitMap(string outPath, string jsonOutPath = null, Assembly assembly = null)
    {
        // Collected by UnitDescriptor, not here: the mod serves this same
        // document at runtime and two reflection passes over one assembly is
        // two things to keep in step. `validateVocabulary: true` because
        // everything reflected at CODEGEN time is compiled into this
        // assembly, so a token outside the catalog is drift and should stop
        // the build. The runtime pass deliberately does not throw.
        var maps = UnitDescriptor.Collect(validateVocabulary: true, assembly: assembly);
        foreach (var type in (assembly ?? typeof(UnitDescriptor).Assembly).GetTypes())
        {
            foreach (var prop in type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
            {
                UnitDescriptor.RequireStaticIsNotReckonable(prop);
                UnitDescriptor.RequireDeterministicWhileIsSound(prop);
            }
        }
        var vocabulary = maps.Vocabulary;
        var byType = maps.ByType;
        var byTopic = maps.ByTopic;
        var shapesByType = maps.ShapesByType;
        var shapesByTopic = maps.ShapesByTopic;

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract unit-map codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitUnitMap, invoked from mod/codegen.sh).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepUnit]-tagged property in\n");
        sb.Append("// Sitrep.Contract. Keys are the camelCased field names as they appear in\n");
        sb.Append("// ./contract.ts. A field ABSENT here has no declared unit yet (the default),\n");
        sb.Append("// which is not the same as being dimensionless: dimensionless is the\n");
        sb.Append("// explicit \"1\" token.\n\n");

        sb.Append("/**\n");
        sb.Append(" * Every unit token the built-in payloads use.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export type KnownSitrepUnit =\n");
        foreach (var token in vocabulary)
        {
            sb.Append("  | \"").Append(token).Append("\"\n");
        }
        sb.Append(";\n\n");

        sb.Append("/**\n");
        sb.Append(" * A declared unit. OPEN on purpose.\n");
        sb.Append(" *\n");
        sb.Append(" * The known tokens above still autocomplete. Any other string is accepted\n");
        sb.Append(" * too, so an Uplink can declare a unit of its own.\n");
        sb.Append(" *\n");
        sb.Append(" * A consumer teaches the client what an unknown symbol MEANS by declaring it\n");
        sb.Append(" * in UnitDeclarations and calling registerUnit from @ksp-gonogo/sitrep-sdk.\n");
        sb.Append(" * Until it does, the value still renders, bare and unscaled.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export type SitrepUnit = KnownSitrepUnit | (string & {});\n\n");

        sb.Append("/**\n");
        sb.Append(" * Declared units for one payload shape, keyed by camelCased field name.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export type UnitsByField = Readonly<Record<string, SitrepUnit>>;\n\n");

        sb.Append("/**\n");
        sb.Append(" * Keyed by the generated interface name in ./contract.ts. Covers NESTED\n");
        sb.Append(" * payload shapes that no Topic names directly.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_TYPE_UNITS: Readonly<Record<string, UnitsByField>> = {\n");
        AppendMapBody(sb, byType);
        sb.Append("};\n\n");

        sb.Append("/**\n");
        sb.Append(" * Keyed by Topic id. For an array Topic the entry describes the ELEMENT's\n");
        sb.Append(" * fields, which is what a consumer indexes into.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_TOPIC_UNITS: Readonly<Record<string, UnitsByField>> = {\n");
        AppendMapBody(sb, byTopic);
        sb.Append("};\n\n");

        sb.Append("/**\n");
        sb.Append(" * The nested payload shape each complex field holds, by its interface name.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export type ShapesByField = Readonly<Record<string, string>>;\n\n");

        sb.Append("/**\n");
        sb.Append(" * Which fields hold ANOTHER payload shape, and which one.\n");
        sb.Append(" *\n");
        sb.Append(" * The unit maps above are flat: they describe one shape's own fields and\n");
        sb.Append(" * stop there. That was enough while a unit was only ever looked up, and\n");
        sb.Append(" * wrong once the runtime started WRAPPING decoded payloads, because a\n");
        sb.Append(" * nested shape's declared units were unreachable from the parent's entry.\n");
        sb.Append(" * `vessel.target.orbit.sma` is the plain case: the contract types it as\n");
        sb.Append(" * Value<\"m\">, and without this it arrived as a bare number.\n");
        sb.Append(" *\n");
        sb.Append(" * An entry names the ELEMENT type and says how many of it the field holds:\n");
        sb.Append(" * a bare name is one, a leading `*` a string-keyed DICTIONARY of them, and\n");
        sb.Append(" * a trailing `[]` a LIST of them. The element is what a consumer indexes\n");
        sb.Append(" * into either way, which is the same convention the topic unit map follows\n");
        sb.Append(" * for an array Topic.\n");
        sb.Append(" *\n");
        sb.Append(" * The plural markers are what separate a path something can SAMPLE from a\n");
        sb.Append(" * path that only names a field of an element. `contracts.active.agent` is\n");
        sb.Append(" * the second kind: `career.status.contracts.active` is an array, so no\n");
        sb.Append(" * sample reaches an `agent` under it.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_TYPE_SHAPES: Readonly<Record<string, ShapesByField>> = {\n");
        AppendMapBody(sb, shapesByType);
        sb.Append("};\n\n");

        sb.Append("/** The same, keyed by Topic id. */\n");
        sb.Append("export const GENERATED_TOPIC_SHAPES: Readonly<Record<string, ShapesByField>> = {\n");
        AppendMapBody(sb, shapesByTopic);
        sb.Append("};\n\n");

        sb.Append("/**\n");
        sb.Append(" * How each `enum` field reads as a word, keyed by camelCased field name:\n");
        sb.Append(" * the enum whose ordinal the wire carries (see GENERATED_ENUM_MEMBERS), or\n");
        sb.Append(" * null for a field whose value is already the member's name.\n");
        sb.Append(" */\n");
        sb.Append("export type EnumsByField = Readonly<Record<string, string | null>>;\n\n");

        sb.Append("/** Keyed by the generated interface name in ./contract.ts. */\n");
        sb.Append("export const GENERATED_TYPE_ENUMS: Readonly<Record<string, EnumsByField>> = {\n");
        AppendEnumFieldsBody(sb, maps.EnumsByType);
        sb.Append("};\n\n");

        sb.Append("/** The same, keyed by Topic id. */\n");
        sb.Append("export const GENERATED_TOPIC_ENUMS: Readonly<Record<string, EnumsByField>> = {\n");
        AppendEnumFieldsBody(sb, maps.EnumsByTopic);
        sb.Append("};\n\n");

        sb.Append("/**\n");
        sb.Append(" * The fields each shape declares [SitrepStatic]: a fact about its subject\n");
        sb.Append(" * that does not change with time, so it cannot become stale. Keyed by the\n");
        sb.Append(" * generated interface name in ./contract.ts. A field absent here is live.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_TYPE_STATICS: Readonly<Record<string, readonly string[]>> = {\n");
        AppendStaticBody(sb, maps.StaticByType);
        sb.Append("};\n\n");

        sb.Append("/** The same, keyed by Topic id. */\n");
        sb.Append("export const GENERATED_TOPIC_STATICS: Readonly<Record<string, readonly string[]>> = {\n");
        AppendStaticBody(sb, maps.StaticByTopic);
        sb.Append("};\n\n");

        sb.Append("/**\n");
        sb.Append(" * The fields each shape declares [SitrepDeterministicWhile], each against the\n");
        sb.Append(" * sibling horizon that gates it: every quantity under the field is exact at\n");
        sb.Append(" * any instant while that horizon is Unbounded and Analytic, and stamped so as\n");
        sb.Append(" * it is decoded. Keyed by the generated interface name in ./contract.ts.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Units and values\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_TYPE_DETERMINISTIC_WHILE: Readonly<Record<string, Readonly<Record<string, string>>>> = {\n");
        AppendMapBody(sb, maps.DeterministicWhileByType);
        sb.Append("};\n\n");

        sb.Append("/** Each enum an `enum` field names, as its wire value to member name. */\n");
        sb.Append("export const GENERATED_ENUM_MEMBERS: Readonly<Record<string, Readonly<Record<number, string>>>> = {\n");
        foreach (var e in maps.EnumMembers)
        {
            sb.Append("  \"").Append(e.Key).Append("\": {\n");
            foreach (var member in e.Value)
            {
                var value = member.Key < 0 ? "\"" + member.Key + "\"" : member.Key.ToString(System.Globalization.CultureInfo.InvariantCulture);
                sb.Append("    ").Append(value).Append(": \"").Append(member.Value).Append("\",\n");
            }
            sb.Append("  },\n");
        }
        sb.Append("};\n\n");

        AppendContractTags(sb, assembly ?? typeof(UnitDescriptor).Assembly);

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (unit-map) -> " + outPath);

        if (!string.IsNullOrEmpty(jsonOutPath))
        {
            File.WriteAllText(jsonOutPath, UnitDescriptor.ToJson(maps));
            Console.WriteLine("codegen (unit-descriptor) -> " + jsonOutPath);
        }
    }

    /// <summary>
    /// The assembly's value tags as the one table its client registers under its
    /// own id: each value's declared sample kind and entry key, keyed by Topic then
    /// path, and every value a declared model carries forward. Only what the
    /// source declares is written; what a client infers from a unit or from the
    /// channel's own kind is worked out where it is read.
    /// </summary>
    private static void AppendContractTags(StringBuilder sb, Assembly assembly)
    {
        var walked = ValueTagWalk.Walk(UnitDescriptor.LoadableTypes(assembly));
        var byTopic = new SortedDictionary<string, SortedDictionary<string, string>>(StringComparer.Ordinal);
        foreach (var value in walked)
        {
            var tags = new List<string>();
            var kind = value.Property.GetCustomAttribute<SitrepSampleKindAttribute>(false);
            if (kind != null)
            {
                tags.Add("kind: \"" + ValueTagWalk.WireName(kind.Kind) + "\"");
            }

            if (value.Property.GetCustomAttribute<SitrepEntryKeyAttribute>(false) != null)
            {
                tags.Add("entryKey: true");
            }

            var displayName = value.Property.GetCustomAttribute<SitrepDisplayNameAttribute>(false);
            if (displayName != null)
            {
                tags.Add("displayName: " + UnitDescriptor.JsonString(displayName.Name));
            }

            if (tags.Count == 0)
            {
                continue;
            }

            if (!byTopic.TryGetValue(value.Topic, out var paths))
            {
                paths = new SortedDictionary<string, string>(StringComparer.Ordinal);
                byTopic[value.Topic] = paths;
            }

            paths[value.Path] = "{ " + string.Join(", ", tags) + " }";
        }

        var names = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var type in UnitDescriptor.LoadableTypes(assembly))
        {
            var topic = type.GetCustomAttribute<SitrepTopicAttribute>(false);
            if (topic?.DisplayName != null)
            {
                names[topic.TopicId] = topic.DisplayName;
            }
        }

        sb.Append("/**\n");
        sb.Append(" * The value tags this contract declares, registered by its client under its\n");
        sb.Append(" * own id: `topics` holds each value's declared sample kind, entry key and\n");
        sb.Append(" * display name by Topic and path (`*` crosses a list or dictionary), `names`\n");
        sb.Append(" * each Topic's display name, and `reckonable` every value a declared model\n");
        sb.Append(" * carries forward, with the inputs it needs.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_CONTRACT_TAGS = {\n");
        sb.Append("  topics: {\n");
        foreach (var topic in byTopic)
        {
            sb.Append("    \"").Append(topic.Key).Append("\": {\n");
            foreach (var path in topic.Value)
            {
                sb.Append("      \"").Append(path.Key).Append("\": ").Append(path.Value).Append(",\n");
            }
            sb.Append("    },\n");
        }
        sb.Append("  },\n");
        sb.Append("  names: {\n");
        foreach (var name in names)
        {
            sb.Append("    \"").Append(name.Key).Append("\": ").Append(UnitDescriptor.JsonString(name.Value)).Append(",\n");
        }
        sb.Append("  },\n");
        sb.Append("  reckonable: [\n");
        foreach (var r in ValueTagWalk.ReckonableRows(assembly, walked))
        {
            sb.Append("    { topic: \"").Append(r.Topic)
                .Append("\", field: \"").Append(r.Field)
                .Append("\", basis: \"").Append(r.Basis)
                .Append(r.Stepped ? "\", carried: \"stepped" : "")
                .Append("\", inputs: [");
            for (var i = 0; i < r.Inputs.Count; i++)
            {
                sb.Append(i == 0 ? " " : ", ")
                    .Append("{ topic: \"").Append(r.Inputs[i].Topic)
                    .Append("\", path: \"").Append(r.Inputs[i].Path)
                    .Append("\" }");
            }
            sb.Append(r.Inputs.Count == 0 ? "] },\n" : " ] },\n");
        }
        sb.Append("  ],\n");
        sb.Append("} as const;\n");
    }

    private static void AppendStaticBody(
        StringBuilder sb,
        SortedDictionary<string, SortedSet<string>> map)
    {
        foreach (var outer in map)
        {
            sb.Append("  \"").Append(outer.Key).Append("\": [");
            var first = true;
            foreach (var field in outer.Value)
            {
                sb.Append(first ? "" : ", ").Append('"').Append(field).Append('"');
                first = false;
            }
            sb.Append("],\n");
        }
    }

    private static void AppendEnumFieldsBody(
        StringBuilder sb,
        SortedDictionary<string, SortedDictionary<string, string>> map)
    {
        foreach (var outer in map)
        {
            sb.Append("  \"").Append(outer.Key).Append("\": {\n");
            foreach (var inner in outer.Value)
            {
                var key = IsIdentifierKey(inner.Key) ? inner.Key : "\"" + inner.Key + "\"";
                var value = inner.Value == null ? "null" : "\"" + inner.Value + "\"";
                sb.Append("    ").Append(key).Append(": ").Append(value).Append(",\n");
            }
            sb.Append("  },\n");
        }
    }

    private static void AppendMapBody(
        StringBuilder sb,
        SortedDictionary<string, SortedDictionary<string, string>> map)
    {
        foreach (var outer in map)
        {
            sb.Append("  \"").Append(outer.Key).Append("\": {\n");
            foreach (var inner in outer.Value)
            {
                // A Vec3 field propagates onto dotted leaf keys (position.x),
                // which are not valid bare object keys in TypeScript; quote
                // anything that is not a plain identifier. Existing scalar keys
                // are all identifiers, so this leaves them untouched.
                var key = IsIdentifierKey(inner.Key) ? inner.Key : "\"" + inner.Key + "\"";
                sb.Append("    ").Append(key).Append(": \"").Append(inner.Value).Append("\",\n");
            }
            sb.Append("  },\n");
        }
    }

    /// <summary>
    /// True when <paramref name="key"/> is a plain JS/TS identifier and so can
    /// be an unquoted object key. A propagated Vec3 leaf (<c>position.x</c>)
    /// carries a dot and is not, so it gets quoted.
    /// </summary>
    private static bool IsIdentifierKey(string key)
    {
        if (key.Length == 0)
        {
            return false;
        }

        var first = key[0];
        if (!char.IsLetter(first) && first != '_' && first != '$')
        {
            return false;
        }

        for (var i = 1; i < key.Length; i++)
        {
            var c = key[i];
            if (!char.IsLetterOrDigit(c) && c != '_' && c != '$')
            {
                return false;
            }
        }

        return true;
    }

    /// <summary> Writes the generated control-channel map
    /// (<c>GeneratedControlChannel</c> + <c>GENERATED_CONTROL_CHANNELS</c> +
    /// <c>GeneratedControlChannelId</c>) consumed by
    /// <c>mod/sitrep-sdk/src/control-channels.ts</c>. Each <see
    /// cref="SitrepControlChannelAttribute"/>-tagged read property contributes
    /// one row: the owning type's <see cref="SitrepTopicAttribute"/> is the
    /// read topic (throws if the owning type has none, enforcing that the read
    /// half is a real Topic field), the camelCased property name is the read
    /// field, and the attribute carries the paired write command + its args
    /// type + the camelCased value field. Read and write stay two wire keys;
    /// the SDK wraps them into one handle.
    /// </summary>
    private static void EmitChannelMap(string outPath)
    {
        var rows = new List<(string Id, string ReadTopic, string ReadField, string WriteCommand, string ArgsType, string ValueField)>();
        foreach (var type in typeof(RtConfig).Assembly.GetTypes())
        {
            var topic = type.GetCustomAttribute<SitrepTopicAttribute>();
            foreach (var prop in type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
            {
                var attr = prop.GetCustomAttribute<SitrepControlChannelAttribute>();
                if (attr == null)
                {
                    continue;
                }

                if (topic == null)
                {
                    throw new InvalidOperationException(
                        "[SitrepControlChannel] on " + type.Name + "." + prop.Name +
                        " requires its owning type to carry [SitrepTopic]: the read half must be a real Topic field.");
                }

                rows.Add((
                    attr.ChannelId,
                    topic.TopicId,
                    UnitDescriptor.CamelCase(prop.Name),
                    attr.WriteCommand,
                    attr.Args.Name,
                    UnitDescriptor.CamelCase(attr.ValueField)));
            }
        }

        rows.Sort((a, b) => string.CompareOrdinal(a.Id, b.Id));

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract control-channel codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitChannelMap, invoked from mod/codegen.sh).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepControlChannel]-tagged read property\n");
        sb.Append("// in Sitrep.Contract: the property's owning [SitrepTopic] is the read topic, the\n");
        sb.Append("// camelCased property name is the read field, and the attribute carries the\n");
        sb.Append("// paired write command + its typed args + the camelCased value field. Read and\n");
        sb.Append("// write stay two wire keys; the SDK unifies them into one handle (see\n");
        sb.Append("// ../control-channels.ts).\n\n");

        sb.Append("export interface GeneratedControlChannel {\n");
        sb.Append("  readonly id: string;\n");
        sb.Append("  readonly readTopic: string;\n");
        sb.Append("  readonly readField: string;\n");
        sb.Append("  readonly writeCommand: string;\n");
        sb.Append("  readonly argsType: string;\n");
        sb.Append("  readonly valueField: string;\n");
        sb.Append("}\n\n");

        sb.Append("export const GENERATED_CONTROL_CHANNELS = [\n");
        foreach (var r in rows)
        {
            sb.Append("  { id: \"").Append(r.Id)
                .Append("\", readTopic: \"").Append(r.ReadTopic)
                .Append("\", readField: \"").Append(r.ReadField)
                .Append("\", writeCommand: \"").Append(r.WriteCommand)
                .Append("\", argsType: \"").Append(r.ArgsType)
                .Append("\", valueField: \"").Append(r.ValueField)
                .Append("\" },\n");
        }
        sb.Append("] as const satisfies readonly GeneratedControlChannel[];\n\n");

        sb.Append("/**\n * The id of one control channel: a control set with a command and read back from a Topic.\n *\n * @category Commands\n */\n");
        sb.Append("export type GeneratedControlChannelId =\n");
        sb.Append("  (typeof GENERATED_CONTROL_CHANNELS)[number][\"id\"];\n");

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (control-channel-map) -> " + outPath);
    }

    /// <summary>
    /// Writes the type layer of the reckonable-value map consumed by
    /// <c>mod/sitrep-sdk/src/reckonability.ts</c>: the <c>GeneratedReckoningBasis</c>
    /// vocabulary, the row and input shapes, and <c>GENERATED_RECKONABLE_FIELDS</c>,
    /// the top-level fields of each object Topic a declared model moves.
    /// <c>ReckonableReading&lt;T, K&gt;</c> takes a key union, and rtcli cannot emit a
    /// type alias at all.
    ///
    /// <para>The rows themselves reach the client with every other value tag, in
    /// <c>GENERATED_CONTRACT_TAGS</c> (see <see cref="EmitUnitMap"/>), which is what
    /// lets an Uplink's marks reach it the same way core's do.</para>
    /// </summary>
    private static void EmitReckonability(string outPath)
    {
        var bases = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var field in typeof(ReckoningBases).GetFields(BindingFlags.Public | BindingFlags.Static))
        {
            if (field.IsLiteral && field.FieldType == typeof(string))
            {
                bases.Add((string)field.GetRawConstantValue());
            }
        }

        var assembly = typeof(RtConfig).Assembly;
        var rows = ValueTagWalk.ReckonableRows(assembly, ValueTagWalk.Walk(UnitDescriptor.LoadableTypes(assembly)));

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract reckonability codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitReckonability, invoked from mod/codegen.sh).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepReckonable]-tagged property in\n");
        sb.Append("// Sitrep.Contract: the property's owning [SitrepTopic] is the topic, the\n");
        sb.Append("// camelCased property name is the field, and each declared input is split\n");
        sb.Append("// into the topic it names (empty for a path on the value's own payload) and\n");
        sb.Append("// the path inside it (empty for a whole payload). A field ABSENT here is a\n");
        sb.Append("// value no published model carries forward, which is the default and is a\n");
        sb.Append("// statement rather than an omission. See ../reckonability.ts.\n\n");

        sb.Append("/** The closed vocabulary of forward models (Sitrep.Contract.ReckoningBases). */\n");
        sb.Append("export type GeneratedReckoningBasis =\n");
        foreach (var token in bases)
        {
            sb.Append("  | \"").Append(token).Append("\"\n");
        }
        sb.Append(";\n\n");

        sb.Append("/**\n");
        sb.Append(" * One published input a declared model needs.\n");
        sb.Append(" *\n");
        sb.Append(" * `topic` is \"\" when the input is a path on the value's own payload, and\n");
        sb.Append(" * `path` is \"\" when the input is another Topic's whole payload. Both halves\n");
        sb.Append(" * are carried separately so a consumer resolves the dep without parsing, and\n");
        sb.Append(" * the contract's own spelling is recoverable for a message an operator reads.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Reckoners\n");
        sb.Append(" */\n");
        sb.Append("export interface GeneratedReckonableInput {\n");
        sb.Append("  /** The Topic the input is read from, or \"\" for a path on the value's own payload. */\n");
        sb.Append("  readonly topic: string;\n");
        sb.Append("  /** The field of the payload the input is read from, or \"\" for another Topic's whole payload. */\n");
        sb.Append("  readonly path: string;\n");
        sb.Append("}\n\n");

        sb.Append("/**\n");
        sb.Append(" * One value the contract declares a model can carry forward.\n");
        sb.Append(" *\n");
        sb.Append(" * @category Reckoners\n");
        sb.Append(" */\n");
        sb.Append("export interface GeneratedReckonableValue {\n");
        sb.Append("  /** The Topic the value is on. */\n");
        sb.Append("  readonly topic: string;\n");
        sb.Append("  /** The payload field the model moves. */\n");
        sb.Append("  readonly field: string;\n");
        sb.Append("  /** The kind of model that moves it. */\n");
        sb.Append("  readonly basis: GeneratedReckoningBasis;\n");
        sb.Append("  /** `\"stepped\"` for a value that changes only at a boundary the sample states and is never interpolated; absent for a continuous one. */\n");
        sb.Append("  readonly carried?: \"stepped\";\n");
        sb.Append("  /** What the model reads. */\n");
        sb.Append("  readonly inputs: readonly GeneratedReckonableInput[];\n");
        sb.Append("}\n\n");

        sb.Append("/**\n");
        sb.Append(" * The top-level fields of each object Topic a declared model moves, as the\n");
        sb.Append(" * tuple the SDK turns into a key union. The rows themselves, nested and\n");
        sb.Append(" * array values included, are GENERATED_CONTRACT_TAGS.reckonable in ./units.ts.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_RECKONABLE_FIELDS = {\n");
        string currentTopic = null;
        var fieldsByTopic = new List<(string Topic, List<string> Fields)>();
        foreach (var r in rows)
        {
            /*
             * A value inside a list or a nested shape is not a key of the payload, so
             * the projection type has nowhere to put it: its Topic reads as a plain
             * reading, which carries a decline as readily as a marked one.
             */
            if (r.Field.IndexOf('.') >= 0 || r.Field.IndexOf('*') >= 0)
            {
                continue;
            }

            if (currentTopic != r.Topic)
            {
                currentTopic = r.Topic;
                fieldsByTopic.Add((r.Topic, new List<string>()));
            }
            // DISTINCT, because a value served by two models contributes two VALUES
            // rows and is still one field of the projection. Repeating it would put a
            // duplicate in the tuple the SDK turns into a key union, which resolves to
            // the same union and reads as a codegen fault to everyone who sees it.
            var fields = fieldsByTopic[fieldsByTopic.Count - 1].Fields;
            if (!fields.Contains(r.Field))
            {
                fields.Add(r.Field);
            }
        }
        foreach (var entry in fieldsByTopic)
        {
            sb.Append("  \"").Append(entry.Topic).Append("\": [");
            for (var i = 0; i < entry.Fields.Count; i++)
            {
                sb.Append(i == 0 ? "" : ", ").Append("\"").Append(entry.Fields[i]).Append("\"");
            }
            sb.Append("],\n");
        }
        sb.Append("} as const satisfies Record<string, readonly string[]>;\n");

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (reckonability) -> " + outPath);
    }

    /// <summary>
    /// Writes the frame map: every <see cref="SitrepFrameAttribute"/> in Sitrep.Contract,
    /// keyed twice. <c>GENERATED_TOPIC_FRAMES</c> holds the properties declared
    /// directly on a Topic's own payload type (the element type, for an array
    /// Topic), and <c>GENERATED_TYPE_FRAMES</c> holds every annotated property by
    /// the declaring type's name, which is how a nested shape such as
    /// <c>PartBounds</c> is reached by following the unit map's shape entries.
    ///
    /// <para>Core's own assembly only, as <see cref="EmitReckonability"/> is: an
    /// Uplink's contract slice carries no frame annotation.</para>
    /// </summary>
    private static void EmitFrameMap(string outPath)
    {
        var typeRows = new SortedDictionary<string, SortedDictionary<string, SitrepFrameAttribute>>(StringComparer.Ordinal);
        var topicRows = new SortedDictionary<string, SortedDictionary<string, SitrepFrameAttribute>>(StringComparer.Ordinal);
        foreach (var type in typeof(RtConfig).Assembly.GetTypes())
        {
            var topic = type.GetCustomAttribute<SitrepTopicAttribute>();
            foreach (var prop in type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
            {
                var attr = prop.GetCustomAttribute<SitrepFrameAttribute>();
                if (attr == null)
                {
                    continue;
                }

                var field = UnitDescriptor.CamelCase(prop.Name);
                if (!typeRows.TryGetValue(type.Name, out var byField))
                {
                    typeRows[type.Name] = byField = new SortedDictionary<string, SitrepFrameAttribute>(StringComparer.Ordinal);
                }
                byField[field] = attr;

                if (topic != null)
                {
                    if (!topicRows.TryGetValue(topic.TopicId, out var topicFields))
                    {
                        topicRows[topic.TopicId] = topicFields = new SortedDictionary<string, SitrepFrameAttribute>(StringComparer.Ordinal);
                    }
                    topicFields[field] = attr;
                }
            }
        }

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract frame codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitFrameMap, invoked from mod/codegen.sh).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepFrame]-tagged property in\n");
        sb.Append("// Sitrep.Contract. A field ABSENT here declares no frame. See ../field-frames.ts.\n\n");

        sb.Append("/** One field's declared frame, and the per-tick switch when its axes change. */\n");
        sb.Append("export interface GeneratedFrameDeclaration {\n");
        sb.Append("  readonly frame: string;\n");
        sb.Append("  readonly whenSet?: string;\n");
        sb.Append("  readonly selectedBy?: string;\n");
        sb.Append("}\n\n");

        AppendFrameTable(sb, "GENERATED_TOPIC_FRAMES", topicRows);
        sb.Append('\n');
        AppendFrameTable(sb, "GENERATED_TYPE_FRAMES", typeRows);

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (frames) -> " + outPath);
    }

    private static void AppendFrameTable(
        StringBuilder sb,
        string name,
        SortedDictionary<string, SortedDictionary<string, SitrepFrameAttribute>> rows)
    {
        sb.Append("export const ").Append(name).Append(" = {\n");
        foreach (var entry in rows)
        {
            sb.Append("  \"").Append(entry.Key).Append("\": {\n");
            foreach (var field in entry.Value)
            {
                sb.Append("    ").Append(field.Key).Append(": { frame: \"").Append(field.Value.Frame).Append('"');
                if (field.Value.WhenSet != null)
                {
                    sb.Append(", whenSet: \"").Append(field.Value.WhenSet).Append('"');
                }
                if (field.Value.SelectedBy != null)
                {
                    sb.Append(", selectedBy: \"").Append(field.Value.SelectedBy).Append('"');
                }
                sb.Append(" },\n");
            }
            sb.Append("  },\n");
        }
        sb.Append("} as const satisfies Record<string, Record<string, GeneratedFrameDeclaration>>;\n");
    }

    /// <summary>
    /// C# scalar -> the TypeScript primitive it generates as, for the payload a
    /// command returns. Only the types a <c>CommandResult&lt;T&gt;</c>
    /// actually carries; anything else has to be a contract type the same
    /// run emits, and <see cref="TsResultName"/> refuses the rest.
    /// </summary>
    private static readonly Dictionary<Type, string> ScalarPayloadTypes =
        new Dictionary<Type, string>
        {
            { typeof(int), "number" },
            { typeof(long), "number" },
            { typeof(short), "number" },
            { typeof(float), "number" },
            { typeof(double), "number" },
            { typeof(bool), "boolean" },
            { typeof(string), "string" },
        };

    /// <summary>
    /// Writes the generated command -> args/reply maps
    /// (<c>GeneratedCommandArgsMap</c> + <c>GeneratedCommandReplyMap</c> +
    /// <c>GENERATED_COMMAND_IDS</c>) consumed by
    /// <c>mod/sitrep-sdk/src/commands.ts</c>, and by an Uplink client's own
    /// <c>commands.ts</c> for a slice that declares its own. Each
    /// <see cref="SitrepCommandAttribute"/> on each tagged args type
    /// contributes one entry: the attribute's <c>CommandId</c> is the key, the
    /// tagged type's generated interface name is the args, and the attribute's
    /// <c>Payload</c>/<c>Result</c> decide the reply.
    ///
    /// <para>Deliberately not a list of every command on the wire, for the same
    /// reason the topic map is not: a dynamic command (an Uplink's per-subject
    /// namespace) materialises at runtime and no tagged type exists for
    /// reflection to find. What is here is every command a client can name
    /// before the game is running.</para>
    /// </summary>
    /// <param name="outPath">Where to write the generated map.</param>
    /// <param name="assembly">
    /// Which assembly to reflect over. Defaults to this one (first-party core);
    /// an Uplink's own <c>Configure</c> passes its own contract assembly and
    /// gets its own map, written into its own generated directory. Same
    /// per-assembly opt-in as <see cref="EmitTopicMap"/>.
    /// </param>
    /// <param name="resultImportFrom">
    /// Where <c>CommandResult</c> / <c>CommandResultOf</c> come from. Core emits
    /// them into its own <c>./contract.js</c>; an Uplink slice does not, so it
    /// passes the published package name instead.
    /// </param>
    /// <param name="documentationPath">
    /// The compiler's XML documentation file. When given, each row of both maps carries the first
    /// paragraph of its args type's summary, and a command whose type has none fails the run.
    /// Omitted, the rows carry no description.
    /// </param>
    public static void EmitCommandMap(
        string outPath,
        Assembly assembly = null,
        string resultImportFrom = null,
        string documentationPath = null)
    {
        var target = assembly ?? typeof(RtConfig).Assembly;
        var docs = ReadFieldSummaries(documentationPath);
        var documented = !string.IsNullOrEmpty(documentationPath);
        var descriptions = new Dictionary<string, string>(StringComparer.Ordinal);
        var undescribed = new List<string>();
        var localNames = new HashSet<string>(
            target.GetTypes().Select(t => t.Name), StringComparer.Ordinal);

        var rows = new List<(string Id, string Args, string Reply, bool Replies, bool Delayed, string? ArriveBefore, bool Meta)>();
        var argsNames = new SortedSet<string>(StringComparer.Ordinal);
        var replyNames = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var type in target.GetTypes())
        {
            foreach (var attr in type.GetCustomAttributes<SitrepCommandAttribute>())
            {
                if (attr.Payload != null && attr.Result != null)
                {
                    throw new InvalidOperationException(
                        "[SitrepCommand(\"" + attr.CommandId + "\")] on " + type.Name +
                        " sets both Payload and Result. Payload wraps in CommandResultOf<Payload>; " +
                        "Result names the resolved type outright. A command answers one shape.");
                }

                var reply = CommandReply(attr, type.Name, localNames, replyNames);

                /*
                 * The rail columns. `replies` is derived from what the command returns, and is true
                 * for every command because `CommandResult` guarantees results are delivered; it is
                 * read rather than assumed so a command returning nothing would land as
                 * fire-and-forget with no new branch downstream. `delayed` is copied straight off the
                 * declaration the HOST dispatches by (SitrepCommandAttribute.Delay), so the client's
                 * delay UX reads the mod's declaration rather than holding a second opinion.
                 */
                if (documented)
                {
                    var description = string.IsNullOrWhiteSpace(attr.Summary) ? FirstSentence(docs, type) : attr.Summary;
                    if (description == null) undescribed.Add(attr.CommandId);
                    else descriptions[attr.CommandId] = description;
                }
                CheckSetsValueField(attr, type);
                rows.Add((attr.CommandId, type.Name, reply, reply != null, attr.Delay == DelayRole.Delayed, ArriveBeforeField(attr, type), attr.AllowMetaVantage));
                argsNames.Add(type.Name);
            }
        }

        if (undescribed.Count > 0)
        {
            throw new InvalidOperationException(
                "codegen (command-map): " + string.Join(", ", undescribed) +
                " have no summary on their args type. Every command says what it does.");
        }

        rows.Sort((a, b) => string.CompareOrdinal(a.Id, b.Id));
        for (var i = 1; i < rows.Count; i++)
        {
            if (rows[i].Id == rows[i - 1].Id)
            {
                throw new InvalidOperationException(
                    "[SitrepCommand(\"" + rows[i].Id + "\")] is declared twice, on " +
                    rows[i - 1].Args + " and " + rows[i].Args +
                    ". A command has one args shape.");
            }
        }

        var sb = new StringBuilder();
        sb.Append("//     This code was generated by the Sitrep contract command-map codegen\n");
        sb.Append("//     (Sitrep.Contract.RtConfig.EmitCommandMap, run by codegen).\n");
        sb.Append("//     Changes to this file may cause incorrect behavior and will be lost if\n");
        sb.Append("//     the code is regenerated.\n");
        sb.Append("//\n");
        sb.Append("// Derived by reflecting over every [SitrepCommand]-tagged args type: the\n");
        sb.Append("// attribute's CommandId is the map key, the tagged type's generated interface\n");
        sb.Append("// is the args, and the attribute's Payload/Result decides what the dispatch\n");
        sb.Append("// resolves with. One args type carries several tags where one shape serves\n");
        sb.Append("// several commands, which is why the reflection is over ATTRIBUTES rather\n");
        sb.Append("// than over types.\n");
        sb.Append("//\n");
        sb.Append("// GENERATED_COMMAND_RAIL below carries the same reflection's answer to the two\n");
        sb.Append("// questions the delay rail asks of a command: whether anything answers it, and\n");
        sb.Append("// whether it rides signal delay. Both are DATA a client reads, so no consumer\n");
        sb.Append("// holds its own list of which commands are which. What a command IS on the\n");
        sb.Append("// rail's other two axes is derived: a dispatch is a point, and the direction\n");
        sb.Append("// is which map it came out of.\n");
        sb.Append("//\n");
        sb.Append("// WHAT THE COUNT COUNTS, because a grep gets it wrong. It is one entry per\n");
        sb.Append("// [SitrepCommand] ATTRIBUTE, not per tagged type: SetEnabledArgs alone carries\n");
        sb.Append("// six. Counting `AddCommandHandler` call sites instead misses the ones the\n");
        sb.Append("// engine registers directly; counting `const string \\w*Command\\w*` catches\n");
        sb.Append("// CommandCentreTopic, which is a Topic; counting the strings the bundled\n");
        sb.Append("// clients dispatch counts what a widget presses today rather than what the\n");
        sb.Append("// mod accepts, and gets a quarter of the answer. Read this file.\n");
        sb.Append("//\n");
        sb.Append("// THE TOPIC MAP'S DYNAMIC CAVEAT DOES NOT CARRY OVER. There is no such\n");
        sb.Append("// thing as a dynamic command. `AddCommandHandler` and\n");
        sb.Append("// `AddVantageCommandHandler` both refuse a command with no matching\n");
        sb.Append("// `CommandDeclaration` in the registering uplink's Manifest, and\n");
        sb.Append("// `ChannelEngine` dispatches by exact dictionary key with no prefix\n");
        sb.Append("// matching anywhere, so a per-subject write cannot BE a command id.\n");
        sb.Append("//\n");
        sb.Append("// The subject travels in the ARGS instead, which is the fact an author\n");
        sb.Append("// needs: `vessel.invokePartAction` is ONE command taking a `partId`, not one\n");
        sb.Append("// command per part, and `science.experiment.deploy` is one taking a\n");
        sb.Append("// `partId`, not one per instrument. A widget composes a topic string per\n");
        sb.Append("// subject and never composes a command string. An Uplink's own commands\n");
        sb.Append("// work the same way; see that Uplink's map for its examples.\n");
        sb.Append("//\n");
        sb.Append("// So every command a client can send is nameable before the game is running,\n");
        sb.Append("// and this map is that set as far as the [SitrepCommand] reflection reaches.\n");
        sb.Append("// What it does NOT prove is that every declared command is tagged: nothing\n");
        sb.Append("// checks a Manifest's `Command(...)` entries against the attributes, so one\n");
        sb.Append("// declared and handled without a tag would be dispatchable and absent here.\n\n");

        var resultFrom = resultImportFrom ?? "./contract.js";
        var localImports = new SortedSet<string>(argsNames, StringComparer.Ordinal);
        var resultImports = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var name in replyNames)
        {
            if (localNames.Contains(name)) localImports.Add(name);
            else resultImports.Add(name);
        }
        // CommandResult is named by every untyped reply and CommandResultOf by
        // every payload-carrying one, so which of the two to import follows from
        // the rows rather than from a guess.
        if (rows.Any(r => r.Reply == "CommandResult")) resultImports.Add("CommandResult");
        if (rows.Any(r => r.Reply.StartsWith("CommandResultOf<", StringComparison.Ordinal)))
        {
            resultImports.Add("CommandResultOf");
        }
        if (resultFrom == "./contract.js")
        {
            foreach (var name in resultImports) localImports.Add(name);
            resultImports.Clear();
        }

        // `./contract.js`, with the extension, for the reason EmitTopicMap gives:
        // without it a consumer on moduleResolution node16/nodenext gets TS2835
        // and cannot typecheck generated code it did not write.
        // A slice that declares no command yet still gets its map, so its client can import one from the first day. It names no type, and an import of nothing is a lint error in a file its author cannot edit.
        if (localImports.Count > 0)
        {
            sb.Append("import type {\n");
            foreach (var name in localImports)
            {
                sb.Append("  ").Append(name).Append(",\n");
            }
            sb.Append("} from \"./contract.js\";\n");
        }
        if (resultImports.Count > 0)
        {
            sb.Append("import type {\n");
            foreach (var name in resultImports)
            {
                sb.Append("  ").Append(name).Append(",\n");
            }
            sb.Append("} from \"").Append(resultFrom).Append("\";\n");
        }
        sb.Append("\n");

        sb.Append("export interface GeneratedCommandArgsMap {\n");
        foreach (var row in rows)
        {
            if (descriptions.TryGetValue(row.Id, out var description))
            {
                sb.Append("  /** ").Append(description).Append(" */\n");
            }
            sb.Append("  \"").Append(row.Id).Append("\": ").Append(row.Args).Append(";\n");
        }
        sb.Append("}\n\n");

        sb.Append("export interface GeneratedCommandReplyMap {\n");
        foreach (var row in rows)
        {
            if (descriptions.TryGetValue(row.Id, out var description))
            {
                sb.Append("  /** ").Append(description).Append(" */\n");
            }
            sb.Append("  \"").Append(row.Id).Append("\": ").Append(row.Reply).Append(";\n");
        }
        sb.Append("}\n\n");

        sb.Append("/**\n");
        sb.Append(" * The same mapping as a RUNTIME value: command id -> the NAME of the type\n");
        sb.Append(" * its dispatch resolves with, spelled exactly as the interface above spells\n");
        sb.Append(" * it, `CommandResultOf<Payload>` envelope included.\n");
        sb.Append(" *\n");
        sb.Append(" * An interface is erased before a client runs, and a command reply arrives\n");
        sb.Append(" * carrying a requestId and nothing else, so the command that was dispatched\n");
        sb.Append(" * is the only route back to a type. Anything that has to treat a reply by\n");
        sb.Append(" * its declared shape, unit hydration first among them, reads this.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_COMMAND_REPLY_TYPES = {\n");
        foreach (var row in rows)
        {
            sb.Append("  \"").Append(row.Id).Append("\": \"").Append(row.Reply).Append("\",\n");
        }
        sb.Append("} as const satisfies Record<string, string>;\n\n");

        sb.Append("/**\n");
        sb.Append(" * What the delay rail needs to know about a command, as DATA: a client asks\n");
        sb.Append(" * this table rather than carrying a list of ids it recognises.\n");
        sb.Append(" */\n");
        sb.Append("export interface GeneratedCommandRail {\n");
        sb.Append("  /** Whether the dispatch resolves with anything, i.e. whether an ack comes back. */\n");
        sb.Append("  readonly replies: boolean;\n");
        sb.Append("  /**\n");
        sb.Append("   * Whether the host holds this command for the signal delay before running it,\n");
        sb.Append("   * off the same `[SitrepCommand(Delayed = ...)]` the host itself dispatches by.\n");
        sb.Append("   */\n");
        sb.Append("  readonly delayed: boolean;\n");
        sb.Append("  /**\n");
        sb.Append("   * The args field holding the UT this command acts at, off\n");
        sb.Append("   * `[SitrepCommand(ArriveBefore = ...)]`. A client refuses to send the command\n");
        sb.Append("   * when it would reach the craft at or after that UT. Absent for every other\n");
        sb.Append("   * command.\n");
        sb.Append("   */\n");
        sb.Append("  readonly arriveBefore?: string;\n");
        sb.Append("  /**\n");
        sb.Append("   * Set when the command may be sent from the meta vantage, off\n");
        sb.Append("   * `[SitrepCommand(AllowMetaVantage = true)]`: it acts on the game or the program\n");
        sb.Append("   * itself, so it runs at once whichever command centre is selected. A client sends\n");
        sb.Append("   * it from the meta vantage on its own. Absent for every other command.\n");
        sb.Append("   */\n");
        sb.Append("  readonly meta?: true;\n");
        sb.Append("}\n\n");

        sb.Append("/**\n");
        sb.Append(" * The rail columns for every command above, keyed the same way.\n");
        sb.Append(" *\n");
        sb.Append(" * An Uplink's own commands come out of ITS map, and its client feeds them to\n");
        sb.Append(" * the SDK through `registerUplinkCommand`.\n");
        sb.Append(" *\n");
        sb.Append(" * `replies` reads `true` on every row here, and that is a finding rather than\n");
        sb.Append(" * a placeholder: `Sitrep.Contract/CommandResult.cs` rules that results are\n");
        sb.Append(" * always delivered, never a fire-and-forget void, so no declared command can\n");
        sb.Append(" * be unacked. The column exists because a client must READ that rather than\n");
        sb.Append(" * assume it; the day the contract declares a command that answers nothing,\n");
        sb.Append(" * this is where it says so.\n");
        sb.Append(" *\n");
        sb.Append(" * `delayed` is the mod's own dispatch decision, not a client-side opinion of\n");
        sb.Append(" * it. A `false` row runs the instant it arrives, so drawing it a countdown or\n");
        sb.Append(" * an in-flight queue entry would be a fiction about the operator's own order.\n");
        sb.Append(" */\n");
        sb.Append("export const GENERATED_COMMAND_RAIL = {\n");
        foreach (var row in rows)
        {
            sb.Append("  \"").Append(row.Id).Append("\": { replies: ")
              .Append(row.Replies ? "true" : "false")
              .Append(", delayed: ")
              .Append(row.Delayed ? "true" : "false");
            if (row.ArriveBefore != null)
                sb.Append(", arriveBefore: \"").Append(row.ArriveBefore).Append('"');
            if (row.Meta)
                sb.Append(", meta: true");
            sb.Append(" },\n");
        }
        sb.Append("} as const satisfies Record<string, GeneratedCommandRail>;\n\n");

        sb.Append("export const GENERATED_COMMAND_IDS = [\n");
        foreach (var row in rows)
        {
            sb.Append("  \"").Append(row.Id).Append("\",\n");
        }
        sb.Append("] as const;\n");

        File.WriteAllText(outPath, sb.ToString());
        Console.WriteLine("codegen (command-map) -> " + outPath + " (" + rows.Count + " commands)");
    }

    /// <summary>
    /// Stops the build when <see cref="SitrepCommandAttribute.SetsValue"/>
    /// names anything but a numeric property of the args class, since a value
    /// read off a field that is not there would never reach the queue.
    /// </summary>
    private static void CheckSetsValueField(SitrepCommandAttribute attr, Type argsType)
    {
        if (attr.SetsValue == null) return;
        var type = argsType.GetProperty(attr.SetsValue)?.PropertyType;
        type = type == null ? null : Nullable.GetUnderlyingType(type) ?? type;
        if (type != typeof(double) && type != typeof(float) && type != typeof(int) && type != typeof(long))
        {
            throw new InvalidOperationException(
                "[SitrepCommand(\"" + attr.CommandId + "\")] on " + argsType.Name +
                " sets SetsValue = \"" + attr.SetsValue + "\", which is not a numeric property of " +
                argsType.Name + ".");
        }
    }

    /// <summary> The wire name of the args field <see
    /// cref="SitrepCommandAttribute.ArriveBefore"/> names, or null when it
    /// names none. Stops the build when it names anything but a <c>double</c>
    /// property of the args class, since a deadline read off a field that is
    /// not there would never refuse anything.
    /// </summary>
    private static string? ArriveBeforeField(SitrepCommandAttribute attr, Type argsType)
    {
        if (attr.ArriveBefore == null) return null;
        var prop = argsType.GetProperty(attr.ArriveBefore);
        if (prop == null || prop.PropertyType != typeof(double))
        {
            throw new InvalidOperationException(
                "[SitrepCommand(\"" + attr.CommandId + "\")] on " + argsType.Name +
                " sets ArriveBefore = \"" + attr.ArriveBefore + "\", which is not a double property of " +
                argsType.Name + ". It must name the UT the command acts at.");
        }
        return UnitDescriptor.CamelCase(prop.Name);
    }

    /// <summary>
    /// The first sentence of a type's summary as one line, or null when the type has none.
    /// A leading <c>`id`'s args:</c> is dropped, since the row is named by the id. A comment terminator inside it is broken so it cannot close the block.
    /// </summary>
    private static string? FirstSentence(Dictionary<string, string> docs, Type type)
    {
        if (!docs.TryGetValue("T:" + type.FullName, out var summary)) return null;
        var lines = RtDocText.ToDocLines(summary, ErrorCodeCref, out _);
        var first = new List<string>();
        foreach (var line in lines)
        {
            if (line.Length == 0)
            {
                if (first.Count > 0) break;
                continue;
            }
            first.Add(line.Trim());
        }
        if (first.Count == 0) return null;

        var text = string.Join(" ", first);
        var lead = System.Text.RegularExpressions.Regex.Match(text, @"^(?:Args for |Arguments to )?`[^`]+`(?:'s (?:args|arguments))?:\s*");
        if (lead.Success && lead.Length < text.Length)
        {
            text = char.ToUpperInvariant(text[lead.Length]) + text.Substring(lead.Length + 1);
        }
        var end = System.Text.RegularExpressions.Regex.Match(text, @"(?<!\be\.g|\bi\.e)[.!?](?=\s+[A-Z`])");
        if (end.Success) text = text.Substring(0, end.Index + 1);
        return text.Replace("*/", "*\\/");
    }

    private static string CommandReply(
        SitrepCommandAttribute attr, string argsName, HashSet<string> localNames, SortedSet<string> replyNames)
    {
        if (attr.Result != null)
        {
            var named = TsResultName(attr.Result, attr.CommandId, argsName, localNames);
            // Only a NAME needs importing: a primitive and the open `Record<string, unknown>` are spelled inline, and importing the C# name for one would put `Dictionary`2` in the import list.
            if (named == attr.Result.Name) replyNames.Add(named);
            return named;
        }
        if (attr.Payload == null) return "CommandResult";

        var payload = TsResultName(attr.Payload, attr.CommandId, argsName, localNames);
        if (payload == attr.Payload.Name) replyNames.Add(payload);
        return "CommandResultOf<" + payload + ">";
    }

    /// <summary>
    /// The TypeScript name for a declared reply type: a scalar's primitive, or a
    /// contract type's own generated interface. Anything else throws rather than
    /// emitting a name that resolves to nothing, because a generated map naming
    /// a type no barrel exports typechecks nowhere and fails at the import.
    /// </summary>
    private static string TsResultName(
        Type declared,
        string commandId,
        string owner,
        HashSet<string> localNames)
    {
        if (ScalarPayloadTypes.TryGetValue(declared, out var primitive))
        {
            return primitive;
        }

        // A string-keyed bag, which is what a handler returning
        // Dictionary<string, object?> puts on the wire. Spelled as the open
        // record it is rather than given a fabricated contract type: the keys
        // are the handler's and this contract does not name them, and a named
        // interface would claim it does.
        if (declared.IsGenericType
            && declared.GetGenericTypeDefinition() == typeof(Dictionary<,>)
            && declared.GetGenericArguments()[0] == typeof(string))
        {
            return "Record<string, unknown>";
        }

        if (declared.GetCustomAttribute<SitrepContractAttribute>() != null
            && (localNames.Contains(declared.Name)
                || declared.Assembly == typeof(RtConfig).Assembly))
        {
            return declared.Name;
        }

        throw new InvalidOperationException(
            "[SitrepCommand(\"" + commandId + "\")] on " + owner + " names " +
            declared.Name + " as its reply, and that is neither a scalar this map " +
            "can spell nor a [SitrepContract] type the SDK emits. Tag the type and " +
            "register it, or answer a plain CommandResult: a generated map naming a " +
            "type no barrel exports fails at the import rather than at the build.");
    }
}
#endif
