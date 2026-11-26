using System.Collections.Generic;
using Gonogo.KSP.Gates;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Science;

namespace Gonogo.KSP
{
    /// <summary>
    /// The bundled core science registration: the science analogue of
    /// <see cref="CommsCoreUplink"/>. It
    /// owns the exclusive <c>"science"</c> capability (registering
    /// <see cref="StockScienceBackend"/> as the always-present Vanilla factory),
    /// declares the five <c>science.*</c> channels and the
    /// <c>science.experiment.*</c> and <c>science.lab.*</c> commands once, and sources them from whichever
    /// backend the election picked, resolved at map/dispatch time via
    /// <c>host.Kernel.Query&lt;IScienceBackend&gt;("science")</c>. A
    /// science-modelling mod registers a provider from its own
    /// uplink's Register and declares none of these channels itself: that is the
    /// shared-namespace-single-declaration rule comms.* follows.
    ///
    /// <para>Before the election existed this class wired
    /// <see cref="ScienceViewProvider"/>'s builders straight into
    /// <c>AddChannelSource</c>. It still does, one indirection later: the elected
    /// backend is asked for the payload, and the vanilla backend delegates to the
    /// very same builders. Nothing else changed, which is why the stock wire is
    /// byte-identical (<c>Sitrep.Host.Tests.ScienceElectionWireTests</c> pins it
    /// as bytes through the real codec).</para>
    ///
    /// <para>One channel per science sub-group, rather than one combined
    /// topic: experiments/instruments/lab/sensors/experimentBreakdown
    /// genuinely change at different cadences (an experiment's data changes
    /// on run/collect; a lab processes continuously), and
    /// ScienceOfficer/ScienceBench each only need a subset. The Breaking
    /// Ground deployed-experiment channel that used to live here (placed
    /// once and then mostly idling, a genuinely different cadence again)
    /// moved to the bundled, DLC-gated <see cref="BreakingGroundUplink"/>:
    /// deployed science is a Serenity-specific surface, not vanilla onboard
    /// science, and it stays outside the capability for the reason
    /// <see cref="ScienceElection"/>'s doc comment gives.
    /// <see cref="BreakingGroundUplink"/> still reads the same raw
    /// <c>Values["science"]["deployed"]</c> snapshot key <c>KspHost.BuildScience</c>
    /// populates.</para>
    ///
    /// <para>Experiment actuation rides here too: <c>science.experiment.deploy</c>
    /// and <c>science.experiment.transmit</c>, dispatched to the elected backend
    /// (the vanilla one is <see cref="ScienceCommandProvider"/>'s <c>Handle*</c>
    /// glue against the <see cref="IScienceActuator"/> this uplink is constructed
    /// with, <see cref="KspScienceActuator"/> in production). Both are genuine
    /// uplinks to the craft (they actuate an experiment on the vessel), so both
    /// are declared <c>delayed: true</c>. Reset/collect remain a follow-up.</para>
    /// </summary>
    [SitrepUplink("science")]
    public sealed class ScienceCoreUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        private readonly IScienceActuator _actuator;

        /// <summary>
        /// The vanilla backend this uplink falls back to when the Kernel has not
        /// resolved (or never registered) the capability: stock science, the
        /// same instance shape <see cref="ScienceElection"/>'s Vanilla factory
        /// builds. It keeps serving stock in that window rather than going silent
        /// on a channel a client is already subscribed to.
        /// </summary>
        private readonly IScienceBackend _vanilla;

        private Kernel? _kernel;

        /// <summary>Follows the active vessel's transmitters across ticks. Courier thread only, apart from <see cref="TransmitterWatch.HasRuns"/>.</summary>
        private readonly TransmitterWatch _watch = new TransmitterWatch();
        private string? _arrivalsVessel;

        public ScienceCoreUplink(IScienceActuator actuator)
        {
            _actuator = actuator;
            _vanilla = new StockScienceBackend(actuator);
        }

        /// <summary>
        /// The discovery-required parameterless constructor (see
        /// <c>Sitrep.Host.UplinkDiscovery</c>: a discoverable Uplink resolves
        /// its own real dependency rather than taking it as a discovery-time
        /// argument). Builds its own <see cref="KspScienceActuator"/>, mirroring
        /// <see cref="VesselUplink"/>'s parameterless-ctor shape.
        /// </summary>
        public ScienceCoreUplink() : this(new KspScienceActuator())
        {
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "science",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.ExperimentsTopic,
                    Delivery = Delivery.LossyLatest,
                    // Same 30s-keyframe cadence CareerUplink/SystemUplink
                    // already use for structured, not-every-tick data.
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Explicit retrofit: vessel/experiment-sourced, rides the delay clock.
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.InstrumentsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Explicit retrofit: active-vessel instrument inventory, rides the delay clock.
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Requires = new[] { CareerGates.PartModuleResearched(CareerGates.Modules.ScienceLab) },
                    Topic = ScienceViewProvider.LabTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Explicit retrofit: same as ExperimentsTopic above.
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.SensorsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Explicit retrofit: active-vessel environmental-sensor
                    // readouts, rides the delay clock like the rest of science.*.
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.ExperimentBreakdownTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Per-subject rollup of the same onboard science data,
                    // rides the delay clock like the rest of science.*.
                    Delay = DelayRole.Delayed,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.ArchiveTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // The one deviation from the rest of science.*: the archive is
                    // career-wide banked science held at R&D, on the home command's
                    // node beside career.status rather than the active vessel's.
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = ScienceViewProvider.TransmissionsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Recorded at the vessel the moment the last packet leaves it, so each
                    // command centre sees the result arrive one signal delay later.
                    Delay = DelayRole.Delayed,
                },
            },
            // Experiment actuation is a genuine uplink to the craft (deploy runs
            // an experiment ON the vessel; transmit drives its onboard
            // transmitter), so both ride the same light-time delay every other
            // vessel actuation does. Declared on their args types rather than
            // here, see SitrepCommandAttribute.Delay.
            Commands = new List<CommandDeclaration>
            {
                Command(ScienceCommandProvider.DeployCommand, ScienceViewProvider.InstrumentsTopic),
                Command(ScienceCommandProvider.TransmitCommand, ScienceViewProvider.InstrumentsTopic),
                Command(ScienceCommandProvider.StartExperimentCommand, ScienceViewProvider.InstrumentsTopic),
                Command(ScienceCommandProvider.StopExperimentCommand, ScienceViewProvider.InstrumentsTopic),
                Command(ScienceCommandProvider.StartLabCommand, ScienceViewProvider.LabTopic),
                Command(ScienceCommandProvider.StopLabCommand, ScienceViewProvider.LabTopic),
            },
        };

        /// <summary>
        /// Declared here in the pre-Register capability pass (two-pass fix, same
        /// as CommsCoreUplink), so the capability exists
        /// before any provider uplink's Register runs: a provider's
        /// registration can never race ahead of this declaration regardless of
        /// assembly-scan order.
        /// </summary>
        public void DeclareCapabilities(Kernel kernel) => ScienceElection.RegisterCapability(kernel, _actuator);

        /// <summary>Mandatory health self-report (see <see cref="ISitrepUplink.Health"/>): a plain
        /// channel uplink is Healthy once it has registered without error. It never
        /// reports Unavailable on an unresolved capability, because it always has a backend to serve from
        /// (see <see cref="_vanilla"/>).</summary>
        public UplinkHealth Health() => UplinkHealth.Healthy;

        private volatile bool _forgetUndoneTransmissions;

        public void Register(IUplinkHost host)
        {
            _kernel = host.Kernel;

            // COURIER-THREAD mappers, unchanged in shape from the pre-election
            // wiring: the elected backend maps that tick's already-captured
            // snapshot. A backend whose data is not on the shared snapshot reads
            // it on the main thread through its own AddSampledSource capture (see
            // IScienceBackend's doc comment); nothing here may touch live KSP.
            host.AddChannelSource(ScienceViewProvider.ExperimentsTopic, s => Backend().Experiments(s));
            host.AddChannelSource(ScienceViewProvider.InstrumentsTopic, s => Backend().Instruments(s));
            host.AddChannelSource(ScienceViewProvider.LabTopic, s => Backend().Lab(s));
            host.AddChannelSource(ScienceViewProvider.SensorsTopic, s => Backend().Sensors(s));
            host.AddChannelSource(ScienceViewProvider.ExperimentBreakdownTopic, s => Backend().ExperimentBreakdown(s));
            // Career-wide R&D archive is provider-agnostic stock bookkeeping, wired
            // straight to the static builder rather than through the elected backend.
            host.AddChannelSource(ScienceViewProvider.ArchiveTopic, ScienceViewProvider.BuildArchive);

            var arrivals = new HeldPublisher(host.Publisher(ScienceViewProvider.TransmissionsTopic));

            // The reset carries no UT, so the next poll's clock says how far back the load went.
            (host as Sitrep.Host.Comms.ICraftStateHost)?.OnTimelineReset(() => _forgetUndoneTransmissions = true);
            host.AddSampledSource(
                snapshot => snapshot == null ? null : TransmitterPoll.CaptureOnMain(snapshot.Ut, _watch.HasRuns),
                captured =>
                {
                    if (captured is not TransmitterPollCapture poll)
                    {
                        return;
                    }

                    if (poll.VesselId is not string vesselId)
                    {
                        return;
                    }

                    var changed = vesselId != _arrivalsVessel;
                    _arrivalsVessel = vesselId;

                    foreach (var done in _watch.Observe(poll.Readings, poll.Aboard, poll.Ut))
                    {
                        ScienceTransmissions.Log.ExpectObserved(vesselId, done.SubjectId, done.Title, done.Mits, done.StartedAt, done.CompletedAt);
                    }

                    foreach (var given in _watch.Abandoned)
                    {
                        changed |= ScienceTransmissions.Log.Cancel(vesselId, given.SubjectId, given.StartedAt);
                    }

                    if (_forgetUndoneTransmissions)
                    {
                        _forgetUndoneTransmissions = false;
                        changed |= ScienceTransmissions.Log.ForgetUnfinishedAt(poll.Ut);
                    }

                    var released = ScienceTransmissions.Log.Release(poll.Ut);
                    if (changed || released != null)
                    {
                        var stampUt = released ?? poll.Ut;
                        arrivals.Publish(ScienceTransmissions.Log.ToWire(vesselId), stampUt);
                    }
                    else
                    {
                        arrivals.Repeat(poll.Ut);
                    }
                });

            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.DeployCommand, args => Backend().DeployExperiment(args));
            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.TransmitCommand, args => Backend().TransmitExperiment(args));

            // Start and stop go to the elected backend only when it implements the optional run interface; one that does not has no continuous instrument or lab to switch.
            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.StartExperimentCommand, args => RunBackend()?.StartExperiment(args) ?? NotSwitchable());
            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.StopExperimentCommand, args => RunBackend()?.StopExperiment(args) ?? NotSwitchable());
            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.StartLabCommand, args => RunBackend()?.StartLab(args) ?? NotSwitchable());
            host.AddCommandHandler<ExperimentActionArgs, CommandResult>(ScienceCommandProvider.StopLabCommand, args => RunBackend()?.StopLab(args) ?? NotSwitchable());
        }

        /// <summary>
        /// The elected backend, or stock when the capability has not resolved.
        /// Resolved per call rather than cached at Register: capability
        /// resolution happens after every uplink's Register, and a quickload can
        /// re-resolve.
        /// </summary>
        private IScienceBackend Backend() =>
            (_kernel != null ? ScienceElection.Elected(_kernel) : null) ?? _vanilla;

        private IScienceRunBackend? RunBackend() => Backend() as IScienceRunBackend;

        private static CommandResult NotSwitchable() =>
            CommandResult.Fail(CommandErrorCode.CapabilityMismatch, "this science provider has nothing that switches on and off");

        private static CommandDeclaration Command(string command, string subject) => new CommandDeclaration
        {
            Command = command,
            Subject = subject,
            Requires = GateDeclarations.For(command),
        };
    }
}
