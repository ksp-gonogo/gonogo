using System.Collections.Generic;
using Gonogo.KSP.Gates;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>career.status</c> capture surface: added this session so a
    /// live recording carries KSC/career state (funds/reputation/science,
    /// facility levels+costs, contracts, strategies, unlocked tech count)
    /// alongside <c>system.*</c>/<c>vessel.*</c>. Mirrors
    /// <see cref="SystemUplink"/>'s retrofit shape exactly: this class is
    /// thin KSP-adjacent wiring; the actual mapping lives in the KSP-free
    /// <c>Sitrep.Host</c> assembly (<see cref="CareerViewProvider"/>),
    /// headlessly testable there. No <see cref="ISnapshotSampler"/> is
    /// registered because <c>KspHost.Sample</c> already populates the raw
    /// <c>"career"</c> snapshot key unconditionally (guarded to career mode
    /// only: see <c>KspHost.BuildCareer</c>'s doc comment).
    ///
    /// <para>Alongside the read capture this uplink also carries the
    /// career-write commands (accept/decline/cancel contract, upgrade facility,
    /// unlock tech, activate/deactivate strategy, hire/fire crew):
    /// <see cref="CareerCommandProvider"/>'s KSP-free <c>Handle*</c> glue
    /// against the <see cref="ICareerActuator"/> this uplink is constructed
    /// with (<see cref="KspCareerActuator"/> in production,
    /// <c>Sitrep.Host.Tests.FakeCareerActuator</c> in tests). All nine ride the
    /// signal delay: none of them changes the scene, and a career write is an
    /// order a second command centre can issue rather than a ground-side fact
    /// (see the command list below).</para>
    /// </summary>
    [SitrepUplink("career")]
    public sealed class CareerUplink : ISitrepUplink
    {
        private readonly ICareerActuator _actuator;
        private IUplinkHost? _host;
        private IChannelPublisher? _contractEvents;
        private IDynamicChannelSource? _pendingObjectives;
        private bool _subscribed;

        public CareerUplink(ICareerActuator actuator)
        {
            _actuator = actuator;
        }

        /// <summary>
        /// The discovery-required parameterless constructor (see
        /// <c>Sitrep.Host.UplinkDiscovery</c>: a discoverable Uplink resolves any
        /// real dependency itself). Builds its own <see cref="KspCareerActuator"/>,
        /// which needs no external state, every entity it touches is resolved
        /// live off the KSC singletons at command time.
        /// </summary>
        public CareerUplink() : this(new KspCareerActuator())
        {
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "career",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = CareerViewProvider.Topic,
                    Delivery = Delivery.LossyLatest,
                    // Career state changes on player action (accept a
                    // contract, spend funds, activate a strategy), not per
                    // frame - the same 30s keyframe cadence trackingStation.bodies
                    // uses, and the change-gate compares the payload tree by
                    // value, so a career nobody is touching costs the
                    // keyframe alone.
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Funds, contracts and strategies are the home command's
                    // ledger: held in one place, so each vantage learns a change
                    // after its own delay to home. A vessel that transmits science
                    // sees the new total only once the award has reached home and
                    // the total has come back.
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = CareerViewProvider.ModeTopic,
                    Delivery = Delivery.LossyLatest,
                    // The save's game mode changes only on load (a new save /
                    // switching saves), so the same low-churn 30s keyframe +
                    // change-gate cadence career.status uses fits.
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // Which mode the career record is in: a property of the
                    // ledger itself, so it is held where career.status is.
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Event,
                    Requires = Requirement.None,
                    Topic = CareerViewProvider.ContractEventTopic,
                    // Every finish is delivered, in order: a contract that completes
                    // and one that fails a frame apart are two facts, and a client
                    // that reconnects a moment later still learns of the last one.
                    Delivery = Delivery.ReliableOrdered,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    // A contract is decided at the home command, when word of its
                    // objectives arrives there, so the finish is a fact at home like
                    // the contract board in career.status.
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = CareerViewProvider.FacilitiesTopic,
                    Delivery = Delivery.LossyLatest,
                    // A tier moves when the player buys an upgrade, so the same
                    // low-churn 30s keyframe + change-gate cadence the rest of
                    // the career uses. The interval is also what the client's
                    // heartbeat measures the silence against, so it is what
                    // dates a held ladder.
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    // The space centre's own buildings, held at home like
                    // career.status.
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                    // The mapper answers null through most of a session, because
                    // KSP only instantiates the buildings at the space centre,
                    // in the editor and in flight near the KSC. That is "cannot
                    // read", not "there are no facilities", and the difference
                    // is the whole point of the channel: silence lets the client
                    // hold its last reading and date it, where a tombstone would
                    // tell an operator in orbit their space centre is empty.
                    NullIsUnreadable = true,
                },
            },
            // All nine DELAY, and none of them says so here: whether a command
            // rides light-time is declared once, on its args type in the
            // contract, which is also what the client reads
            // (SitrepCommandAttribute.Delay). None of them changes the scene,
            // and a career write is an ORDER rather than a fact, one a second
            // command centre can issue, so it crosses the gap like any other
            // order -- to the HOME command's node (each Command() call below
            // names the HeldAtHome channel it targets), not the active
            // vessel's: the ledger these orders act on lives at home, so
            // that is the light-time they should ride.
            //
            // Each carries its declared gates, from GateDeclarations: at
            // minimum "this is a career save", which is a permanent property of
            // the game rather than a state that changes. Undeclared it would
            // arrive as the same ModeUnavailable as "the crew cap is full",
            // which an operator cannot tell apart. Declared
            // rather than checked in the handler because the engine can then
            // answer it with no arguments at all, which is what lets a control
            // be dark with a reason instead of live and doomed.
            Commands = new List<CommandDeclaration>
            {
                Command(CareerCommandProvider.ActivateStrategyCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.DeactivateStrategyCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.UnlockTechCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.AcceptContractCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.DeclineContractCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.CancelContractCommand, CareerViewProvider.Topic),
                Command(CareerCommandProvider.UpgradeFacilityCommand, CareerViewProvider.FacilitiesTopic),
                Command(CareerCommandProvider.HireApplicantCommand, SpaceCenterViewProvider.AstronautComplexTopic),
                Command(CareerCommandProvider.FireCrewCommand, SpaceCenterViewProvider.CrewRosterTopic),
            },
        };

        /// <summary>Mandatory health self-report (see <see cref="ISitrepUplink.Health"/>): a plain
        /// channel uplink is Healthy once it has registered without error.</summary>
        public UplinkHealth Health() => UplinkHealth.Healthy;

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(CareerViewProvider.Topic, CareerViewProvider.BuildCareer);
            host.AddChannelSource(CareerViewProvider.ModeTopic, CareerViewProvider.BuildCareerMode);
            host.AddChannelSource(CareerViewProvider.FacilitiesTopic, CareerViewProvider.BuildFacilities);
            _host = host;
            _contractEvents = host.Publisher(CareerViewProvider.ContractEventTopic);
            _pendingObjectives = host.RegisterDynamicNamespace(CareerObjectiveTopics.Prefix, new ChannelDeclaration
            {
                Kind = SampleKind.Event,
                Requires = Requirement.None,
                // Every change is its own row, delivered in order and replayed to a
                // late subscriber, the same lane currency.<guid>.* rides.
                Delivery = Delivery.ReliableOrdered,
                Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                // News of what a craft did, so each observer hears it at its own
                // delay from that craft, and nothing while the craft is out of contact.
                Delay = DelayRole.Delayed,
                PerVesselNode = true,
            });
            HookContractEvents();

            host.AddCommandHandler<ActivateStrategyArgs, CommandResult>(CareerCommandProvider.ActivateStrategyCommand, args => CareerCommandProvider.HandleActivateStrategy(_actuator, args));
            host.AddCommandHandler<DeactivateStrategyArgs, CommandResult>(CareerCommandProvider.DeactivateStrategyCommand, args => CareerCommandProvider.HandleDeactivateStrategy(_actuator, args));
            host.AddCommandHandler<UnlockTechArgs, CommandResult>(CareerCommandProvider.UnlockTechCommand, args => CareerCommandProvider.HandleUnlockTech(_actuator, args));
            host.AddCommandHandler<ContractActionArgs, CommandResult>(CareerCommandProvider.AcceptContractCommand, args => CareerCommandProvider.HandleAcceptContract(_actuator, args));
            host.AddCommandHandler<ContractActionArgs, CommandResult>(CareerCommandProvider.DeclineContractCommand, args => CareerCommandProvider.HandleDeclineContract(_actuator, args));
            host.AddCommandHandler<ContractActionArgs, CommandResult>(CareerCommandProvider.CancelContractCommand, args => CareerCommandProvider.HandleCancelContract(_actuator, args));
            host.AddCommandHandler<UpgradeFacilityArgs, CommandResult>(CareerCommandProvider.UpgradeFacilityCommand, args => CareerCommandProvider.HandleUpgradeFacility(_actuator, args));
            host.AddCommandHandler<HireApplicantArgs, CommandResult>(CareerCommandProvider.HireApplicantCommand, args => CareerCommandProvider.HandleHireApplicant(_actuator, args));
            host.AddCommandHandler<FireCrewArgs, CommandResult>(CareerCommandProvider.FireCrewCommand, args => CareerCommandProvider.HandleFireCrew(_actuator, args));
        }

        /// <summary>
        /// The hooks live for the whole process: the addon that hosts this uplink is
        /// created once and kept across scenes, so Register runs once and a finish is
        /// seen in whichever scene it happens in.
        /// </summary>
        private void HookContractEvents()
        {
            if (_subscribed)
            {
                return;
            }
            _subscribed = true;

            GameEvents.Contract.onCompleted.Add(contract => PublishFinish(contract, completed: true));
            GameEvents.Contract.onFailed.Add(contract => PublishFinish(contract, completed: false));
            ObjectiveDelay.ObjectiveDelayLine.Taken += PublishPending;
        }

        /// <summary>One row per source craft, stamped at the craft's own time, so each observer hears of it at its delay from that craft.</summary>
        private void PublishPending(ObjectiveDelay.HeldObjective held)
        {
            // A failure of the contract itself has no objective to show it against.
            if (_pendingObjectives == null || held.Change.ObjectivePath == ObjectiveDelay.StockObjectiveHooks.WholeContract)
            {
                return;
            }
            try
            {
                var change = held.Change;
                var contract = ObjectiveDelay.StockObjectiveHooks.FindContract(change.ContractId);
                foreach (var vesselId in change.SourceVesselIds)
                {
                    var payload = CareerViewProvider.BuildObjectivePending(
                        held.Key,
                        contract?.ContractID.ToString(System.Globalization.CultureInfo.InvariantCulture),
                        contract?.Title,
                        change.Description,
                        change.ObjectivePath,
                        change.Target.ToString(),
                        vesselId,
                        VesselNameOf(vesselId),
                        change.CraftUt,
                        held.UnheardSources.Count == 0 ? held.ArrivesUt : null);
                    _pendingObjectives.Publisher(vesselId + "." + CareerObjectiveTopics.PendingField).Publish(payload, change.CraftUt);
                }
            }
            catch (System.Exception ex)
            {
                GonogoLog.WarnLimited("publishing a pending objective change failed", ex);
            }
        }

        private static string? VesselNameOf(string vesselId)
        {
            var vessels = FlightGlobals.Vessels;
            if (vessels == null)
            {
                return null;
            }
            foreach (var vessel in vessels)
            {
                if (vessel != null && vessel.id.ToString() == vesselId)
                {
                    return vessel.vesselName;
                }
            }
            return null;
        }

        private void PublishFinish(global::Contracts.Contract? contract, bool completed)
        {
            if (contract == null || _contractEvents == null || _host == null)
            {
                return;
            }

            var finishedUt = CareerViewProvider.ContractFinishUt(contract.DateFinished, _host.NowUt());
            var payload = CareerViewProvider.BuildContractEvent(
                contract.ContractID.ToString(),
                contract.Title,
                contract.Agent != null ? contract.Agent.Name : null,
                completed);
            _contractEvents.Publish(payload, finishedUt);
        }

        private static CommandDeclaration Command(string command, string subject) =>
            new CommandDeclaration
            {
                Command = command,
                Subject = subject,
                Requires = GateDeclarations.For(command),
            };
    }
}
