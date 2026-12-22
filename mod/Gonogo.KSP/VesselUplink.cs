using System.Collections.Generic;
using Gonogo.KSP.Gates;
using Gonogo.KSP.GameWindows;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Maneuver;
using Sitrep.Propagation;
using Sitrep.Host.ActionGroups;
using Sitrep.Host.Propagation;

namespace Gonogo.KSP
{
    /// <summary>
    /// M1 Task 1/2/3: the vessel telemetry uplink foundation. Registers
    /// the M1 vessel/time.warp read channels with
    /// <see cref="VesselViewProvider"/>'s typed mappers (via its wire-adapter
    /// <c>*Wire</c> overloads: see that class's doc comment), wires the
    /// subject-provenance + epoch mechanism: every <c>vessel.*</c> sample already
    /// carries <c>meta.source = "vessel:&lt;guid&gt;"</c> (VesselViewProvider's
    /// job); this uplink additionally registers <see cref="VesselEpochSampler"/>,
    /// which detects an active-vessel GUID change and forces an
    /// unconditional keyframe on every vessel channel for that same tick via
    /// <see cref="IUplinkHost.ForceKeyframe"/>. Task 3 adds the typed
    /// vessel/action commands (<see cref="VesselCommandProvider"/>'s
    /// <c>Handle*</c> glue against the <see cref="IVesselActuator"/> this
    /// uplink is constructed with, <see cref="KspVesselActuator"/> in
    /// production, <c>Sitrep.Host.Tests.FakeVesselActuator</c> in tests).
    ///
    /// Mirrors <see cref="SystemUplink"/>'s retrofit shape exactly: this
    /// class is thin KSP-adjacent wiring; all the actual mapping/epoching/
    /// command-parsing logic lives in the KSP-free <c>Sitrep.Host</c>
    /// assembly (<see cref="VesselViewProvider"/>/<see cref="VesselEpochSampler"/>/
    /// <see cref="VesselCommandProvider"/>), headlessly testable there. Only
    /// the actuator's real implementation (<see cref="KspVesselActuator"/>)
    /// touches KSP directly, exactly like <see cref="KspHost"/> on the read
    /// side.
    /// </summary>
    [SitrepUplink("vessel")]
    public sealed class VesselUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        private readonly IVesselActuator _actuator;

        /// <summary>
        /// The same object as <see cref="_actuator"/> when it's the real
        /// KSP one, null when it's the KSP-free fake the unit tests inject.
        /// Held separately because installing the elected-backend resolver is a
        /// REAL-KSP concern that <see cref="IVesselActuator"/> (a KSP-free
        /// interface the fake also implements) has no business carrying, the
        /// fake has no backend and needs none.
        /// </summary>
        private readonly KspVesselActuator? _kspActuator;

        /// <summary>
        /// The PAW part-action seam (<c>vessel.partActions.&lt;flightId&gt;</c> +
        /// <c>vessel.invokePartAction</c>): a separate actuator from
        /// <see cref="_actuator"/> because reading and firing <c>BaseEvent</c>s has
        /// nothing to do with the vessel-wide control surfaces
        /// <see cref="IVesselActuator"/> models, exactly as robotics kept its own
        /// <see cref="IRoboticsActuator"/>.
        /// </summary>
        private readonly IPartActionActuator _partActionActuator;

        private readonly IEvaKerbalActuator _evaKerbalActuator = new KspEvaKerbalActuator();

        private Kernel? _kernel;

        private IUplinkHost? _host;

        private IDynamicChannelSource? _partActionsSource;
        private IDynamicChannelSource? _evaKerbalSource;
        private readonly EvaKerbalPublications _evaKerbalPublications = new EvaKerbalPublications();

        /// <summary>
        /// Change-gate for the per-part action channels: without it a per-tick
        /// rebuild of an identical payload emits every tick (see
        /// <see cref="PartActionsPublicationCache"/>).
        /// </summary>
        private readonly PartActionsPublicationCache _partActionsCache = new PartActionsPublicationCache();

        /* A window is read at most twice a second per part, a few milliseconds of parts per tick. */
        private const long PartWindowSweepIntervalMs = 500;
        private const long PartWindowTickBudgetMs = 2;
        private readonly PartActionsSweep _partActionsSweep = new PartActionsSweep(PartWindowSweepIntervalMs);
        private readonly PartWindowFresh _partActionsFresh = new PartWindowFresh();

        /* A window just subscribed to is read in the sample that finds it, up to this long: a one-second sample cannot afford to spread a vessel's windows over the sweep's 2 ms. */
        private const long PartWindowFreshBudgetMs = 12;
        private readonly System.Diagnostics.Stopwatch _partActionsClock = System.Diagnostics.Stopwatch.StartNew();

        /* Milliseconds a second spent reading part windows, so a cost the stream adds to the frame is counted where it is paid. */
        private static readonly PerfBudget PartWindowWalkBudget = new PerfBudget(
            "VesselUplink part window walk ms/sec", threshold: 40, windowSec: 1.0, unit: "ms");

        /* The most a vessel of 112 parts sends whole is 112 at once on a first subscribe, so a steady rate above that means parts are re-sent that did not change. */
        private static readonly PerfBudget PartWindowEmitBudget = new PerfBudget(
            "VesselUplink part windows published/sec", threshold: 120, windowSec: 1.0, unit: "windows");

        public VesselUplink(IVesselActuator actuator)
            : this(actuator, new KspPartActionActuator())
        {
        }

        public VesselUplink(IVesselActuator actuator, IPartActionActuator partActionActuator)
        {
            _actuator = actuator;
            _kspActuator = actuator as KspVesselActuator;
            _partActionActuator = partActionActuator;
        }

        /// <summary>
        /// The discovery-required parameterless constructor (see
        /// <c>Sitrep.Host.UplinkDiscovery</c>'s doc comment: a discoverable
        /// Uplink resolves any real dependency itself rather than taking it
        /// as a discovery-time argument). Builds its own
        /// <see cref="KspVesselActuator"/> against the mod-wide shared
        /// maneuver-node id registry (<see cref="GonogoAddon.SharedManeuverNodeIdRegistry"/>),
        /// the same single instance <see cref="KspHost"/> stamps node ids
        /// from, per that registry's own doc comment on why sharing it is
        /// what makes a node id usable in a command at all.
        /// </summary>
        public VesselUplink() : this(new KspVesselActuator(GonogoAddon.SharedManeuverNodeIdRegistry))
        {
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "vessel",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                Channel(VesselViewProvider.IdentityTopic, SampleKind.Discrete),
                // Orbital elements barely move on-rails (maneuver/SOI
                // transitions only) but can move every tick off-rails
                // (powered/atmospheric flight) -- a 30s keyframe cadence
                // follows trackingStation.bodies' precedent (SystemUplink). The
                // payload is a Dictionary tree (see VesselViewProvider's
                // wire-adapter doc comment), which ChannelEmitter's
                // change-gate compares by value, so an on-rails coast costs
                // the keyframe and nothing else. A per-field deadband for
                // structured channels is still a follow-up: value equality is
                // exact, so an element wobbling in its last digits re-emits.
                Channel(VesselViewProvider.OrbitTopic, SampleKind.Continuous),
                // Dev-gated debug channel (design doc §6.5) -- same cadence
                // as orbit. There is no engine-level "hide from the picker"
                // flag yet (a future SDK/picker concern), so this is
                // dev-only BY CONVENTION: never bind it from a widget.
                Channel(VesselViewProvider.OrbitTruthTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.FlightTopic, SampleKind.Continuous),
                // ---- M1 Task 2 channels -- same pattern, same cadence;
                // per-channel deadband/rate-clamp tuning is deferred exactly
                // like Task 1's (see the OrbitTopic comment above).
                Channel(VesselViewProvider.AttitudeTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.ResourcesTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.ThermalTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.ControlTopic, SampleKind.Discrete),
                // vessel.physics.mode -- discrete on-rails/packed/unpacked enum
                // (§0.0: its own Topic Value, not a Meta.Quality stand-in);
                // same cadence/DelayRole.Delayed posture as every vessel.*
                // channel (it's vessel-derived, not a ground-side fact).
                Channel(VesselViewProvider.PhysicsModeTopic, SampleKind.Discrete),
                Channel(VesselViewProvider.CommsTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.PropulsionTopic, SampleKind.Continuous),
                Channel(VesselViewProvider.ManeuverTopic, SampleKind.Discrete),
                // vessel.target/crew: legitimately null with a present,
                // active vessel (no target selected / no crew aboard), not
                // just "no subject yet": opt into AbsenceIsData so the
                // client sees a confirmed "NO DATA" tombstone instead of
                // hanging on "SYNCING" forever. vessel.maneuver stays OFF:
                // "no node" is already signalled via an empty Nodes = []
                // array, never a null mapper result.
                Channel(VesselViewProvider.TargetTopic, SampleKind.Continuous, absenceIsData: true),
                Channel(VesselViewProvider.CrewTopic, SampleKind.Discrete, absenceIsData: true),
                // Nobody outside is a real answer, not a gap: the channel
                // publishes an empty roster rather than going quiet. Held at
                // the home command so no craft's link gates it: each kerbal's
                // own state is on its own eva.kerbal.<id>.state Topic, recorded
                // on the reported craft's node.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = VesselViewProvider.EvaCrewTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                    AbsenceIsData = true,
                },
                // No flag planted is a real answer, not a gap.
                Channel(SurfaceSitesViewProvider.Topic, SampleKind.Discrete, absenceIsData: true),
                // Nothing aboard carrying cargo is a real answer, not a gap.
                Channel(VesselViewProvider.InventoryTopic, SampleKind.Discrete, absenceIsData: true),
                Channel(VesselViewProvider.StructureTopic, SampleKind.Discrete),
                // time.warp -- see WarpState's doc comment for why this channel
                // is declared/registered here alongside the genuinely
                // vessel-scoped ones, and WarpChannel below for why it does not
                // ride the delay clock.
                WarpChannel(),
                // time.calendar -- the game's own day/year lengths, registered
                // by this uplink for the same reason time.warp is: it rides the
                // vessel snapshot. It MUST be declared here, not just wired in
                // Register: AddChannelSource throws for an undeclared topic, and
                // that throw takes the WHOLE uplink Unavailable, which is how
                // every vessel.* channel once went silent on one missing line.
                // CalendarChannel below says why it does not ride the delay clock.
                CalendarChannel(),
                // ---- M3 R3 capture-adds -- same cadence/deadband posture
                // as every other structured vessel.* channel above.
                // vessel.dock: legitimately null when a present, active
                // vessel isn't currently docking (same AbsenceIsData
                // reasoning as vessel.target/crew above).
                Channel(VesselViewProvider.DockTopic, SampleKind.Continuous, absenceIsData: true, requires: DockingRequires),
                Channel(VesselViewProvider.SurfaceTopic, SampleKind.Continuous),
                Channel(EditorPhysicsViewProvider.FlightModelTopic, SampleKind.Discrete),
                // vessel.landing: terrain-informed landing data + an
                // atmosphere-aware descent estimate. Whole-record absence is
                // meaningful ("not descending toward a solid surface"), so
                // absenceIsData: true (same as vessel.dock/target/crew).
                Channel(VesselViewProvider.LandingTopic, SampleKind.Continuous, absenceIsData: true),
                // vessel.light: the next sunrise and sunset of the craft.
                // Absent when nothing sound can be said (no orbit, or a craft
                // orbiting the star), which is an answer and not a gap.
                Channel(VesselViewProvider.LightTopic, SampleKind.Discrete, absenceIsData: true),
                // vessel.parts: the full part-tree topology
                // (VesselPartsViewProvider), sibling of vessel.structure. Same
                // structured-vessel.* cadence/DelayRole.Delayed posture; per-
                // part temps ride here (thermal folds in). Its raw list can be
                // large but only changes on a staging/dock event, so the 30s
                // keyframe + change-gate posture fits.
                Channel(VesselPartsViewProvider.PartsTopic, SampleKind.Discrete),
                // dv.stages / dv.summary: KSP's STOCK
                // VesselDeltaV stage simulation (StageDeltaVViewProvider),
                // captured off the active vessel like vessel.parts. Same
                // structured-vessel.* cadence/DelayRole.Delayed posture; the
                // Topic ids are dv.*-domain (not vessel.-prefixed), the same
                // precedent VesselUplink already sets with time.warp.
                //
                // absenceIsData: the stock sim declines outright for a craft it
                // will not simulate (VesselDeltaV.CheckDirtyAndRun returns early
                // when the vessel is not loaded, and IsReady is false through every
                // scene load and after each staging event), so BuildDeltaV returns
                // null for a real, present craft rather than for "no subject yet".
                // Without the opt-in, the birth gate skips that null and a client
                // waits on SYNCING forever instead of learning there is no figure.
                // Consumers have to tell "the sim has nothing for this craft" from
                // "we have not heard", and only the tombstone carries that.
                Channel(StageDeltaVViewProvider.StagesTopic, SampleKind.Continuous, absenceIsData: true),
                Channel(StageDeltaVViewProvider.SummaryTopic, SampleKind.Continuous, absenceIsData: true),
            },
            // Command delay classification lives on each command's args type in
            // the contract (SitrepCommandAttribute.Delay), which is the SAME
            // declaration the SDK codegen turns into GENERATED_COMMAND_RAIL, so
            // the mod's dispatch and the console's countdown read one answer.
            //
            // The rule the values follow, from the simulation's point of view
            // rather than one console's: a command that changes the SCENE, a
            // meta-game control, or a pure PRESENTATION choice is instant, and
            // everything else rides light-time. An id nothing tags falls back to
            // delayed (see ChannelEngine.ResolveCommandDelay), the safe "treat
            // an unclassified command as an uplink" bucket.
            // Terminal/kOS uplink delay is a SEPARATE stream, not this rule.
            Commands = new List<CommandDeclaration>
            {
                Command(VesselCommandProvider.SetSasCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetSasModeCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetRcsCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetPrecisionControlCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetGearCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetBrakesCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetLightsCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetAbortCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetThrottleCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.StageCommand, VesselViewProvider.StructureTopic),
                Command(VesselCommandProvider.SetActionGroupCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetFlyByWireCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetControlAxesCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.HoldFlyByWireCommand, VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.ManeuverAddCommand, VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.ManeuverUpdateCommand, VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.ManeuverRemoveCommand, VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.TargetSetCommand, VesselViewProvider.TargetTopic),
                Command(VesselCommandProvider.TargetClearCommand, VesselViewProvider.TargetTopic),
                // TrueNow: no craft to address, so no Subject (see
                // ChannelEngine.ValidateCommandSubjects).
                Command(VesselCommandProvider.SetWarpIndexCommand),
                Command(VesselCommandProvider.SetPausedCommand),
                Command(PartActionCommandProvider.InvokePartActionCommand, PartActionsViewProvider.PartActionsPrefix + "{args.PartId}"),
                Command(PartActionCommandProvider.SetPartFieldCommand, PartActionsViewProvider.PartActionsPrefix + "{args.PartId}"),
                Command(EvaKerbalCommandProvider.SetLampCommand, VesselViewProvider.EvaKerbalPrefix + "{args.KerbalVesselId}." + VesselViewProvider.EvaKerbalField),
            },
        };

        /// <summary>
        /// Declares the exclusive <c>"actionGroups"</c> capability with
        /// <see cref="StockActionGroupsBackend"/> as its always-present vanilla
        /// factory: the same two-pass discipline (and for the same reason) as
        /// <see cref="CommsCoreUplink.DeclareCapabilities"/>: declaring here,
        /// in the pre-Register pass, guarantees the capability exists before
        /// any uplink's <c>Register</c> runs, so a future AGX uplink's provider
        /// registration can never race ahead of this declaration regardless of
        /// assembly-scan discovery order.
        /// </summary>
        public void DeclareCapabilities(Kernel kernel)
        {
            ActionGroupsElection.RegisterCapability(kernel, _ => new StockActionGroupsBackend());
            PropagationElection.RegisterCapability(kernel, SilenceTracking.KspSystemTable.Current);
            // The SAME registry KspVesselActuator resolves update/remove's
            // nodeId against, so a burn's id round-trips into a command whether
            // the burn was authored through vessel.maneuver.add or placed by
            // hand in the map view.
            ManeuverPlanElection.RegisterCapability(
                kernel, _ => new StockManeuverPlanBackend(GonogoAddon.SharedManeuverNodeIdRegistry));

            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = EngineThrottleResponseCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new StockEngineThrottleResponse(),
            });

            // Which vessel every active-vessel-scoped channel is about, offered to
            // any Uplink. Core is the only provider and there is no election to
            // hold: the scope is a decision core makes and publishes, not a model
            // a mod could differ about. It is a capability because that is the
            // only route an Uplink has into core, and the seam it publishes lives
            // in this assembly, which no Uplink may reference.
            //
            // Declared beside the others in the pre-Register pass for the same
            // two-pass reason, and NOT SpineCritical: an Uplink that cannot reach
            // it falls back to KSP's own active vessel, which is what every
            // Uplink did before this existed.
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = ActiveVesselCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new KspActiveVessel(),
            });
        }

        /// <summary>Mandatory health self-report (see <see cref="ISitrepUplink.Health"/>): a plain
        /// channel uplink is Healthy once it has registered without error.</summary>
        public UplinkHealth Health() => UplinkHealth.Healthy;

        /// <summary>The elected plan provider when it takes authored burns, so a node command writes into its plan; null writes the game's nodes.</summary>
        private IManeuverPlanAuthor? PlanAuthor() =>
            _kernel == null ? null : ManeuverPlanElection.Elected(_kernel) as IManeuverPlanAuthor;

        public void Register(IUplinkHost host)
        {
            _kernel = host.Kernel;
            _host = host;

            // Install the WRITE-side elected-backend resolver. Resolved lazily
            // per command (not captured now) because the election hasn't run
            // yet at Register time: ResolveCapabilities() happens after every
            // uplink has registered its providers.
            _kspActuator?.SetActionGroupsBackendSource(
                () => _kernel != null ? ActionGroupsElection.Elected(_kernel) : null);

            // Same shape, for the horizon a craft's elements carry. The question
            // is asked of the election rather than answered here: this assembly
            // needs the game to compile and so sits outside every test run, and an
            // `is` check written here is one nothing can reach. The whole call is
            // now a lambda around a core method a resolved kernel can be handed.
            VesselViewProvider.SetHorizonSource(
                (target, sampleUt) => PropagationElection.HorizonFor(_kernel, target, sampleUt));

            _kspActuator?.SetPlanOwnerSource(() =>
            {
                var elected = _kernel != null ? ManeuverPlanElection.Elected(_kernel) : null;
                if (elected == null) return PlanOwner.None;
                // The type check lives HERE because this is the site that
                // registered stock's backend as the capability's vanilla, so it is
                // the only place entitled to recognise it.
                return elected is StockManeuverPlanBackend ? PlanOwner.Stock : PlanOwner.Foreign;
            });

            host.AddChannelSource(VesselViewProvider.IdentityTopic, VesselViewProvider.BuildIdentityWire);
            host.AddChannelSource(VesselViewProvider.OrbitTopic, VesselViewProvider.BuildOrbitWire);
            host.AddChannelSource(VesselViewProvider.OrbitTruthTopic, VesselViewProvider.BuildOrbitTruthWire);
            host.AddChannelSource(VesselViewProvider.FlightTopic, VesselViewProvider.BuildFlightWire);
            host.AddChannelSource(VesselViewProvider.AttitudeTopic, VesselViewProvider.BuildAttitudeWire);
            host.AddChannelSource(VesselViewProvider.ResourcesTopic, VesselViewProvider.BuildResourcesWire);
            host.AddChannelSource(VesselViewProvider.ThermalTopic, VesselViewProvider.BuildThermalWire);
            host.AddChannelSource(VesselViewProvider.ControlTopic, VesselViewProvider.BuildControlWire);
            host.AddChannelSource(VesselViewProvider.PhysicsModeTopic, VesselViewProvider.BuildPhysicsModeWire);
            host.AddChannelSource(VesselViewProvider.CommsTopic, VesselViewProvider.BuildCommsWire);
            host.AddChannelSource(VesselViewProvider.PropulsionTopic, VesselViewProvider.BuildPropulsionWire);
            host.AddChannelSource(VesselViewProvider.ManeuverTopic, VesselViewProvider.BuildManeuverWire);
            host.AddChannelSource(VesselViewProvider.TargetTopic, VesselViewProvider.BuildTargetWire);
            host.AddChannelSource(VesselViewProvider.CrewTopic, VesselViewProvider.BuildCrewWire);
            host.AddChannelSource(VesselViewProvider.EvaCrewTopic, VesselViewProvider.BuildEvaCrewWire);
            host.AddChannelSource(SurfaceSitesViewProvider.Topic, SurfaceSitesViewProvider.BuildWire);
            host.AddChannelSource(VesselViewProvider.InventoryTopic, VesselViewProvider.BuildInventoryWire);
            host.AddChannelSource(VesselViewProvider.StructureTopic, VesselViewProvider.BuildStructureWire);
            host.AddChannelSource(VesselViewProvider.WarpTopic, VesselViewProvider.BuildWarpWire);
            host.AddChannelSource(VesselViewProvider.CalendarTopic, VesselViewProvider.BuildCalendarWire);
            host.AddChannelSource(VesselViewProvider.DockTopic, VesselViewProvider.BuildDockWire);
            host.AddChannelSource(VesselViewProvider.SurfaceTopic, VesselViewProvider.BuildSurfaceWire);
            host.AddChannelSource(VesselViewProvider.LandingTopic, VesselViewProvider.BuildLandingWire);
            host.AddChannelSource(VesselViewProvider.LightTopic, VesselViewProvider.BuildLightWire);
            host.AddChannelSource(VesselPartsViewProvider.PartsTopic, new VesselPartsHold().BuildWire);
            host.AddChannelSource(StageDeltaVViewProvider.StagesTopic, StageDeltaVViewProvider.BuildStages);
            host.AddChannelSource(StageDeltaVViewProvider.SummaryTopic, StageDeltaVViewProvider.BuildSummary);

            if (host is ICraftLaneHost lanes)
            {
                foreach (var topic in VesselViewProvider.LaneTopics)
                {
                    lanes.FollowActiveCraft(topic);
                }
            }

            host.AddSampler(new VesselEpochSampler(host));

            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetSasCommand, args => VesselCommandProvider.HandleSetSas(_actuator, args));
            host.AddCommandHandler<SetSasModeArgs, CommandResult>(VesselCommandProvider.SetSasModeCommand, args => VesselCommandProvider.HandleSetSasMode(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetRcsCommand, args => VesselCommandProvider.HandleSetRcs(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetPrecisionControlCommand, args => VesselCommandProvider.HandleSetPrecisionControl(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetGearCommand, args => VesselCommandProvider.HandleSetGear(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetBrakesCommand, args => VesselCommandProvider.HandleSetBrakes(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetLightsCommand, args => VesselCommandProvider.HandleSetLights(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetAbortCommand, args => VesselCommandProvider.HandleSetAbort(_actuator, args));
            host.AddCommandHandler<SetThrottleArgs, CommandResult>(VesselCommandProvider.SetThrottleCommand, args => VesselCommandProvider.HandleSetThrottle(_actuator, args));
            host.AddCommandHandler<object?, CommandResult<int>>(VesselCommandProvider.StageCommand, args => VesselCommandProvider.HandleStage(_actuator, args));
            host.AddCommandHandler<SetActionGroupArgs, CommandResult>(VesselCommandProvider.SetActionGroupCommand, args => VesselCommandProvider.HandleSetActionGroup(_actuator, args));
            host.AddCommandHandler<SetFlyByWireArgs, CommandResult>(VesselCommandProvider.SetFlyByWireCommand, args => VesselCommandProvider.HandleSetFlyByWire(_actuator, args));
            host.AddCommandHandler<object?, CommandResult>(VesselCommandProvider.HoldFlyByWireCommand, args => VesselCommandProvider.HandleHoldFlyByWire(_actuator, args));
            host.AddCommandHandler<SetControlAxesArgs, CommandResult>(VesselCommandProvider.SetControlAxesCommand, args => VesselCommandProvider.HandleSetControlAxes(_actuator, args));
            host.AddCommandHandler<AddManeuverNodeArgs, CommandResult<string>>(VesselCommandProvider.ManeuverAddCommand, args => VesselCommandProvider.HandleManeuverAdd(_actuator, args, PlanAuthor()));
            host.AddCommandHandler<UpdateManeuverNodeArgs, CommandResult>(VesselCommandProvider.ManeuverUpdateCommand, args => VesselCommandProvider.HandleManeuverUpdate(_actuator, args, PlanAuthor()));
            host.AddCommandHandler<RemoveManeuverNodeArgs, CommandResult>(VesselCommandProvider.ManeuverRemoveCommand, args => VesselCommandProvider.HandleManeuverRemove(_actuator, args, PlanAuthor()));
            host.AddCommandHandler<SetTargetArgs, CommandResult>(VesselCommandProvider.TargetSetCommand, args => VesselCommandProvider.HandleTargetSet(_actuator, args));
            host.AddCommandHandler<object?, CommandResult>(VesselCommandProvider.TargetClearCommand, args => VesselCommandProvider.HandleTargetClear(_actuator, args));
            host.AddCommandHandler<SetWarpIndexArgs, CommandResult>(VesselCommandProvider.SetWarpIndexCommand, args =>
            {
                GonogoLog.Info("warp", WarpChangeNote.Command(VesselCommandProvider.SetWarpIndexCommand, args.Index));
                return VesselCommandProvider.HandleSetWarpIndex(_actuator, args);
            });
            host.AddCommandHandler<SetPausedArgs, CommandResult>(VesselCommandProvider.SetPausedCommand, args => VesselCommandProvider.HandleSetPaused(_actuator, args));
            host.AddSessionCommandHandler<InvokePartActionArgs, CommandResult>(PartActionCommandProvider.InvokePartActionCommand, (args, origin) =>
            {
                using (OpenerWatch.Pressing(origin))
                {
                    return PartActionCommandProvider.HandleInvoke(_partActionActuator, args);
                }
            });
            host.AddCommandHandler<SetPartFieldArgs, CommandResult>(PartActionCommandProvider.SetPartFieldCommand, args => PartActionCommandProvider.HandleSetField(_partActionActuator, args));
            host.AddCommandHandler<SetEvaLampArgs, CommandResult>(EvaKerbalCommandProvider.SetLampCommand, args => EvaKerbalCommandProvider.HandleSetLamp(_evaKerbalActuator, args));

            RegisterPartActions(host);
            RegisterFlightModel(host);
            RegisterEvaKerbals(host);
        }

        /// <summary>
        /// Wires one Topic per kerbal outside (<c>eva.kerbal.&lt;vessel id&gt;.state</c>),
        /// recorded on the node of the craft being reported, so a kerbal in physics range
        /// is heard over that craft's link and delay. A stock kerbal has no antenna of
        /// its own, so a node of its own would hold its state for good.
        /// </summary>
        private void RegisterEvaKerbals(IUplinkHost host)
        {
            _evaKerbalSource = host.RegisterDynamicNamespace(
                VesselViewProvider.EvaKerbalPrefix,
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                });

            // Ungated, because a kerbal that steps back aboard has to be withdrawn
            // whether or not anyone is watching its Topic at that moment.
            host.AddSampledSource(snapshot => snapshot, HandleEvaKerbalsOnCourier);
        }

        private void HandleEvaKerbalsOnCourier(object? captured)
        {
            if (captured is not KspSnapshot snapshot)
            {
                return;
            }

            foreach (var publication in _evaKerbalPublications.Next(snapshot))
            {
                _evaKerbalSource?.Publisher(publication.SubTopic).Publish(publication.Payload, snapshot.Ut);
            }
        }

        /// <summary>
        /// Wires the per-part PAW action channels: one dynamic sub-topic per part
        /// (<c>vessel.partActions.&lt;flightId&gt;</c>), fed by a
        /// SUBSCRIPTION-GATED capture-on-main / handle-on-Courier source.
        ///
        /// <para><b>The gating is the whole design.</b> A vessel is 50-200+ parts and
        /// each exposes ~5-15 PAW events across its modules, so enumerating them all
        /// would be both an expensive main-thread walk and a large payload, for data
        /// only needed while an operator has a part open. Two gates stack: the engine
        /// skips <see cref="CapturePartActionsOnMain"/> entirely while nothing under
        /// the prefix is subscribed, and the capture itself enumerates only the
        /// individual parts that are subscribed. Nothing open costs nothing; one
        /// popover open costs one part's events.</para>
        /// </summary>
        private void RegisterPartActions(IUplinkHost host)
        {
            _partActionsSource = host.RegisterDynamicNamespace(
                PartActionsViewProvider.PartActionsPrefix,
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Vessel-sourced like every other vessel.* channel: the operator
                    // learns what buttons a remote craft offers at light-time, and
                    // the invoke command rides the same clock back.
                    Delay = DelayRole.Delayed,
                });

            host.AddSampledSource(
                CapturePartActionsOnMain,
                HandlePartActionsOnCourier,
                PartActionsViewProvider.PartActionsPrefix);

            // A fresh subscriber needs the current list even when it has not
            // changed since the previous subscriber closed their popover: the
            // producer's change-gate would otherwise hold it back. See
            // PartActionsPublicationCache.Invalidate.
            _partActionsSource.OnSubscribed(subTopic =>
            {
                _partActionsCache.Invalidate(subTopic);
                // Read ahead of the sweep, in two steps (see PartWindowFresh), so a window just subscribed to is neither queued behind a turn through every other part nor published before another mod has switched its modules on.
                _partActionsFresh.Add(subTopic.StartsWith(PartActionsViewProvider.PartActionsPrefix, System.StringComparison.Ordinal)
                    ? subTopic.Substring(PartActionsViewProvider.PartActionsPrefix.Length)
                    : subTopic);
            });
        }

        /// <summary>
        /// MAIN-THREAD capture: which parts is a client watching, and what does each
        /// one's PAW currently offer? Reads live KSP (part ids, then
        /// <c>BaseEvent</c>s via <see cref="IPartActionActuator"/>) and returns plain
        /// data for the Courier thread to publish.
        ///
        /// <para>The two-pass shape matters: the first pass is a cheap
        /// <c>flightID</c> walk that touches no events, and only ids that pass the
        /// per-part subscription check reach the expensive enumeration.</para>
        /// </summary>
        private object? CapturePartActionsOnMain(KspSnapshot? snapshot)
        {
            var host = _host;
            if (host == null)
            {
                return null;
            }

            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.parts == null)
            {
                return null;
            }

            var nowMs = _partActionsClock.ElapsedMilliseconds;

            var fresh = new List<PartActionsViewProvider.Publication>();
            var askedForSample = false;
            var reads = _partActionsFresh.Take(() => _partActionsClock.ElapsedMilliseconds - nowMs, PartWindowFreshBudgetMs, id => host.IsAnyTopicSubscribed(PartActionsViewProvider.Topic(id)));
            foreach (var (id, publish) in reads)
            {
                if (publish)
                {
                    fresh.AddRange(PartActionsViewProvider.Build(_partActionActuator, new[] { id }, vessel.id.ToString()));
                }
                else
                {
                    // The first step of a window only waits for the host to hold its subscription, so that another mod's watch sees it in this same sample. It reads nothing: the part is walked once, in the second step.
                    askedForSample = true;
                }
            }

            if (askedForSample)
            {
                // The second read of these windows, at the next sample and not up to a second on.
                host.RequestSample();
            }

            // Named from the SAME read the enumeration came from, on this thread in
            // this tick, rather than off the snapshot, so meta.source cannot name a
            // different vessel than the one the actions were walked off.
            var publications = PartActionsViewProvider.Tick(
                _partActionActuator,
                _partActionsSweep,
                () => SubscribedPartIds(host, vessel),
                () => vessel.id.ToString(),
                nowMs,
                () => _partActionsClock.ElapsedMilliseconds - nowMs >= PartWindowTickBudgetMs,
                out var subscribed);
            // A window waiting for its second read is left to it: a sweep read in the sample of the first read would publish the window before another mod has switched its modules on.
            publications.RemoveAll(p => _partActionsFresh.IsPending(p.SubTopic));
            if (subscribed == null && fresh.Count == 0)
            {
                return null;
            }

            PartWindowWalkBudget.Record(_partActionsClock.ElapsedMilliseconds - nowMs, nowMs / 1000d);

            fresh.AddRange(publications);
            return new PartActionsCapture
            {
                Ut = snapshot?.Ut ?? Planetarium.GetUniversalTime(),
                Publications = fresh,
                Subscribed = subscribed,
            };
        }

        /// <summary>The ids of the parts a client is subscribed to, in the vessel's own order. Run once per sweep, not per tick.</summary>
        private static List<string> SubscribedPartIds(IUplinkHost host, Vessel vessel)
        {
            var ids = new List<string>();
            foreach (var part in vessel.parts)
            {
                // flightID is 0 until the part loads into flight; the same
                // uninitialized-sentinel skip the read and invoke sides use.
                if (part == null || part.flightID == 0)
                {
                    continue;
                }

                var partId = part.flightID.ToString();
                if (host.IsAnyTopicSubscribed(PartActionsViewProvider.Topic(partId)))
                {
                    ids.Add(partId);
                }
            }

            return ids;
        }

        /// <summary>COURIER-THREAD handle: publish the parts whose action list actually moved, and on a sweep offer the rest again as held. No KSP access.</summary>
        private void HandlePartActionsOnCourier(object? captured)
        {
            if (captured is not PartActionsCapture capture)
            {
                return;
            }

            var seconds = _partActionsClock.ElapsedMilliseconds / 1000d;
            var changed = _partActionsCache.Changed(capture.Publications, capture.Subscribed, prune: capture.Subscribed != null);
            foreach (var publication in changed)
            {
                _partActionsSource?.Publisher(publication.SubTopic).Publish(publication.Payload, capture.Ut);
                PartWindowEmitBudget.Record(1, seconds);
            }

            /* Only a sweep says which windows are still open. */
            if (capture.Subscribed != null)
            {
                foreach (var publication in _partActionsCache.Unchanged(changed))
                {
                    _partActionsSource?.Publisher(publication.SubTopic).Publish(publication.Payload, capture.Ut);
                }
            }
        }

        /// <summary>
        /// The opaque payload <see cref="CapturePartActionsOnMain"/> hands across to
        /// <see cref="HandlePartActionsOnCourier"/>: plain data only, no live KSP
        /// reference, per <see cref="IUplinkHost.AddSampledSource"/>'s contract.
        /// </summary>
        private sealed class PartActionsCapture
        {
            public double Ut { get; set; }

            public List<string>? Subscribed { get; set; }

            public List<PartActionsViewProvider.Publication> Publications { get; set; } =
                new List<PartActionsViewProvider.Publication>();
        }

        /// <summary>A docking port exists on this save once any part carrying one is researched.</summary>
        private static readonly CommandRequirement[] DockingRequires = { DockingResearched() };

        /* Docking ports sit on several branches of the tech tree, so the lock says what is needed rather than naming the cheapest node. */
        private static CommandRequirement DockingResearched()
        {
            var requirement = CareerGates.PartModuleResearched(CareerGates.Modules.DockingNode);
            requirement.Statement = "Needs docking port research";
            return requirement;
        }

        private readonly HeldFlightModel _flightModel = new HeldFlightModel();

        /// <summary>The fingerprint that stands for there being no craft to read.</summary>
        private const ulong NoFlightModel = 0UL;

        /// <summary>
        /// Wires <c>vessel.flightModel</c>: while anyone subscribes, each sample
        /// publishes the figures held, and they are read on the main thread only
        /// when what they are read from changes, since a read walks every part's
        /// modules and drag cubes.
        /// </summary>
        private void RegisterFlightModel(IUplinkHost host)
        {
            var publisher = host.Publisher(EditorPhysicsViewProvider.FlightModelTopic);
            (host as IFirstSubscriberHost)?.OnFirstSubscriber(topic =>
            {
                if (topic == EditorPhysicsViewProvider.FlightModelTopic)
                {
                    _flightModel.Forget();
                }
            });
            host.AddSampledSource(
                snapshot => CaptureFlightModelOnMain(host, snapshot),
                captured =>
                {
                    if (captured is HeldFlightModel.Sample sample)
                    {
                        publisher.Publish(_flightModel.Wire(sample, EditorPhysicsViewProvider.BuildFlightModelWire), sample.Ut);
                    }
                },
                EditorPhysicsViewProvider.FlightModelTopic);
        }

        private object? CaptureFlightModelOnMain(IUplinkHost host, KspSnapshot? snapshot)
        {
            var vessel = ActiveVesselScope.Current;
            var ut = snapshot?.Ut ?? Planetarium.GetUniversalTime();
            if (vessel == null || vessel.parts == null || vessel.rootPart == null)
            {
                return _flightModel.Take(NoFlightModel, () => null, ut);
            }

            return _flightModel.Take(
                FlightModelKeyOf(vessel),
                () => EditorPhysicsRead.FlightModel(vessel, EditorUplink.AerodynamicsId(host)),
                ut);
        }

        /*
         * Taken every sample, so it reads only the fields of the flight model
         * that change in flight with no part added or lost: each engine's and
         * thruster's limiter, thrust, propellant mix and Isp at vacuum and at
         * sea level (an engine config switch rewrites these in place), each
         * gimbal's limiter and lock, each
         * part's drag model and, where its drag is read from its cubes, their
         * weights (deploying a panel, gear, chute or fairing moves them; a
         * deflecting fin moves its own too, with no drag read from them),
         * whether each part has its physics body yet (the game adds it after
         * the part, and its inertia is read off it), the closed fairings and
         * cargo bays it is inside, each wheel's deployment,
         * and whether each light, generator, converter, solar panel and rotor
         * motor is on, which the power rows state and no other field here moves
         * with.
         */
        private static ulong FlightModelKeyOf(Vessel vessel)
        {
            var key = new FlightModelKey();
            key.Add((ulong)vessel.persistentId);
            key.Add(vessel.mainBody != null ? vessel.mainBody.bodyName : null);
            foreach (var part in vessel.parts)
            {
                if (part == null)
                {
                    key.Add(0UL);
                    continue;
                }
                key.Add(part.flightID);
                key.Add((ulong)part.dragModel);
                key.Add(part.rb != null);
                EditorPhysicsRead.AddShielding(ref key, part);
                var cubes = part.DragCubes;
                if (cubes?.Cubes != null
                    && DragCubeBlend.FollowsWeights(EditorPhysicsRead.DragModelName(part.dragModel), cubes.None, cubes.Procedural))
                {
                    foreach (var cube in cubes.Cubes)
                    {
                        key.Add((double)cube.Weight);
                    }
                }
                var modules = part.Modules;
                for (var i = 0; i < modules.Count; i++)
                {
                    switch (modules[i])
                    {
                        case ModuleEngines engine:
                            key.Add((double)engine.thrustPercentage);
                            key.Add((double)engine.maxThrust);
                            AddIsp(ref key, engine.atmosphereCurve);
                            foreach (var propellant in engine.propellants)
                            {
                                key.Add(propellant.name);
                                key.Add((double)propellant.ratio);
                            }
                            break;
                        case ModuleGimbal gimbal:
                            key.Add((double)gimbal.gimbalLimiter);
                            key.Add(gimbal.gimbalLock);
                            break;
                        case ModuleRCS rcs:
                            key.Add((double)rcs.thrustPercentage);
                            key.Add((double)rcs.thrusterPower);
                            AddIsp(ref key, rcs.atmosphereCurve);
                            foreach (var propellant in rcs.propellants)
                            {
                                key.Add(propellant.name);
                                key.Add((double)propellant.ratio);
                            }
                            break;
                        case ModuleWheels.ModuleWheelDeployment deployment:
                            key.Add(deployment.stateString);
                            break;
                        case ModuleLight light:
                            key.Add(light.isOn);
                            break;
                        case ModuleGenerator generator:
                            key.Add(generator.isAlwaysActive || generator.generatorIsActive);
                            break;
                        case BaseConverter converter:
                            key.Add(converter.IsActivated);
                            break;
                        case ModuleDeployableSolarPanel panel:
                            key.Add((ulong)panel.deployState);
                            break;
                        case Expansions.Serenity.ModuleRoboticServoRotor rotor:
                            key.Add(rotor.servoIsMotorized && rotor.servoMotorIsEngaged && rotor.servoMotorLimit > 0f);
                            key.Add((double)rotor.rpmLimit);
                            break;
                    }
                }
            }
            return key.Value;
        }

        private static void AddIsp(ref FlightModelKey key, FloatCurve? curve)
        {
            if (curve == null)
            {
                key.Add(double.NaN);
                return;
            }
            key.Add((double)curve.Evaluate(0f));
            key.Add((double)curve.Evaluate(1f));
        }

        private static ChannelDeclaration Channel(
            string topic, SampleKind kind, bool absenceIsData = false, bool recordable = true, CommandRequirement[]? requires = null) => new ChannelDeclaration
        {
            Kind = kind,
            Requires = requires ?? Requirement.None,
            Topic = topic,
            Recordable = recordable,
            Delivery = Delivery.LossyLatest,
            Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            // Explicit retrofit, matching the DelayRole.Delayed default:
            // every vessel.* channel describes the vessel itself, so ground
            // learns about it at UT+delay like everything else vessel-sourced
            // (delay-architecture-resolution.md §3). Stated explicitly here
            // rather than relying on the default so this is provable, not
            // inferred from silence: see ChannelDeclaration.Delay's doc comment.
            // WarpChannel and CalendarChannel override it, and are the only callers that do.
            Delay = DelayRole.Delayed,
            AbsenceIsData = absenceIsData,
        };

        /// <summary>
        /// <c>time.warp</c>: this uplink's cadence and delivery, and one of the
        /// two channels on it that do not ride the delay clock.
        ///
        /// <para>Warp is a meta-state of the simulation, effectively the scene
        /// changing. <c>BuildGameMeta</c> stamps it <c>Source = "game"</c>, it
        /// is read with or without an active vessel, and it was never a reading
        /// taken aboard a craft, which is also why it is not recordable. A fact
        /// the whole simulation shares is vantage-independent by construction,
        /// so there is no signal delay for it to cross, and this is the read side
        /// finally agreeing with the write side: <c>time.setWarpIndex</c> is
        /// already declared instant on exactly that reasoning (see its
        /// <c>[SitrepCommand]</c> in <c>Sitrep.Contract/VesselCommands.cs</c>).</para>
        ///
        /// <para>Arriving on the vessel snapshot is a routing fact, not a
        /// provenance one, and routing is not what decides this.</para>
        ///
        /// <para>Named for the one topic it builds rather than generalised to a
        /// topic-taking factory on purpose: a helper the truenow-allowlist scan
        /// does not recognise by name contributes one match no matter how many
        /// channels ride it (see that file's known blind spot note), so a second
        /// delay-bypassing channel here has to declare itself and be counted.</para>
        /// </summary>
        private static ChannelDeclaration WarpChannel()
        {
            var declaration = Channel(VesselViewProvider.WarpTopic, SampleKind.Discrete, recordable: false);
            declaration.Delay = DelayRole.TrueNow;
            return declaration;
        }

        /// <summary>
        /// <c>time.calendar</c>: the second channel on this uplink that does not
        /// ride the delay clock, for the reason <see cref="WarpChannel"/> gives.
        ///
        /// <para>How long a day is on this install is a fact about the game, not
        /// about a craft. Delayed, it froze with the active vessel's link, and
        /// with no vessel at all (the Space Center, the tracking station with
        /// nothing selected) the comms backend reports no link, so the channel
        /// never published and a client formatted every UT with the stock
        /// six-hour day on an RSS install.</para>
        ///
        /// <para>Not recordable, like <c>time.warp</c>: <c>BuildGameMeta</c>
        /// stamps it <c>Source = "game"</c>, so it was never a reading taken
        /// aboard the craft, and a blackout recorder that dumped it would have
        /// the vessel report the game's own calendar back to the player.</para>
        /// </summary>
        private static ChannelDeclaration CalendarChannel()
        {
            var declaration = Channel(VesselViewProvider.CalendarTopic, SampleKind.Discrete, recordable: false);
            declaration.Delay = DelayRole.TrueNow;
            return declaration;
        }

        private static CommandDeclaration Command(string command, string subject = "") => new CommandDeclaration
        {
            Command = command,
            Subject = subject,
            Requires = GateDeclarations.For(command),
        };
    }
}
