using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Propagation;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>trackingStation.bodies</c> retrofit: the reference
    /// <see cref="ISitrepUplink"/>, proving the uplink contract fits
    /// the exact channel <c>GonogoBodiesServer</c> used to hand-wire.
    ///
    /// Only one line of actual wiring survives the retrofit:
    /// <see cref="SystemViewProvider.BuildSystemBodies"/> drops straight in
    /// as the <see cref="IUplinkHost.AddChannelSource"/> mapper argument,
    /// unchanged. No <see cref="ISnapshotSampler"/> is registered because
    /// <c>KspHost.Sample</c> already populates the raw <c>"bodies"</c>
    /// snapshot key unconditionally (see its own doc comment), a future
    /// uplink whose data isn't already on the snapshot is what
    /// <see cref="IUplinkHost.AddSampler"/> exists for.
    /// </summary>
    [SitrepUplink("system")]
    public sealed class SystemUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        /// <summary>
        /// Declares the <c>controlFrame</c> capability, with stock's own answer as
        /// its vanilla.
        ///
        /// <para>Declared by the uplink that owns <c>system.frame</c> rather than
        /// alongside the vessel capabilities, which is the contract's own rule: the
        /// channel and the capability behind it move together, so a reader looking
        /// for what answers this topic finds both in one place.</para>
        ///
        /// <para>Stock's map view really is body-centred with inertial axes, so
        /// this vanilla is a true answer rather than a stand-in, and a widget
        /// following the control frame has something to follow on an install with
        /// no n-body producer at all.</para>
        /// </summary>
        public void DeclareCapabilities(Kernel kernel) =>
            ControlFrameElection.RegisterCapability(kernel, _ => new StockControlFrameSource());

        /// <summary>
        /// The frame the game's navigation view is in: what the player is looking
        /// at, and what a widget set to follow the control frame resolves against.
        /// Beside <c>trackingStation.bodies</c> and <c>system.units</c> because it is the
        /// same kind of fact, one global reference the whole view is read in.
        /// </summary>
        public const string ControlFrameTopic = "system.frame";

        /// <summary>
        /// Puts the game's navigation view in a frame, so a command centre can
        /// move it to where a plan is being discussed rather than describing where
        /// it wants the operator to look.
        /// </summary>
        public const string SetControlFrameCommand = "system.frame.set";

        /// <summary>The mod's most recent log lines, so a bug report can carry them.</summary>
        public const string RecentLogCommand = "system.log.recent";

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "system",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SystemViewProvider.Topic,
                    Delivery = Delivery.LossyLatest,
                    /*
                     * trackingStation.bodies is a static structured channel: radii,
                     * gravitational parameters and atmospheres, which change
                     * when the game's body set does and essentially never
                     * during a flight. So the 30s keyframe is what this
                     * channel actually costs. The quantum is irrelevant, a
                     * structured payload is compared by value
                     * (Sitrep.Core.StructuralEquality) rather than against a
                     * deadband.
                     *
                     * Comparing the payload by REFERENCE would misfire here:
                     * BuildSystemBodies hands back a fresh Dictionary every
                     * call, so every sample would read as changed and this
                     * channel would re-emit at the ~1s sample cadence.
                     */
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Explicit retrofit: celestial-body ephemeris is a
                    // ground-side fact (known independent of any vessel's
                    // comms link, same class as scansat.available), so this
                    // is TrueNow, bypassing the delay clock. Nothing
                    // observably reads it yet, so this is a classification,
                    // not a behavior change.
                    Delay = DelayRole.TrueNow,
                },
                // trackingStation.catalog is not declared here. Each command centre is
                // sent its own, made of what it knows of each object, by the contact
                // plan source (ContactPlanSource.CatalogTopic).
                // target.available is not declared here. It is the active craft's
                // own list of what it knows of, assembled by the contact plan
                // source (ContactPlanSource.TargetsTopic).
                // system.frame -- what frame the game's navigation view is in.
                // TrueNow, because it is a ground-side fact about the player's own
                // screen rather than anything observed down a comms link: no delay
                // could apply to it, and delaying it would make a widget following
                // the control frame lag a change the operator made themselves.
                // It moves only when the operator moves it, so a view nobody is
                // touching costs the 30s keyframe and nothing else.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ControlFrameTopic,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.TrueNow,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
                // ksp.activeVessel -- which vessel the game is flying, identity
                // only. A change of active vessel is a scene change every centre
                // can see whatever the link to the new craft, so it is TrueNow
                // and needs no link. Carries no position, situation or distance.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SystemViewProvider.ActiveVesselTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                // ksp.switchableVessels -- the other vessels of the save the game
                // offers to switch to, identity only. Switching is a scene change
                // any centre can make, so the list is a fact about the save and
                // needs no link to any vessel: TrueNow. It changes only when a
                // vessel is launched, recovered or destroyed.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SystemViewProvider.SwitchableVesselsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                // ksp.revertAvailability -- whether the two stock in-flight
                // "revert" actions are available right now, for LaunchDirector's
                // revert-availability gating. A flight-scene game-state fact
                // (read from FlightDriver's static flags, the same ones KSP's
                // pause menu gates its revert buttons on), known independent of
                // any vessel's comms link, so TrueNow -- same class as
                // trackingStation.bodies. Two bools that only flip on launch/revert, so
                // the 30s keyframe floor is what the steady state costs.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SystemViewProvider.RevertTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                // game.dlc -- which KSP expansions are installed. A ground-side,
                // scene-independent game fact (the Meta.Dlc path): known
                // independent of any vessel's comms link, so TrueNow -- same
                // class as trackingStation.bodies/career.status. It effectively never
                // changes mid-session (an expansion isn't installed/uninstalled
                // while KSP runs), so the 30s keyframe floor is what the steady
                // state costs.
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SystemViewProvider.DlcTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
            },
            Commands = new List<CommandDeclaration>
            {
                // Presentation, not action: this designates how a readout is
                // drawn rather than actuating anything, and sends nothing
                // anywhere, so there is no light-time for it to ride. A frame
                // change that took minutes to apply would be a fiction about the
                // operator's own screen. Declared instant on the args type, not
                // here, so the client reads the same answer.
                new CommandDeclaration
                {
                    Command = SetControlFrameCommand,
                },
                // Reads what the game already logged, from the machine the player
                // is sitting at, so there is no light-time to ride.
                new CommandDeclaration
                {
                    Command = RecentLogCommand,
                },
                // Reads the body's own terrain, which is the same from anywhere,
                // so there is no light-time to ride.
                new CommandDeclaration
                {
                    Command = TerrainHeightsProvider.Command,
                },
                new CommandDeclaration
                {
                    Command = TerrainSiteSurveys.Command,
                },
            },
        };

        /// <summary>Mandatory health self-report (see <see cref="ISitrepUplink.Health"/>): a plain
        /// channel uplink is Healthy once it has registered without error.</summary>
        public UplinkHealth Health() => UplinkHealth.Healthy;

        /// <summary>
        /// A body's ground by the body's name, read from the game's own
        /// terrain. Null for a body the game does not have and for one with no
        /// terrain, such as a star or a gas giant.
        /// </summary>
        private static SiteBody? BodyOf(string name)
        {
            var bodies = FlightGlobals.Bodies;
            if (bodies == null)
            {
                return null;
            }

            foreach (var body in bodies)
            {
                if (body == null || body.bodyName != name)
                {
                    continue;
                }

                if (body.pqsController == null)
                {
                    return null;
                }

                return new SiteBody(
                    body.Radius,
                    body.ocean,
                    (latitude, longitude) => body.TerrainAltitude(latitude, longitude, allowNegative: true),
                    (latitude, longitude) => KspHost.BiomeAt(body, latitude, longitude));
            }

            return null;
        }

        private readonly TerrainSiteSurveys _siteSurveys = new TerrainSiteSurveys(
            BodyOf,
            () => System.Diagnostics.Stopwatch.GetTimestamp() / (double)System.Diagnostics.Stopwatch.Frequency);

        public void Register(IUplinkHost host)
        {
            // How far each body's elements are worth carrying forward. Same shape as
            // the craft-side resolver in VesselUplink and asked of the same election:
            // under stock nothing is elected over the two-body solver and every body
            // reports unbounded and analytic, which is what a fixed conic about a
            // fixed parent is. The kernel is reached at call time rather than
            // captured, because Register runs before capabilities resolve.
            SystemViewProvider.SetBodyHorizonSource(
                (bodyIndex, sampleUt) =>
                    PropagationElection.BodyHorizonFor(host.Kernel, bodyIndex, sampleUt));

            /* The published catalogue and the table the mod propagates from restate a body's orbit through one resolver, so the two cannot come to disagree about where it is. */
            Func<int, OrbitElements, double, OrbitElements?> bodyOrbit =
                (bodyIndex, orbit, sampleUt) =>
                    PropagationElection.BodyOrbitFor(host.Kernel, bodyIndex, orbit, sampleUt);
            SystemViewProvider.SetBodyOrbitSource(bodyOrbit);
            SilenceTracking.KspSystemTable.SetBodyOrbitSource(bodyOrbit);

            host.AddChannelSource(SystemViewProvider.Topic, SystemViewProvider.BuildSystemBodies);

            host.AddChannelSource(SystemViewProvider.RevertTopic, SystemViewProvider.BuildRevertAvailability);
            host.AddChannelSource(SystemViewProvider.ActiveVesselTopic, SystemViewProvider.BuildActiveVessel);
            host.AddChannelSource(SystemViewProvider.SwitchableVesselsTopic, SystemViewProvider.BuildSwitchableVessels);
            host.AddChannelSource(SystemViewProvider.DlcTopic, SystemViewProvider.BuildGameDlc);
            // Read through the election rather than off stock directly, which is
            // the whole point of the capability: an n-body producer elected over
            // stock answers this channel instead, and nothing here learns that it
            // did. The kernel is reached at call time rather than captured,
            // because Register runs before capabilities resolve.
            host.AddChannelSource(ControlFrameTopic, _ => BuildControlFrame(host.Kernel));
            // Through the same election as the read, so the source reporting the
            // view is the one that moves it.
            host.AddCommandHandler<SetControlFrameArgs, CommandResult>(
                SetControlFrameCommand,
                args => ControlFrameElection.Set(host.Kernel, args));

            host.AddCommandHandler<RecentLogArgs, CommandResult<RecentLog>>(
                RecentLogCommand,
                args => CommandResult<RecentLog>.Ok(LogTail.Shared.Snapshot(args.MaxLines)));

            host.AddCommandHandler<TerrainHeightsArgs, CommandResult<TerrainHeights>>(
                TerrainHeightsProvider.Command,
                args => TerrainHeightsProvider.Handle(args, name => BodyOf(name) is { } body ? body.Surface : null));

            host.AddCommandHandler<TerrainSiteRequest, CommandResult<TerrainSite>>(
                TerrainSiteSurveys.Command, _siteSurveys.Handle);
        }

        /// <summary>The frame the game's navigation view is in, flattened by <see cref="ControlFrameWire"/>.</summary>
        internal static Dictionary<string, object?>? BuildControlFrame(Kernel? kernel)
        {
            var frame = ControlFrameElection.Elected(kernel);
            if (frame == null)
            {
                // Nothing knows what the player is looking at. Null rather than a
                // frame with an unset kind, so a reader waiting for one is not
                // handed something that reads as an answer.
                return null;
            }

            return ControlFrameWire.Flatten(frame);
        }
    }
}
