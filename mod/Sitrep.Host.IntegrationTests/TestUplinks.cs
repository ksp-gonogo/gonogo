using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Science;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The integration-test project's own tiny <see cref="ISitrepUplink"/>,
    /// not a copy of <c>Gonogo.KSP.SystemUplink</c> (this project can't
    /// reference the net472/KSP-referencing <c>Gonogo.KSP</c> assembly at
    /// all, per this project's own csproj comment), but a few lines instead
    /// of the ~300-line hand-copied <c>ReplayBodiesServer</c> the previous
    /// design required. Registers two channels against the same
    /// <see cref="ChannelEngine"/> the production mod uses:
    ///
    /// <list type="bullet">
    /// <item><description><c>trackingStation.bodies</c>: the real retrofit, using
    /// <see cref="SystemViewProvider.BuildSystemBodies"/> verbatim, exercised
    /// by <see cref="ReplayToWebSocketEndToEndTests"/>'s payload-shape
    /// assertions.</description></item>
    /// <item><description><c>test.raw</c>: a trivial passthrough mapper
    /// (reads <c>snapshot.Values["raw"]</c>) used by the low-level
    /// engine-mechanics tests (rewind, zero-subscriber gating) that push
    /// arbitrary dictionaries through the pipeline without caring about the
    /// real trackingStation.bodies schema: proof the engine handles more than one
    /// registered channel at once.</description></item>
    /// </list>
    /// </summary>
    internal sealed class TestSystemUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string RawTopic = "test.raw";

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-system",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = SystemViewProvider.Topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = RawTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(SystemViewProvider.Topic, SystemViewProvider.BuildSystemBodies);
            host.AddChannelSource(RawTopic, RawPassthrough);
        }

        private static object? RawPassthrough(KspSnapshot? snapshot)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue("raw", out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot RawSnapshot(double ut, object? rawPayload)
        {
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?> { ["raw"] = rawPayload },
            };
        }
    }

    /// <summary>
    /// M1 Task 4a milestone test's KSP-free replica of
    /// <c>Gonogo.KSP.VesselUplink</c>: same cross-project rationale as
    /// <see cref="TestSystemUplink"/>'s own doc comment: this project
    /// cannot reference the net472 <c>Gonogo.KSP</c> assembly, so the
    /// manifest/wiring (17 channels + 17 commands, verbatim from the real
    /// uplink) is duplicated here against a trivial
    /// <see cref="NoOpVesselActuator"/> rather than the real
    /// <c>KspVesselActuator</c>. This milestone suite replays a real
    /// recording (snapshots + lifecycle events only: no client ever
    /// dispatches a command against it), so a no-op actuator is sufficient:
    /// what's under test here is the read pipeline (mapper -> channel ->
    /// courier -> transport -> client) for every declared channel, not
    /// command actuation (already covered by <c>VesselCommandProviderTests</c>
    /// and this project's own command-dispatch tests). <c>FakeVesselActuator</c>
    /// itself is `internal` to <c>Sitrep.Host.Tests</c> and unreachable from
    /// here for the same reason <c>Gonogo.KSP</c> is.
    /// </summary>
    internal sealed class TestVesselUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        private readonly IVesselActuator _actuator;

        public TestVesselUplink(IVesselActuator? actuator = null)
        {
            _actuator = actuator ?? new NoOpVesselActuator();
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "vessel",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                Channel(VesselViewProvider.IdentityTopic),
                Channel(VesselViewProvider.OrbitTopic),
                Channel(VesselViewProvider.OrbitTruthTopic),
                Channel(VesselViewProvider.FlightTopic),
                Channel(VesselViewProvider.AttitudeTopic),
                Channel(VesselViewProvider.ResourcesTopic),
                Channel(VesselViewProvider.ThermalTopic),
                Channel(VesselViewProvider.ControlTopic),
                Channel(VesselViewProvider.CommsTopic),
                Channel(VesselViewProvider.PropulsionTopic),
                Channel(VesselViewProvider.ManeuverTopic),
                Channel(VesselViewProvider.TargetTopic),
                Channel(VesselViewProvider.CrewTopic),
                Channel(VesselViewProvider.StructureTopic),
                Channel(VesselViewProvider.WarpTopic),
                Channel(VesselViewProvider.DockTopic),
                Channel(VesselViewProvider.SurfaceTopic),
            },
            Commands = new List<CommandDeclaration>
            {
                Command(VesselCommandProvider.SetSasCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetSasModeCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetRcsCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetGearCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetBrakesCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetLightsCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetAbortCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.SetThrottleCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                Command(VesselCommandProvider.StageCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.StructureTopic),
                Command(VesselCommandProvider.SetActionGroupCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ControlTopic),
                // F2: vessel.maneuver.* reclassified delayed:true (mirrors
                // Gonogo.KSP.VesselUplink's command-classification table).
                Command(VesselCommandProvider.ManeuverAddCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.ManeuverUpdateCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.ManeuverRemoveCommand, delay: DelayRole.Delayed, subject: VesselViewProvider.ManeuverTopic),
                Command(VesselCommandProvider.TargetSetCommand, delay: DelayRole.TrueNow, subject: VesselViewProvider.TargetTopic),
                Command(VesselCommandProvider.TargetClearCommand, delay: DelayRole.TrueNow, subject: VesselViewProvider.TargetTopic),
                Command(VesselCommandProvider.SetWarpIndexCommand, delay: DelayRole.TrueNow),
                Command(VesselCommandProvider.SetPausedCommand, delay: DelayRole.TrueNow),
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(VesselViewProvider.IdentityTopic, VesselViewProvider.BuildIdentityWire);
            host.AddChannelSource(VesselViewProvider.OrbitTopic, VesselViewProvider.BuildOrbitWire);
            host.AddChannelSource(VesselViewProvider.OrbitTruthTopic, VesselViewProvider.BuildOrbitTruthWire);
            host.AddChannelSource(VesselViewProvider.FlightTopic, VesselViewProvider.BuildFlightWire);
            host.AddChannelSource(VesselViewProvider.AttitudeTopic, VesselViewProvider.BuildAttitudeWire);
            host.AddChannelSource(VesselViewProvider.ResourcesTopic, VesselViewProvider.BuildResourcesWire);
            host.AddChannelSource(VesselViewProvider.ThermalTopic, VesselViewProvider.BuildThermalWire);
            host.AddChannelSource(VesselViewProvider.ControlTopic, VesselViewProvider.BuildControlWire);
            host.AddChannelSource(VesselViewProvider.CommsTopic, VesselViewProvider.BuildCommsWire);
            host.AddChannelSource(VesselViewProvider.PropulsionTopic, VesselViewProvider.BuildPropulsionWire);
            host.AddChannelSource(VesselViewProvider.ManeuverTopic, VesselViewProvider.BuildManeuverWire);
            host.AddChannelSource(VesselViewProvider.TargetTopic, VesselViewProvider.BuildTargetWire);
            host.AddChannelSource(VesselViewProvider.CrewTopic, VesselViewProvider.BuildCrewWire);
            host.AddChannelSource(VesselViewProvider.StructureTopic, VesselViewProvider.BuildStructureWire);
            host.AddChannelSource(VesselViewProvider.WarpTopic, VesselViewProvider.BuildWarpWire);
            host.AddChannelSource(VesselViewProvider.DockTopic, VesselViewProvider.BuildDockWire);
            host.AddChannelSource(VesselViewProvider.SurfaceTopic, VesselViewProvider.BuildSurfaceWire);

            host.AddSampler(new VesselEpochSampler(host));

            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetSasCommand, args => VesselCommandProvider.HandleSetSas(_actuator, args));
            host.AddCommandHandler<SetSasModeArgs, CommandResult>(VesselCommandProvider.SetSasModeCommand, args => VesselCommandProvider.HandleSetSasMode(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetRcsCommand, args => VesselCommandProvider.HandleSetRcs(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetGearCommand, args => VesselCommandProvider.HandleSetGear(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetBrakesCommand, args => VesselCommandProvider.HandleSetBrakes(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetLightsCommand, args => VesselCommandProvider.HandleSetLights(_actuator, args));
            host.AddCommandHandler<SetEnabledArgs, CommandResult>(VesselCommandProvider.SetAbortCommand, args => VesselCommandProvider.HandleSetAbort(_actuator, args));
            host.AddCommandHandler<SetThrottleArgs, CommandResult>(VesselCommandProvider.SetThrottleCommand, args => VesselCommandProvider.HandleSetThrottle(_actuator, args));
            host.AddCommandHandler<object?, CommandResult<int>>(VesselCommandProvider.StageCommand, args => VesselCommandProvider.HandleStage(_actuator, args));
            host.AddCommandHandler<SetActionGroupArgs, CommandResult>(VesselCommandProvider.SetActionGroupCommand, args => VesselCommandProvider.HandleSetActionGroup(_actuator, args));
            host.AddCommandHandler<AddManeuverNodeArgs, CommandResult<string>>(VesselCommandProvider.ManeuverAddCommand, args => VesselCommandProvider.HandleManeuverAdd(_actuator, args));
            host.AddCommandHandler<UpdateManeuverNodeArgs, CommandResult>(VesselCommandProvider.ManeuverUpdateCommand, args => VesselCommandProvider.HandleManeuverUpdate(_actuator, args));
            host.AddCommandHandler<RemoveManeuverNodeArgs, CommandResult>(VesselCommandProvider.ManeuverRemoveCommand, args => VesselCommandProvider.HandleManeuverRemove(_actuator, args));
            host.AddCommandHandler<SetTargetArgs, CommandResult>(VesselCommandProvider.TargetSetCommand, args => VesselCommandProvider.HandleTargetSet(_actuator, args));
            host.AddCommandHandler<object?, CommandResult>(VesselCommandProvider.TargetClearCommand, args => VesselCommandProvider.HandleTargetClear(_actuator, args));
            host.AddCommandHandler<SetWarpIndexArgs, CommandResult>(VesselCommandProvider.SetWarpIndexCommand, args => VesselCommandProvider.HandleSetWarpIndex(_actuator, args));
            host.AddCommandHandler<SetPausedArgs, CommandResult>(VesselCommandProvider.SetPausedCommand, args => VesselCommandProvider.HandleSetPaused(_actuator, args));
        }

        private static ChannelDeclaration Channel(string topic) => new ChannelDeclaration
        { Kind = SampleKind.Continuous,
            Topic = topic,
            Delivery = Delivery.LossyLatest,
            Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
        };

        private static CommandDeclaration Command(string command, DelayRole delay, string subject = "") => new CommandDeclaration
        {
            Command = command,
            Delay = delay,
            Subject = subject,
        };
    }

    /// <summary>
    /// KSP-free integration-test replica of <c>Gonogo.KSP.CareerUplink</c>,
    /// that assembly is net472/KSP-referencing and unreachable from this
    /// project, same cross-project rationale as <see cref="TestSystemUplink"/>'s
    /// own doc comment. Registers the <c>career.status</c> channel against
    /// <see cref="CareerViewProvider.BuildCareer"/> verbatim, so the
    /// domain wire-fixture generator can replay a career-mode recording
    /// through the real engine pipeline exactly like a live capture would.
    /// </summary>
    internal sealed class TestCareerUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-career",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = CareerViewProvider.Topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = CareerViewProvider.FacilitiesTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // The same declaration the real CareerUplink carries: the
                    // tiers are unreadable away from the space centre, and that
                    // has to reach the wire as silence, not as a tombstone.
                    NullIsUnreadable = true,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(CareerViewProvider.Topic, CareerViewProvider.BuildCareer);
            host.AddChannelSource(CareerViewProvider.FacilitiesTopic, CareerViewProvider.BuildFacilities);
        }
    }

    /// <summary>
    /// KSP-free integration-test replica of <c>Gonogo.KSP.ScienceCoreUplink</c>,
    /// same cross-project rationale as <see cref="TestSystemUplink"/>'s
    /// doc comment. Owns the <c>"science"</c> capability the way the real
    /// registrar does (declared in the two-pass capability pass, sourced from
    /// whichever backend the election picked, falling back to stock vanilla when
    /// the capability has not resolved), so the domain wire-fixture generator can
    /// replay a science-mode recording through the real engine pipeline exactly
    /// like a live capture would. Deployed science is on
    /// <see cref="TestBreakingGroundUplink"/>, as the real
    /// <c>Gonogo.KSP.BreakingGroundUplink</c> carries it.
    /// </summary>
    internal sealed class TestScienceUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        // No command handler is registered here (this suite replays recordings;
        // no client dispatches a science command against it), but the capability's
        // vanilla factory needs an actuator: see TestVesselUplink's "read pipeline
        // only" rationale.
        private sealed class NoopScienceActuator : IScienceActuator
        {
            public CommandResult DeployExperiment(string partId, string? experimentId) => CommandResult.Ok();
            public CommandResult TransmitExperiment(string partId, string? experimentId) => CommandResult.Ok();
            public CommandResult StartLab(string partId) => CommandResult.Ok();
            public CommandResult StopLab(string partId) => CommandResult.Ok();
        }

        private readonly IScienceActuator _actuator = new NoopScienceActuator();
        private readonly IScienceBackend _vanilla;
        private Kernel? _kernel;

        public TestScienceUplink() => _vanilla = new StockScienceBackend(_actuator);

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-science",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ScienceViewProvider.ExperimentsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ScienceViewProvider.LabTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void DeclareCapabilities(Kernel kernel) => ScienceElection.RegisterCapability(kernel, _actuator);

        public void Register(IUplinkHost host)
        {
            _kernel = host.Kernel;
            host.AddChannelSource(ScienceViewProvider.ExperimentsTopic, s => Backend().Experiments(s));
            host.AddChannelSource(ScienceViewProvider.LabTopic, s => Backend().Lab(s));
        }

        private IScienceBackend Backend() =>
            (_kernel != null ? ScienceElection.Elected(_kernel) : null) ?? _vanilla;
    }

    /// <summary>
    /// KSP-free integration-test replica of <c>Gonogo.KSP.PartsUplink</c>,
    /// same cross-project rationale as <see cref="TestSystemUplink"/>'s
    /// doc comment. Registers the <c>parts.power</c> channel against
    /// <see cref="PartsViewProvider"/>'s builder verbatim, so the domain
    /// wire-fixture generator can replay a parts-mode recording through the
    /// real engine pipeline exactly like a live capture would. The sibling
    /// <c>robotics.*</c> channels that used to live here moved to
    /// <see cref="TestBreakingGroundUplink"/> alongside the real
    /// <c>Gonogo.KSP.PartsUplink</c> -&gt; <c>Gonogo.KSP.BreakingGroundUplink</c> split.
    /// </summary>
    internal sealed class TestPartsUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-parts",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = PartsViewProvider.PowerTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(PartsViewProvider.PowerTopic, PartsViewProvider.BuildPower);
        }
    }

    /// <summary>
    /// KSP-free integration-test replica of the bundled, DLC-gated
    /// <c>Gonogo.KSP.BreakingGroundUplink</c>, same cross-project rationale as
    /// <see cref="TestSystemUplink"/>'s doc comment (this project can't
    /// reference the net472/KSP-referencing <c>Gonogo.KSP</c> assembly).
    /// Registers the <c>robotics.servos</c>/<c>robotics.available</c> channels
    /// and the per-station <c>deployed.station.&lt;guid&gt;.report</c> namespace
    /// against <see cref="BreakingGroundViewProvider"/>'s builders verbatim, so the
    /// domain wire-fixture generator can replay a robotics/deployed-science
    /// recording through the real engine pipeline exactly like a live
    /// capture would. No command handlers: this suite replays recordings
    /// (snapshots + lifecycle events only), no client ever dispatches a
    /// robotics command against it, same "read pipeline only" rationale as
    /// <see cref="TestVesselUplink"/>'s doc comment. Always registers as
    /// though Serenity were installed: the DLC-presence gate itself is real
    /// KSP-side logic (<c>Gonogo.KSP.BreakingGroundUplink.Register</c>), out
    /// of reach for this KSP-free project.
    /// </summary>
    internal sealed class TestBreakingGroundUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-breaking-ground",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = BreakingGroundViewProvider.RoboticsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = BreakingGroundViewProvider.RoboticsAvailableTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(BreakingGroundViewProvider.RoboticsTopic, BreakingGroundViewProvider.BuildRobotics);
            host.AddChannelSource(BreakingGroundViewProvider.RoboticsAvailableTopic, BreakingGroundViewProvider.BuildRoboticsAvailable);

            _host = host;
            _stations = host.RegisterDynamicNamespace(BreakingGroundViewProvider.StationPrefix, new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Delivery = Delivery.LossyLatest,
                Delay = DelayRole.Delayed,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                PerVesselNode = true,
            });
            host.AddSampledSource(CaptureStations, HandleStations, BreakingGroundViewProvider.StationPrefix);
        }

        private IUplinkHost? _host;
        private IDynamicChannelSource? _stations;

        /// <summary>
        /// Mirrors <c>Gonogo.KSP.BreakingGroundUplink.CaptureStationsOnMain</c>: each
        /// station's payload, and the link its controller vessel reports. The link is
        /// read from <c>stationOneWay</c> and <c>stationConnected</c> keys a test
        /// authors on a station's experiment, where production reads the vessel.
        /// </summary>
        internal object? CaptureStations(KspSnapshot? snapshot)
        {
            var stations = BreakingGroundViewProvider.BuildStations(snapshot);
            if (stations == null || snapshot == null)
            {
                return null;
            }

            var links = new Dictionary<string, (double? OneWay, bool? Connected)>(StringComparer.Ordinal);
            if (snapshot.Values.TryGetValue("deployedScience", out var raw) && raw is IEnumerable<object?> list)
            {
                foreach (var item in list)
                {
                    if (item is IDictionary<string, object?> entry
                        && entry.TryGetValue("stationId", out var id) && id is string stationId)
                    {
                        links[stationId] = (
                            entry.TryGetValue("stationOneWay", out var d) && d is double dd ? dd : (double?)null,
                            entry.TryGetValue("stationConnected", out var c) && c is bool cb ? cb : (bool?)null);
                    }
                }
            }

            var tick = new StationsTick { Ut = snapshot.Ut };
            foreach (var pair in stations)
            {
                links.TryGetValue(pair.Key, out var link);
                tick.Rows.Add(new StationRow { Id = pair.Key, Payload = pair.Value, OneWay = link.OneWay, Connected = link.Connected });
            }
            return tick;
        }

        private sealed class StationsTick
        {
            public double Ut { get; set; }
            public List<StationRow> Rows { get; } = new List<StationRow>();
        }

        private sealed class StationRow
        {
            public string Id { get; set; } = "";
            public Dictionary<string, object?> Payload { get; set; } = new Dictionary<string, object?>();
            public double? OneWay { get; set; }
            public bool? Connected { get; set; }
        }

        /// <summary>Mirrors <c>Gonogo.KSP.BreakingGroundUplink.HandleStationsOnCourier</c>.</summary>
        internal void HandleStations(object? captured)
        {
            if (captured is not StationsTick tick || _stations == null)
            {
                return;
            }

            foreach (var row in tick.Rows)
            {
                if (row.OneWay.HasValue)
                {
                    _host?.SetVesselDelay(row.Id, row.OneWay.Value);
                }
                if (row.Connected.HasValue)
                {
                    _host?.SetVesselConnectivity(row.Id, row.Connected.Value);
                }
                _stations.Publisher(row.Id + BreakingGroundViewProvider.StationReportSuffix).Publish(row.Payload, tick.Ut);
            }
        }
    }

    /// <summary>
    /// Exercises the SERVER-SIDE reveal gate (spec-streaming-delay-model §4 /
    /// §7.3 Steps 1–3). Declares three channels spanning the delay roles a raw
    /// (non-SDK) client sees over the wire:
    /// <list type="bullet">
    /// <item><description><c>comms.delay</c>: the delay authority. Its
    /// <see cref="CommsDelay"/> payload sets the one-way delay the gate applies
    /// to every Delayed channel. Declared TrueNow here, unlike production, so a
    /// test can watch the authority land on the tick that set it; production
    /// declares the readout Delayed, and <see cref="TestCommsCoreUplink"/> is
    /// the fixture that mirrors that.</description></item>
    /// <item><description><c>rev.delayed</c>: Delayed; withheld until its UT
    /// crosses the reveal horizon (now − delay).</description></item>
    /// <item><description><c>rev.truenow</c>: TrueNow; revealed live regardless
    /// of the delay.</description></item>
    /// </list>
    /// All three are pull channels reading the tick snapshot's Values bag, so a
    /// test drives them purely through <c>TickAndWait</c>.
    /// </summary>
    internal sealed class RevealGateTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayedTopic = "rev.delayed";
        public const string TrueNowTopic = "rev.truenow";

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "reveal-gate-test", Name = "reveal-gate-test test uplink",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = TrueNowTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(ChannelEngine.CommsDelayTopic, MapDelay);
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));
            host.AddChannelSource(TrueNowTopic, snapshot => Read(snapshot, "truenow"));
        }

        private static object? MapDelay(KspSnapshot? snapshot)
        {
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        /// <summary>Build a tick snapshot. Any argument left null is simply absent from the Values bag (its channel emits nothing that tick).</summary>
        public static KspSnapshot Snapshot(double ut, double? delay = null, double? delayed = null, double? trueNow = null)
        {
            var values = new Dictionary<string, object?>();
            if (delay.HasValue)
            {
                values["delay"] = delay.Value;
            }
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            if (trueNow.HasValue)
            {
                values["truenow"] = trueNow.Value;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }
    }

    /// <summary>
    /// KSP-FREE integration-test replica of the bundled
    /// <c>Gonogo.KSP.CommsCoreUplink</c>, that assembly is net472/KSP-
    /// referencing and unreachable from this project (same cross-project
    /// rationale as <see cref="TestSystemUplink"/>'s doc comment), and it
    /// hard-references <c>Gonogo.KSP.CommNetBackend</c> (a live-KSP
    /// <see cref="ICommsBackend"/>) as its vanilla factory. Everything else
    /// the real uplink does is KSP-independent and reused verbatim here:
    /// <list type="bullet">
    /// <item>it owns the exclusive <c>"comms"</c> capability via
    /// <see cref="CommsElection.RegisterCapability"/> (the two-pass
    /// <see cref="IUplinkCapabilityDeclarer"/> path), but backed by a
    /// synthetic <see cref="FakeCommsBackend"/> that supplies hop geometry
    /// instead of the live CommNet backend;</item>
    /// <item>it declares <c>comms.delay</c> as a delayed channel, exactly as
    /// the real uplink does, and sources
    /// it from the core <see cref="SignalDelay.Compute"/> signal delay math over
    /// the elected backend's <see cref="CommsPath"/>: gonogo's own
    /// computation, resolved every tick via
    /// <c>Kernel.Query&lt;ICommsBackend&gt;</c>, exactly as the real uplink's
    /// <c>CaptureOnMain</c> does.</item>
    /// </list>
    ///
    /// <para>Only <c>comms.delay</c> is declared here: it is the single
    /// <c>comms.*</c> payload <see cref="Sitrep.Contract.Serialization.JsonWriter"/>
    /// can serialize to the wire today (the other comms payload POCOs,
    /// <see cref="CommsConnectivity"/> etc.: have no wire flatten and are
    /// covered at the contract/election level, see
    /// <c>CommsCoreEndToEndTests</c>). It is also the one channel that drives
    /// the server-side reveal gate (<see cref="ChannelEngine"/>'s
    /// <c>RefreshSignalDelayFromCapability</c> reads exactly this registered
    /// source every tick), so it is the meaningful end-to-end comms surface.</para>
    /// </summary>
    internal sealed class TestCommsCoreUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayTopic = ChannelEngine.CommsDelayTopic;

        private readonly double? _hopDistanceMeters;
        private readonly SignalDelayConfig _config;
        private Kernel? _kernel;

        /// <param name="hopDistanceMeters">
        /// One-hop distance the synthetic backend reports to KSC. Null models a
        /// backend that can't supply per-hop geometry (SignalDelay then yields
        /// <see cref="CommsDelaySource.None"/>).
        /// </param>
        /// <param name="signalDelayEnabled">
        /// Whether the core SignalDelay capability is flag-enabled (§3). Off ⇒
        /// <c>comms.delay</c> is 0 / <see cref="CommsDelaySource.None"/>.
        /// </param>
        public TestCommsCoreUplink(double? hopDistanceMeters, bool signalDelayEnabled)
        {
            _hopDistanceMeters = hopDistanceMeters;
            _config = signalDelayEnabled
                ? new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 }
                : SignalDelayConfig.Off();
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-comms", Name = "test-comms test uplink",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayTopic,
                    Delivery = Delivery.LossyLatest,
                    // Delayed and non-recordable, matching production
                    // CommsCoreUplink. This uplink exists to be the real one's
                    // stand-in, so a TrueNow here would make every test that
                    // reads it a test of a channel the mod does not ship.
                    Delay = DelayRole.Delayed,
                    Recordable = false,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void DeclareCapabilities(Kernel kernel) =>
            CommsElection.RegisterCapability(kernel, _ => new FakeCommsBackend("commnet", _hopDistanceMeters));

        public void Register(IUplinkHost host)
        {
            _kernel = host.Kernel;
            host.AddChannelSource(DelayTopic, MapDelay);
        }

        private object? MapDelay(KspSnapshot? snapshot)
        {
            var backend = _kernel != null ? CommsElection.Elected(_kernel) : null;
            if (backend == null)
            {
                return null;
            }
            var path = backend.Path(null);
            return SignalDelay.Compute(
                _config,
                path,
                "game");
        }

        /// <summary>
        /// The one-way signal delay (seconds) the core <see cref="SignalDelay"/>
        /// math produces for this uplink's synthetic hop geometry at real
        /// light-speed: the exact value a test asserts <c>comms.delay</c>
        /// carries on the wire.
        /// </summary>
        public double ExpectedOneWaySeconds =>
            (_hopDistanceMeters ?? 0.0) / SignalDelay.SpeedOfLightMetersPerSecond;

        /// <summary>
        /// KSP-free <see cref="ICommsBackend"/>: supplies exactly the shared
        /// readouts both real backends honour (§6), with a single ground-hop
        /// carrying the injected distance so <see cref="SignalDelay"/> has real
        /// geometry to integrate over.
        /// </summary>
        internal sealed class FakeCommsBackend : ICommsBackend
        {

        public bool? StillCarriesTo(object? vessel, string nodeId) => null;
            private readonly double? _hopDistanceMeters;

            public FakeCommsBackend(string id, double? hopDistanceMeters)
            {
                ProviderId = id;
                _hopDistanceMeters = hopDistanceMeters;
            }

            public string ProviderId { get; }

            public CommsConnectivity Connectivity() => new CommsConnectivity
            {
                Connected = true,
                ControlSource = CommsControlSource.Full,
                HasLocalControl = true,
            };

            public CommsSignal Signal() => new CommsSignal
            {
                Strength = 0.87,
            };

            public CommsControl ControlState() => new CommsControl
            {
                Level = CommsControlStateKind.Full,
            };

            public CommsPath Path(object? vessel) => new CommsPath
            {
                Hops = new List<CommsHop>
                {
                    new CommsHop
                    {
                        From = "vessel",
                        To = "kerbin-ksc",
                        Kind = CommsHopKind.Home,
                        DistanceMeters = _hopDistanceMeters,
                    },
                },
            };

            public CommsNetwork Network(object? vessel) => new CommsNetwork
            {
                Meta = new PayloadMeta { Source = "game" },
            };

            // Routes nowhere, for the same reason as the occlusion model below:
            // this fixture's subject matter is the delay/reveal gate, and the
            // node-to-node route feeds the command-centre matrix instead.
            public IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to) => null;

            // Occludes at the bare radius, matching what a backend that has no
            // opinion declares. Nothing in this fixture's delay/reveal-gate
            // subject matter reads it; it is here because the shared shape
            // requires every backend to name its geometry.
            public ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to) => CommsReachModels.Unknown;

            public CommsNodeHandle? ControlPathTerminus(object? vessel) => null;

            public ICommsOcclusionModel OcclusionModel() => CommsOcclusionModels.Unknown;

            public ICommsDegradeModel DegradeModel() => CommsDegradeModels.Unknown;
        }
    }

    /// <summary>
    /// Registers <c>comms.delay</c> exactly the way the bundled
    /// <c>Gonogo.KSP.CommsCoreUplink</c> does in production, via a
    /// <see cref="IUplinkHost.Publisher"/> plus a capture-on-main /
    /// handle-on-Courier <see cref="IUplinkHost.AddSampledSource"/>, declared
    /// <see cref="DelayRole.TrueNow"/>: not via
    /// <see cref="IUplinkHost.AddChannelSource"/> (the shape every other
    /// reveal-gate test uplink used, which happened to be the only shape
    /// <c>RefreshSignalDelayFromCapability</c> could read). This is the
    /// test-vs-production divergence that hid the reveal-gate bug: with this
    /// production shape, the reveal gate's delay authority was never set, so
    /// Delayed channels were delivered live despite a non-zero computed delay.
    ///
    /// <para>The delay authority is also advertised to the engine via
    /// <see cref="IUplinkHost.SetSignalDelaySource"/>: the fix's
    /// subscription-independent, main-thread server-side seam, mirroring the
    /// real uplink. The Delayed channel is a plain pull source; the bug is in
    /// how the delay authority reaches the gate, independent of the delayed
    /// channel's own registration.</para>
    /// </summary>
    internal sealed class ProdShapeCommsRevealUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayedTopic = "prodrev.delayed";

        private IChannelPublisher? _delay;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "prod-shape-comms-reveal", Name = "prod-shape-comms-reveal test uplink",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            _delay = host.Publisher(ChannelEngine.CommsDelayTopic);
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));

            // Production shape: comms.delay is computed on the main thread and
            // published from the Courier handle: the exact CommsCoreUplink
            // seam. Subscription-gated on comms.delay's own topic, like the real
            // uplink's comms.* prefix set.
            host.AddSampledSource(CaptureDelay, HandleDelay, ChannelEngine.CommsDelayTopic);

            // The fix: advertise the delay authority to the engine's reveal gate
            // via the subscription-independent server-side seam, computed on the
            // main thread every tick: mirrors CommsCoreUplink.
            host.SetSignalDelaySource(ComputeDelay);
        }

        private static CommsDelay? ComputeDelay(KspSnapshot? snapshot)
        {
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        private object? CaptureDelay(KspSnapshot? snapshot)
        {
            var delay = ComputeDelay(snapshot);
            return delay == null ? null : (object?)new DelayCapture { Ut = snapshot?.Ut ?? 0.0, Delay = delay };
        }

        private void HandleDelay(object? captured)
        {
            if (captured is DelayCapture bundle)
            {
                _delay?.Publish(bundle.Delay, bundle.Ut);
            }
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot Snapshot(double ut, double? delay = null, double? delayed = null)
        {
            var values = new Dictionary<string, object?>();
            if (delay.HasValue)
            {
                values["delay"] = delay.Value;
            }
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }

        private sealed class DelayCapture
        {
            public double Ut;
            public CommsDelay Delay = new();
        }
    }

    /// <summary>
    /// Two role-carrying channels for the full-chain delay proof
    /// (<c>RevealGateTests.FullChainDelayOverRealBackendComputedDelay</c>):
    /// deliberately without a <c>comms.delay</c> channel of its own, so the
    /// delay authority is owned solely by <see cref="TestCommsCoreUplink"/>
    /// (whose value the reveal gate computes from real hop geometry). A
    /// <c>vessel.*</c>-shaped Delayed channel plus a <c>time.warp</c>-shaped
    /// TrueNow channel, both sourced from the tick snapshot's Values bag.
    /// </summary>
    internal sealed class DelayRolesTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayedTopic = "vessel.flight";
        public const string TrueNowTopic = "time.warp";

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "test-delay-roles", Name = "test-delay-roles test uplink",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = TrueNowTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));
            host.AddChannelSource(TrueNowTopic, snapshot => Read(snapshot, "truenow"));
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot Snapshot(double ut, double? delayed = null, double? trueNow = null)
        {
            var values = new Dictionary<string, object?>();
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            if (trueNow.HasValue)
            {
                values["truenow"] = trueNow.Value;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }
    }

    /// <summary>
    /// Freeze-on-disconnect reveal-gate test uplink: mirrors
    /// <see cref="ProdShapeCommsRevealUplink"/>'s PRODUCTION-shape delay
    /// registration (subscription-independent <see cref="IUplinkHost.SetSignalDelaySource"/>)
    /// and adds the CONNECTED/DISCONNECTED authority via
    /// <see cref="IUplinkHost.SetConnectivitySource"/>, exactly as the bundled
    /// <c>Gonogo.KSP.CommsCoreUplink</c> does. Declares:
    /// <list type="bullet">
    /// <item><c>comms.delay</c>: the delay authority, declared TrueNow here
    /// (production declares it Delayed) and emitted on the wire so a test can
    /// prove a TrueNow channel keeps flowing during an outage.</item>
    /// <item><c>freeze.truenow</c>: TrueNow; a second live-through-outage
    /// proof carrying a plain double.</item>
    /// <item><c>freeze.delayed</c>: Delayed; the channel that must freeze
    /// (withheld, never revealed) while the link is down.</item>
    /// </list>
    /// The tick snapshot carries <c>connected</c> (bool), <c>delay</c>,
    /// <c>delayed</c>, <c>truenow</c>: any omitted key leaves that source
    /// emitting nothing / the connectivity state unchanged.
    /// </summary>
    internal sealed class FreezeGateTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayedTopic = "freeze.delayed";
        public const string TrueNowTopic = "freeze.truenow";

        // The connectivity MetaTopic: Delayed, but FREEZE-EXEMPT in the engine
        // (matched by topic name against ChannelEngine.ConnectivityMetaTopic). It
        // carries a CommsLink payload whose Connected mirrors the tick's
        // `connected` value, exactly as the bundled CommsCoreUplink's link
        // publisher does. A test proves its disconnect edge is REVEALED through a
        // blackout at now-delay while DelayedTopic freezes.
        public const string LinkTopic = ChannelEngine.ConnectivityMetaTopic;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "freeze-gate-test", Name = "freeze-gate-test test uplink",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = TrueNowTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = LinkTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(ChannelEngine.CommsDelayTopic, MapDelay);
            host.AddChannelSource(TrueNowTopic, snapshot => Read(snapshot, "truenow"));
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));
            host.AddChannelSource(LinkTopic, MapLink);

            // Production-shape, subscription-independent server-side seams.
            host.SetSignalDelaySource(ComputeDelay);
            host.SetConnectivitySource(ComputeConnected);
        }

        // The MetaTopic payload: a CommsLink whose Connected mirrors the tick's
        // `connected` value. Emits nothing until a `connected` value is present,
        // so a test can control exactly when the link channel starts reporting.
        private static object? MapLink(KspSnapshot? snapshot)
        {
            var connected = ComputeConnected(snapshot);
            if (connected == null)
            {
                return null;
            }
            return new CommsLink
            {
                Connected = connected.Value,
                Meta = new PayloadMeta { Source = "game" },
            };
        }

        private static CommsDelay? ComputeDelay(KspSnapshot? snapshot)
        {
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        private static object? MapDelay(KspSnapshot? snapshot) => ComputeDelay(snapshot);

        private static bool? ComputeConnected(KspSnapshot? snapshot)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue("connected", out var value) || value == null)
            {
                return null;
            }
            return Convert.ToBoolean(value);
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot Snapshot(double ut, bool? connected = null, double? delay = null, double? delayed = null, double? trueNow = null)
        {
            var values = new Dictionary<string, object?>();
            if (connected.HasValue)
            {
                values["connected"] = connected.Value;
            }
            if (delay.HasValue)
            {
                values["delay"] = delay.Value;
            }
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            if (trueNow.HasValue)
            {
                values["truenow"] = trueNow.Value;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }
    }

    /// <summary>
    /// Same shape as <see cref="FreezeGateTestUplink"/>, for exactly one test
    /// (<c>RevealGateTests.ConnectivityMetaTopicRevealsDisconnectEdgeThroughFreeze</c>)
    /// that needs to assert the connectivity MetaTopic's disconnect edge
    /// reveals at its correct <c>_lastConnectedDelaySeconds</c> horizon, not
    /// early. <see cref="FreezeGateTestUplink"/> itself can't be used for that:
    /// it registers <c>comms.delay</c> via both <c>host.SetSignalDelaySource</c>
    /// (Path 1, the production-shape authoritative source) and
    /// <c>host.AddChannelSource(ChannelEngine.CommsDelayTopic, ...)</c> (Path 2,
    /// the legacy pull-style fallback <c>RefreshSignalDelayFromCapability</c>
    /// keeps for uplinks that only register that way), so on the very tick
    /// the delay collapses (disconnect), <c>ChannelEngine.CaptureSignalDelay</c>
    /// runs twice with the tick's incoming value: the first call correctly
    /// snapshots the outgoing (pre-collapse) delay into
    /// <c>_lastConnectedDelaySeconds</c>, but the second call re-snapshots
    /// using the value the first call just wrote, which is already the new,
    /// collapsed one: clobbering it back to 0 before <c>RevealDelayFor</c>
    /// ever reads it. The three other <see cref="FreezeGateTestUplink"/>-based
    /// tests never notice (none of them assert reveal timing on a channel
    /// whose delay changes mid-run), and production's real
    /// <c>Gonogo.KSP.CommsCoreUplink</c> never double-registers (it delivers
    /// <c>comms.delay</c>/<c>comms.link</c> via <c>AddSampledSource</c>, using
    /// <c>SetSignalDelaySource</c>/<c>SetConnectivitySource</c> purely as the
    /// gate-authority seam): so this dual-registration quirk is a property
    /// of that one shared test fixture, not a reachable production bug. This
    /// uplink is the fixture-side fix: it keeps Path 1 (matching production)
    /// and drops the redundant Path 2 registration for <c>comms.delay</c>,
    /// harmless here since the one test using it never subscribes to
    /// <c>comms.delay</c> itself, only <c>freeze.delayed</c> and
    /// <c>comms.link</c>.
    /// </summary>
    internal sealed class ConnectivityHorizonTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string DelayedTopic = "freeze.delayed";
        public const string LinkTopic = ChannelEngine.ConnectivityMetaTopic;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "connectivity-horizon-test",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = LinkTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));
            host.AddChannelSource(LinkTopic, MapLink);

            // Production-shape, subscription-independent server-side seams:
            // Path 1 ONLY for comms.delay (no AddChannelSource counterpart),
            // matching Gonogo.KSP.CommsCoreUplink's actual registration and
            // avoiding the double-CaptureSignalDelay-per-tick this fixture
            // exists to sidestep (see this class's own doc comment).
            host.SetSignalDelaySource(ComputeDelay);
            host.SetConnectivitySource(ComputeConnected);
            host.SetPathBreakSource(ComputeBreak);
        }

        /// <summary>
        /// The drop event, raised on the tick whose snapshot carries
        /// <c>breakOut</c>: how far out along the route, in light-seconds, a hop
        /// stopped carrying. Silent on every other tick, so every fixture that
        /// never sets it is byte-for-byte unaffected.
        ///
        /// <para>Deliberately takes the position as a number rather than running
        /// <c>PathBreakWatch</c> over a fabricated <c>CommsPath</c>: what this
        /// fixture is for is the engine seam, main-thread capture through the
        /// tick job to <c>INetwork.DropPath</c> and out to what the socket does
        /// or does not carry. Deriving the position from geometry is
        /// <c>PathBreakWatchTests</c>' job, and putting it here too would give a
        /// wire test two unrelated reasons to fail.</para>
        /// </summary>
        private static IReadOnlyList<PathBreak>? ComputeBreak(KspSnapshot? snapshot, double ut)
        {
            var raw = Read(snapshot, "breakOut");
            if (raw == null)
            {
                return null;
            }
            // The active craft's node unless the snapshot names another, so a
            // fixture can break a fleet vessel's route and leave the rest alone.
            var node = Read(snapshot, "breakNode") as string ?? ChannelEngine.NodeId;
            return new[] { new PathBreak(node, ut, Convert.ToDouble(raw)) };
        }

        private static object? MapLink(KspSnapshot? snapshot)
        {
            var connected = ComputeConnected(snapshot);
            if (connected == null)
            {
                return null;
            }
            return new CommsLink
            {
                Connected = connected.Value,
                Meta = new PayloadMeta { Source = "game" },
            };
        }

        private static CommsDelay? ComputeDelay(KspSnapshot? snapshot)
        {
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        private static bool? ComputeConnected(KspSnapshot? snapshot)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue("connected", out var value) || value == null)
            {
                return null;
            }
            return Convert.ToBoolean(value);
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot Snapshot(
            double ut,
            bool? connected = null,
            double? delay = null,
            double? delayed = null,
            double? breakOut = null)
        {
            var values = new Dictionary<string, object?>();
            if (connected.HasValue)
            {
                values["connected"] = connected.Value;
            }
            if (delay.HasValue)
            {
                values["delay"] = delay.Value;
            }
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            if (breakOut.HasValue)
            {
                values["breakOut"] = breakOut.Value;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }
    }

    /// <summary>
    /// Trivial no-op <see cref="IVesselActuator"/> for <see cref="TestVesselUplink"/>,
    /// every call succeeds and does nothing observable. Sufficient for this
    /// project's replay-driven tests, none of which dispatch a vessel command
    /// against the real recording (it contains only snapshots/lifecycle
    /// events: see <see cref="TestVesselUplink"/>'s own doc comment).
    /// </summary>
    internal sealed class NoOpVesselActuator : IVesselActuator
    {
        public CommandResult SetSas(bool enabled) => CommandResult.Ok();
        public CommandResult SetSasMode(SasMode mode) => CommandResult.Ok();
        public CommandResult SetRcs(bool enabled) => CommandResult.Ok();
        public CommandResult SetPrecisionControl(bool enabled) => CommandResult.Ok();
        public CommandResult SetGear(bool enabled) => CommandResult.Ok();
        public CommandResult SetBrakes(bool enabled) => CommandResult.Ok();
        public CommandResult SetLights(bool enabled) => CommandResult.Ok();
        public CommandResult SetAbort(bool enabled) => CommandResult.Ok();
        public CommandResult SetThrottle(double value) => CommandResult.Ok();
        public CommandResult SetFlyByWire(bool enabled) => CommandResult.Ok();
        public CommandResult HoldFlyByWire() => CommandResult.Ok();
        public CommandResult SetControlAxes(SetControlAxesArgs axes) => CommandResult.Ok();
        public CommandResult<int> Stage() => CommandResult<int>.Ok(1);
        public CommandResult SetActionGroup(int group, bool state) => CommandResult.Ok();
        public CommandResult<string> AddManeuverNode(double ut, double prograde, double normal, double radialOut) =>
            CommandResult<string>.Ok("node-1");
        public CommandResult UpdateManeuverNode(string nodeId, double ut, double prograde, double normal, double radialOut) => CommandResult.Ok();
        public CommandResult RemoveManeuverNode(string nodeId) => CommandResult.Ok();
        public CommandResult SetTarget(TargetKind kind, string? vesselId, int? bodyIndex, double? lat, double? lon, uint? partId) => CommandResult.Ok();
        public CommandResult ClearTarget() => CommandResult.Ok();
        public CommandResult SetWarp(int index) => CommandResult.Ok();
        public CommandResult SetPause(bool paused) => CommandResult.Ok();
    }

    /// <summary>
    /// Exercises <see cref="IUplinkHost.RegisterDynamicNamespace"/>: the
    /// contract's dynamic-topic mechanism. Registers
    /// one dynamic namespace (<see cref="Prefix"/>) with a template
    /// declaration, then lets a test publish to any runtime-computed
    /// sub-topic under it via <see cref="PublishTo"/> without that sub-topic
    /// ever appearing in <see cref="Manifest"/>.
    /// </summary>
    internal sealed class DynamicNamespaceTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Prefix = "dyn.";

        private IDynamicChannelSource? _source;

        // THREAD-SAFE: OnSubscribed's callback runs on the Courier thread;
        // a test asserts on this from its own async/test thread.
        private readonly ConcurrentQueue<string> _subscribeNotifications = new ConcurrentQueue<string>();

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "dyn-test",
            Version = "1.0.0",
        };

        public void Register(IUplinkHost host)
        {
            _source = host.RegisterDynamicNamespace(Prefix, new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            // Gap A structural proof (terminal-integrity adversarial
            // review): records every topic OnSubscribed fires for, so a
            // test can assert it fires once per INDIVIDUAL session
            // subscribe, not once per aggregate 0->1 transition -- entirely
            // via this push seam, never by reading the engine's
            // Courier-thread-only subscription registry.
            _source.OnSubscribed(topic => _subscribeNotifications.Enqueue(topic));
        }

        /// <summary>Publish to <c>Prefix + subTopic</c>: the sub-topic need not have been used before.</summary>
        public void PublishTo(string subTopic, object? payload, double ut) =>
            (_source ?? throw new InvalidOperationException("Register was never called")).Publisher(subTopic).Publish(payload, ut);

        /// <summary>Every topic <c>OnSubscribed</c> has fired for so far, in order.</summary>
        public string[] SubscribeNotifications => _subscribeNotifications.ToArray();
    }

    /// <summary>
    /// Exercises the F1-hardening Fix #3 subscription gate on the
    /// capture-on-main / handle-on-Courier seam
    /// (<see cref="IUplinkHost.AddSampledSource(System.Func{KspSnapshot?, object?}, System.Action{object?}, string[])"/>).
    /// Registers ONE channel (<see cref="Topic"/>) and a sampled source that
    /// declares that topic as its produced prefix, then publishes the tick's
    /// UT through it. <see cref="CaptureCount"/> counts how many times the
    /// main-thread capture actually ran: expected to stay 0 while nothing is
    /// subscribed and increment only once a subscriber exists.
    /// </summary>
    internal sealed class SampledGateTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Topic = "sampled.gate";

        private int _captureCount;
        private IChannelPublisher? _publisher;

        public int CaptureCount => System.Threading.Volatile.Read(ref _captureCount);

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "sampled-gate",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = Topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            _publisher = host.Publisher(Topic);
            host.AddSampledSource(Capture, Handle, Topic);
        }

        private object? Capture(KspSnapshot? snapshot)
        {
            System.Threading.Interlocked.Increment(ref _captureCount);
            return snapshot?.Ut ?? 0.0;
        }

        private void Handle(object? captured) => _publisher!.Publish(captured, Convert.ToDouble(captured));
    }

    /// <summary>
    /// Recoverable-fail-soft reveal-gate test uplink, the headless proxy for
    /// the live-KSP regression where the server-side signal-delay /
    /// connectivity source (<c>Gonogo.KSP.CommsCoreUplink.ComputeDelayOnMain</c>
    /// / <c>ComputeConnectedOnMain</c>) threw once during scene settle (a
    /// transiently-unloaded vessel with no CommNet control path) and the old
    /// fail-soft permanently disabled the source + marked the whole comms uplink
    /// Unavailable: killing all comms.* channels + delay enforcement for the
    /// rest of the session. Mirrors <see cref="FreezeGateTestUplink"/>'s
    /// production-shape seams, but the delay/connectivity closures throw on any
    /// tick whose snapshot carries <c>throwDelay</c> / <c>throwConn</c>, so a
    /// test can assert the source is retried (uplink stays Available, delay
    /// enforcement resumes) on the next non-throwing tick.
    /// </summary>
    internal sealed class RecoverableSourceTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Id = "recoverable-source-test";
        public const string DelayedTopic = "rec.delayed";

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = Id,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = DelayedTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(ChannelEngine.CommsDelayTopic, MapDelay);
            host.AddChannelSource(DelayedTopic, snapshot => Read(snapshot, "delayed"));
            host.SetSignalDelaySource(ComputeDelay);
            host.SetConnectivitySource(ComputeConnected);
        }

        private static CommsDelay? ComputeDelay(KspSnapshot? snapshot)
        {
            if (snapshot != null && snapshot.Values.ContainsKey("throwDelay"))
            {
                throw new InvalidOperationException("transient delay-source throw (simulated scene-settle NRE)");
            }
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        // The comms.delay CHANNEL source never throws: in production comms.delay
        // is published from the main-thread sampled capture, not an
        // AddChannelSource, and the transient throw under test is in the SEPARATE
        // server-side delay/connectivity SOURCE closures. Reading "delay" plainly
        // here keeps this test isolating the delay-source fail-soft path.
        private static object? MapDelay(KspSnapshot? snapshot)
        {
            var raw = Read(snapshot, "delay");
            if (raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        private static bool? ComputeConnected(KspSnapshot? snapshot)
        {
            if (snapshot != null && snapshot.Values.ContainsKey("throwConn"))
            {
                throw new InvalidOperationException("transient connectivity-source throw (simulated scene-settle NRE)");
            }
            if (snapshot == null || !snapshot.Values.TryGetValue("connected", out var value) || value == null)
            {
                return null;
            }
            return Convert.ToBoolean(value);
        }

        private static object? Read(KspSnapshot? snapshot, string key)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue(key, out var value))
            {
                return null;
            }
            return value;
        }

        public static KspSnapshot Snapshot(
            double ut,
            double? delay = null,
            double? delayed = null,
            bool? connected = null,
            bool throwDelay = false,
            bool throwConn = false)
        {
            var values = new Dictionary<string, object?>();
            if (delay.HasValue)
            {
                values["delay"] = delay.Value;
            }
            if (delayed.HasValue)
            {
                values["delayed"] = delayed.Value;
            }
            if (connected.HasValue)
            {
                values["connected"] = connected.Value;
            }
            if (throwDelay)
            {
                values["throwDelay"] = true;
            }
            if (throwConn)
            {
                values["throwConn"] = true;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }
    }

    /// <summary>
    /// Reveal-gate-meets-reliable-outbox test uplink for the invariant that a
    /// revert before an un-revealed event's reveal
    /// horizon must erase it from the reliable-ordered replay lane, not just
    /// the change-gated lossy one. Modeled directly on the shape
    /// <c>Gonogo.KSP.CrashUplink</c>/<c>RecoveryUplink</c> actually ship:
    /// <c>Delay = DelayRole.Delayed</c>, <c>Delivery = Delivery.ReliableOrdered</c>,
    /// a coarse keyframe-on-change <see cref="EmissionPolicy"/> (a discrete
    /// one-shot "last event" channel, not a cadence stream), published via
    /// <see cref="PublishEvent"/> (an event-driven <see cref="IChannelPublisher.Publish"/>
    /// call, exactly like <c>CrashUplink.PublishDeaths</c>'s
    /// <c>_lastCrash?.Publish(...)</c>), not a tick-mapped
    /// <see cref="IUplinkHost.AddChannelSource"/>: so a test can publish an
    /// event at an arbitrary UT independent of the tick snapshot, the same
    /// way a live crash/recovery GameEvents callback fires independent of
    /// the engine's own tick cadence. <c>comms.delay</c> is a second,
    /// TrueNow channel (mirrors <see cref="RevealGateTestUplink"/>) so a test
    /// can drive the reveal-gate delay via ordinary <c>TickAndWait</c> snapshots.
    /// </summary>
    internal sealed class ReliableRevertTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string ReliableTopic = "reliable.lastEvent";

        private IChannelPublisher? _publisher;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "reliable-revert-test",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ReliableTopic,
                    // Delayed + ReliableOrdered, same as crash.lastCrash /
                    // recovery.lastSummary: the shape under test.
                    Delay = DelayRole.Delayed,
                    Delivery = Delivery.ReliableOrdered,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(ChannelEngine.CommsDelayTopic, MapDelay);
            _publisher = host.Publisher(ReliableTopic);
        }

        /// <summary>Publish one "last event" sample at an explicit UT, the direct <see cref="IChannelPublisher.Publish"/> path, independent of the tick snapshot.</summary>
        public void PublishEvent(object? payload, double ut) =>
            (_publisher ?? throw new InvalidOperationException("Register was never called")).Publish(payload, ut);

        private static object? MapDelay(KspSnapshot? snapshot)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue("delay", out var raw) || raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        /// <summary>Build a tick snapshot carrying just the comms.delay-driving value, the reliable channel is never tick-mapped, only published via <see cref="PublishEvent"/>.</summary>
        public static KspSnapshot Snapshot(double ut, double delay) =>
            new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { ["delay"] = delay } };
    }

    /// <summary>
    /// Mirrors the GonogoScansatUplink capture->publish shape exactly: a
    /// dynamic namespace whose per-sample capture is subscription-gated on the
    /// namespace prefix (<see cref="IUplinkHost.AddSampledSource"/> prefix
    /// overload), publishing to a dotted sub-topic (<c>Prefix + "Kerbin.1"</c>,
    /// the shape <c>ScanChannels.BodyTypeSubTopic</c> produces:
    /// <c>scansat.coverage.Kerbin.1</c>). Used to reproduce, headlessly, the
    /// live finding that a 4-segment per-(body,type) subscribe does not open
    /// the sampler gate / receive keyframes while a 3-segment body-level one
    /// does.
    /// </summary>
    internal sealed class DynamicSampledGateTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Prefix = "dyncov.";

        /// <summary>The dotted sub-topic the mod publishes coverage under, mirroring "&lt;body&gt;.&lt;typeBit&gt;".</summary>
        public const string DottedSubTopic = "Kerbin.1";

        private int _captureCount;
        private IDynamicChannelSource? _source;

        public int CaptureCount => System.Threading.Volatile.Read(ref _captureCount);

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "dyn-sampled-gate",
            Version = "1.0.0",
        };

        public void Register(IUplinkHost host)
        {
            _source = host.RegisterDynamicNamespace(Prefix, new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            host.AddSampledSource(Capture, Handle, Prefix);
        }

        private object? Capture(KspSnapshot? snapshot)
        {
            System.Threading.Interlocked.Increment(ref _captureCount);
            return snapshot?.Ut ?? 0.0;
        }

        private void Handle(object? captured) =>
            _source!.Publisher(DottedSubTopic).Publish(100.0, Convert.ToDouble(captured));
    }

    /// <summary>
    /// A sampled source whose capture throws while <see cref="StopThrowing"/>
    /// hasn't been called: the headless analogue of GonogoScansatUplink's
    /// CaptureOnMain throwing on an early tick because Planetarium isn't ready
    /// yet. Used to prove a source disabled by an early capture throw recovers
    /// (re-runs) once the capture stops throwing, rather than being permanently
    /// disabled + its owner marked Unavailable.
    /// </summary>
    internal sealed class RecoveringSampledSourceTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Topic = "recover.src";

        private volatile bool _throwOnCapture = true;
        private int _captureCount;
        private IChannelPublisher? _publisher;

        public int CaptureCount => System.Threading.Volatile.Read(ref _captureCount);

        /// <summary>Simulate "Planetarium is ready now", capture stops throwing.</summary>
        public void StopThrowing() => _throwOnCapture = false;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "recover-src",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = Topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            _publisher = host.Publisher(Topic);
            host.AddSampledSource(Capture, Handle); // ungated: runs every tick
        }

        private object? Capture(KspSnapshot? snapshot)
        {
            if (_throwOnCapture)
            {
                throw new InvalidOperationException("simulated Planetarium-not-ready");
            }
            System.Threading.Interlocked.Increment(ref _captureCount);
            return snapshot?.Ut ?? 0.0;
        }

        private void Handle(object? captured) => _publisher!.Publish(captured, Convert.ToDouble(captured));
    }

    /// <summary>
    /// The live SCANsat coverage shape that plain delivery tests miss: a delayed
    /// (reveal-gated) dynamic per-(body,type) topic whose keyframe is published
    /// exactly once (keyframe-on-change, the grid stops changing after the first
    /// capture), while a real comms delay is active. `scansat.available` is TrueNow
    /// (bypasses the reveal gate) and delivers fine; coverage is Delayed and, live,
    /// never reached the subscriber. This uplink reproduces that combination
    /// headlessly. Carries a comms.delay source so the reveal gate has a nonzero
    /// horizon, like the live SignalDelay capability.
    /// </summary>
    internal sealed class DelayedDynamicKeyframeOnceTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Prefix = "delaydyn.";
        public const string SubTopic = "Kerbin.1";
        public static string FullTopic => Prefix + SubTopic;

        private IDynamicChannelSource? _source;
        private bool _published;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "delay-dyn-once",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Topic = ChannelEngine.CommsDelayTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
            },
        };

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(ChannelEngine.CommsDelayTopic, MapDelay);
            _source = host.RegisterDynamicNamespace(Prefix, new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            host.AddSampledSource(Capture, Handle, Prefix);
        }

        private object? Capture(KspSnapshot? snapshot) => snapshot?.Ut ?? 0.0;

        private void Handle(object? captured)
        {
            if (_published)
            {
                return; // keyframe-on-change: the coverage grid publishes exactly once
            }
            _published = true;
            _source!.Publisher(SubTopic).Publish(100.0, Convert.ToDouble(captured));
        }

        private static object? MapDelay(KspSnapshot? snapshot)
        {
            if (snapshot == null || !snapshot.Values.TryGetValue("delay", out var raw) || raw == null)
            {
                return null;
            }
            return new CommsDelay
            {
                OneWaySeconds = Convert.ToDouble(raw),
                Source = CommsDelaySource.SignalDelay,
            };
        }

        /// <summary>A tick snapshot carrying the reveal-gate delay (seconds).</summary>
        public static KspSnapshot Snapshot(double ut, double delay) =>
            new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { ["delay"] = delay } };
    }

    /// <summary>
    /// Mirrors GonogoScansatUplink's grid channels + late-subscriber reseed: a
    /// delayed dynamic per-body topic whose keyframe is published exactly once
    /// (like biome/height). With <c>reseedOnSubscribe</c>, it caches the last
    /// published payload and, on a new subscribe (OnSubscribed), re-emits it at the
    /// current ut: so a keyframe first published while the vessel was disconnected
    /// (withheld forever by the reveal gate's ConnectivityAt(entry.Ut)) still seeds
    /// a subscriber that joins after reconnect. Drive connectivity/delay with
    /// <see cref="FreezeGateTestUplink"/> in the same engine.
    /// </summary>
    internal sealed class ReseedGridTestUplink : ISitrepUplink
    {
            // Mandatory health floor (test double).
            public UplinkHealth Health() => UplinkHealth.Healthy;

        public const string Prefix = "reseedgrid.";
        public const string SubTopic = "Kerbin";
        public static string FullTopic => Prefix + SubTopic;

        private readonly bool _reseedOnSubscribe;
        private IDynamicChannelSource? _source;
        private IUplinkHost? _host;
        private bool _published;
        private object? _lastPayload;
        private double _lastReseedUt = double.NegativeInfinity;

        public ReseedGridTestUplink(bool reseedOnSubscribe)
        {
            _reseedOnSubscribe = reseedOnSubscribe;
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "reseed-grid",
            Version = "1.0.0",
        };

        public void Register(IUplinkHost host)
        {
            _host = host;
            _source = host.RegisterDynamicNamespace(Prefix, new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            host.AddSampledSource(Capture, Handle, Prefix);
            if (_reseedOnSubscribe)
            {
                _source.OnSubscribed(Reseed);
            }
        }

        private object? Capture(KspSnapshot? snapshot) => snapshot?.Ut ?? 0.0;

        private void Handle(object? captured)
        {
            if (_published)
            {
                return; // publish the grid ONCE (keyframe-on-change), like biome/height
            }
            _published = true;
            _lastPayload = 100.0;
            _source!.Publisher(SubTopic).Publish(_lastPayload, Convert.ToDouble(captured));
        }

        private void Reseed(string fullTopic)
        {
            if (_lastPayload == null)
            {
                return;
            }
            var nowUt = _host?.NowUt() ?? 0.0;
            if (nowUt - _lastReseedUt < 5.0)
            {
                return;
            }
            _lastReseedUt = nowUt;
            _host?.ForceKeyframe(fullTopic);
            _source!.Publisher(SubTopic).Publish(_lastPayload, nowUt);
        }
    }
}
