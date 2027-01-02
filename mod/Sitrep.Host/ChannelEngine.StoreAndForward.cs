using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;

namespace Sitrep.Host
{
    /// <summary>
    /// Store-and-forward delivery of delayed commands addressed to a craft:
    /// lanes, holds, custody, expiry, cancels and journey reports. Courier-thread
    /// state throughout, apart from the save snapshot, which is swapped whole.
    /// </summary>
    public sealed partial class ChannelEngine : ICentrePlanHost
    {
        /// <summary>The <c>comms.journey</c> channel topic.</summary>
        public const string JourneyTopic = "comms.journey";

        internal const string UplinkCancelCommand = "system.uplink.cancel";

        internal const string UplinkResendCommand = "system.uplink.resend";

        internal const string UplinkDismissCommand = "system.uplink.dismiss";

        /// <summary>The most journey events kept per timeline; the oldest go first.</summary>
        private const int JourneyEventCap = 500;

        /// <summary>How long after its predicted reply, or its expiry, a pending entry is kept when no report has settled it.</summary>
        private const double PendingSettleMarginSeconds = 3.0;

        private static readonly PerfBudget DeliveryMessagesBudget = new PerfBudget(
            "ChannelEngine store-and-forward commands sent", threshold: 50, windowSec: 1.0, unit: "commands");

        private DeliveryInputs _deliveryInputs = new DeliveryInputs();
        private DeliveryNetwork _delivery = null!;
        private readonly Dictionary<string, DispatchCommandJob> _deliveryJobs = new Dictionary<string, DispatchCommandJob>(StringComparer.Ordinal);

        /// <summary>The request of each command on the Courier's live path, by its id, until its response comes back.</summary>
        private readonly Dictionary<string, DispatchCommandJob> _courierJobs = new Dictionary<string, DispatchCommandJob>(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _laneCraftNodes = new Dictionary<string, string>(StringComparer.Ordinal);
        private readonly List<CommsJourneyEvent> _journey = new List<CommsJourneyEvent>();
        private int _seenPlanVersion;
        private Func<string, ContactPlan?>? _centrePlans;
        private Func<int>? _centrePlansVersion;
        private string? _activeCraftId;

        /// <summary>
        /// Whether <see cref="_activeCraftId"/> is loaded as the active vessel
        /// now. Outside flight no craft is, and the id is the one last active.
        /// </summary>
        private bool _activeCraftLoaded;

        /// <summary>Whether any tick has said yet which craft is active; before one has, a press is not refused for want of a loaded craft.</summary>
        private bool _activeCraftKnown;
        private SavedGame? _loadedGame;
        private SavedGame? _latestSave;
        private int _gameLoaded;

        /// <summary>
        /// What one save of the game holds of this engine: what delivery held,
        /// what each centre had heard, the UT it was written at and the save
        /// folder it belongs to, null where the caller did not say.
        /// </summary>
        private sealed class SavedGame
        {
            public SavedGame(DeliverySnapshot delivery, HeardSnapshot? heard, double ut, string? save, string? token = null)
            {
                Delivery = delivery;
                Heard = heard;
                Ut = ut;
                Save = save;
                Token = token;
            }

            /// <summary>The token the save was stamped with, or null when it carries none.</summary>
            public string? Token { get; }

            public DeliverySnapshot Delivery { get; }

            public HeardSnapshot? Heard { get; }

            public double Ut { get; }

            public string? Save { get; }

            /// <summary>Whether a timeline that starts at <paramref name="ut"/> in <paramref name="save"/> had this save behind it: the same game, written no later than that instant.</summary>
            public bool IsBehind(double ut, string? save) =>
                Ut <= ut + 0.001 && (Save == null || save == null || string.Equals(Save, save, StringComparison.Ordinal));
        }

        /// <summary>
        /// The live link graph and light scaling store-and-forward reads, written
        /// by the link capture. Set before <see cref="Start"/>.
        /// </summary>
        public void SetDeliveryInputs(DeliveryInputs inputs)
        {
            _deliveryInputs = inputs ?? throw new ArgumentNullException(nameof(inputs));
            CreateDelivery();
        }

        /// <summary>
        /// Hands the engine each command centre's own contact plan. From here on a
        /// centre sends on what its plan says and never on the live path; an
        /// engine nobody hands plans to keeps sending on the live path, having no
        /// belief to send on.
        /// </summary>
        public void SetCentrePlans(Func<string, ContactPlan?> planOf, Func<int> version)
        {
            _centrePlans = planOf ?? throw new ArgumentNullException(nameof(planOf));
            _centrePlansVersion = version ?? throw new ArgumentNullException(nameof(version));
        }

        public void NoteHeard(string centre, string nodeId) => _delivery.Heard(centre, nodeId);

        private Func<string, string, string?>? _nodeNames;

        public void SetNodeNames(Func<string, string, string?> nameAt) => _nodeNames = nameAt;

        /// <summary>The name <paramref name="centre"/> knows <paramref name="nodeId"/> by, or the id itself when it knows none.</summary>
        private string NameOfNode(string centre, string nodeId)
        {
            var name = _nodeNames?.Invoke(centre, nodeId);
            return string.IsNullOrEmpty(name) ? nodeId : name!;
        }

        /// <summary>Each centre's plan as routes, with signal delays scaled as the game is set to delay them.</summary>
        private sealed class EngineSenderPlans : ISenderPlans
        {
            private readonly ChannelEngine _engine;

            public EngineSenderPlans(ChannelEngine engine) => _engine = engine;

            public bool Reckons => _engine._centrePlans != null && _engine._deliveryInputs.NetworkModelled;

            public IDeliveryRoutes? PlanOf(string centre)
            {
                var plan = _engine._centrePlans?.Invoke(centre);
                if (plan == null)
                {
                    return null;
                }
                var home = _engine.HomeCentre();
                // Every ground station is home's own antenna, and no other centre's.
                var retarget = _engine.DishRouting();
                return centre == home
                    ? new PlanRoutes(plan, _engine._deliveryInputs.LightFactor, home, _engine._activeGroundIds, retarget)
                    : new PlanRoutes(plan, _engine._deliveryInputs.LightFactor, null, null, retarget);
            }
        }

        /// <summary>
        /// The dish backend the delivery network turns dishes through: the elected
        /// comms backend when it can. Looked for each tick, since the election can
        /// change while the game runs.
        /// </summary>
        private ICommsRetargetBackend? _dishBackend;

        /// <summary>The limits a dish turn keeps to. One network refresh brings the link up.</summary>
        internal RetargetOptions DishOptions { get; set; } = new RetargetOptions();

        private void EnsureRetargeting()
        {
            var backend = CommsElection.RetargetBackend(_kernel);
            if (ReferenceEquals(backend, _dishBackend))
            {
                return;
            }
            Volatile.Write(ref _dishBackend, backend);
            if (backend != null)
            {
                _delivery.SetRetargeting(new BackendDishActuator(this, backend), DishOptions, backend.AutoRetargetAllowed);
            }
        }

        /// <summary>Runs on the game's main thread and waits, or inline where commands run inline.</summary>
        private T OnMainThread<T>(Func<T> work)
        {
            if (!_executeCommandsOnMainThread)
            {
                return work();
            }
            T result = default!;
            RunOnMainThreadAndWait(() => result = work());
            return result;
        }

        /// <summary>Turns and restores dishes through the elected backend, on the game's main thread.</summary>
        private sealed class BackendDishActuator : IDishActuator
        {
            private readonly ChannelEngine _engine;
            private readonly ICommsRetargetBackend _backend;

            public BackendDishActuator(ChannelEngine engine, ICommsRetargetBackend backend)
            {
                _engine = engine;
                _backend = backend;
            }

            public string? Turn(string node, string dishId, string peer, double ut) =>
                _engine.OnMainThread(() => _backend.TurnDish(node, dishId, peer, ut));

            public bool Restore(string recordId, double ut) =>
                _engine.OnMainThread(() => _backend.RestoreDish(recordId, ut));
        }

        private ISenderPlans SenderPlans => _senderPlans ??= new EngineSenderPlans(this);

        private ISenderPlans? _senderPlans;

        /// <summary>
        /// Everything held, in flight and settled right now, the live path's
        /// commands included, for saving with the game. While a loaded game's snapshot waits for the next tick to restore
        /// it, that snapshot is what the game holds. Callable from any thread.
        /// </summary>
        public DeliverySnapshot DeliverySnapshotNow()
        {
            var loaded = Volatile.Read(ref _loadedGame);
            if (loaded != null)
            {
                return loaded.Delivery;
            }
            var snapshot = _delivery.Snapshot();
            snapshot.LivePath = _courier.SnapshotCommands();
            foreach (var section in _saveSections)
            {
                var kept = section.Value.Now();
                if (kept != null)
                {
                    snapshot.Sections[section.Key] = kept;
                }
            }
            return snapshot;
        }

        private readonly Dictionary<string, (Func<string?> Now, Action<string?> Restore)> _saveSections =
            new Dictionary<string, (Func<string?>, Action<string?>)>(StringComparer.Ordinal);

        public void RegisterSaveSection(string name, Func<string?> now, Action<string?> restoreAtReset) =>
            _saveSections[name] = (now, restoreAtReset);

        /// <summary>A command sent down a lane by the host itself, so no client request waits on it, by its id.</summary>
        private sealed class HostLane
        {
            public string Command = "";
            public string Sender = "";
            public string Recipient = "";
            public object? Args;
        }

        private readonly Dictionary<string, HostLane> _hostLanes = new Dictionary<string, HostLane>(StringComparer.Ordinal);
        private readonly Dictionary<string, Func<Commcast.LaneArrival, object?>> _laneHandlers =
            new Dictionary<string, Func<Commcast.LaneArrival, object?>>(StringComparer.Ordinal);
        private readonly Dictionary<string, Action<Commcast.LaneOutcome>> _laneOutcomes =
            new Dictionary<string, Action<Commcast.LaneOutcome>>(StringComparer.Ordinal);

        public void RegisterLaneHandler(string command, Func<Commcast.LaneArrival, object?> arrives) =>
            _laneHandlers[command] = arrives;

        public void RegisterLaneOutcome(string command, Action<Commcast.LaneOutcome> ended) =>
            _laneOutcomes[command] = ended;

        /// <summary>The node a craft's lane runs on and is timed by: the engine's own for the active craft, its fleet node otherwise.</summary>
        private string NodeOfCraft(string craft) =>
            string.Equals(craft, _activeCraftId, StringComparison.Ordinal)
                ? NodeId
                : FleetNodePrefix + craft.Substring(CraftPrefix.Length);

        public string SendLaneCommand(string sender, string recipient, string command, object? args, string label, double lifetimeSeconds, bool listed = true)
        {
            var now = PressUt();
            // A craft at either end is timed by the engine's own ledger, as a command to it is; a ground centre by the link graph.
            foreach (var end in new[] { sender, recipient })
            {
                if (end.StartsWith(CraftPrefix, StringComparison.Ordinal))
                {
                    _laneCraftNodes[end] = NodeOfCraft(end);
                }
            }
            var lane = new LaneKey(_courier.CurrentEpoch, sender, recipient);
            var requestId = NextRequestId();
            var execNode = _laneCraftNodes.TryGetValue(recipient, out var craftNode) ? craftNode : recipient;
            var message = _delivery.SendCommand(lane, command, args, execNode, null, now, null, requestId, "", ++_sendOrder, lifetimeSeconds);
            DeliveryMessagesBudget.Record(1, now);
            _hostLanes[message.Id] = new HostLane { Command = command, Sender = sender, Recipient = recipient, Args = args };

            var prediction = Predict(lane, now, message.DeleteAtUt);
            if (SenderPlans.Reckons && lane.Vantage != lane.Craft)
            {
                _predictedJourneys[requestId] = new PredictedJourney(lane, now, prediction.Route ?? new PlannedHop[0], message.DeleteAtUt);
            }
            var oneWay = prediction.ArrivalUt != null ? Math.Max(0.0, prediction.ArrivalUt.Value - now) : (double?)null;
            if (listed)
            {
                _pending.Add(PendingForHostLane(message, label, now, oneWay, prediction));
            }
            SettleAtOnce(now);
            return message.Id;
        }

        private PendingUplink PendingForHostLane(CommandMessage message, string label, double now, double? oneWay, DeliveryPrediction? prediction)
        {
            return new PendingUplink
            {
                Id = message.Id,
                ClientRequestId = "",
                Command = message.Command,
                Label = label,
                Topic = "",
                Vantage = message.Lane.Vantage,
                DispatchedAt = now,
                OneWaySeconds = oneWay,
                LaneSeq = message.LaneSeq,
                Craft = message.Lane.Craft,
                ExpiresAtUt = message.DeleteAtUt,
                PredictedArrivalUt = prediction?.ArrivalUt,
                PredictedReplyUt = prediction?.ReplyUt,
                PredictedHeldAt = prediction?.HeldAt,
                PredictedHeldUntilUt = prediction?.HeldUntilUt,
                PredictedHeldFromUt = prediction?.HeldFromUt,
                CancelDeadlineUt = prediction?.CancelDeadlineUt,
                Attempts = message.Attempt,
                Members = new List<string> { message.Id },
                MemberCommands = new List<string> { message.Command },
            };
        }

        /// <summary>Puts back, after a game load, the host's own lane commands the restored network carries, with their entries in the uplink queue.</summary>
        private void RestoreHostLanes(DeliverySnapshot? carried)
        {
            _hostLanes.Clear();
            if (carried == null)
            {
                return;
            }
            foreach (var message in carried.SentCommands.Concat(carried.Held.Select(h => h.Message)).Concat(carried.Flights.Select(f => f.Message)).OfType<CommandMessage>())
            {
                if (!_laneHandlers.ContainsKey(message.Command) || _hostLanes.ContainsKey(message.Id))
                {
                    continue;
                }
                _hostLanes[message.Id] = new HostLane { Command = message.Command, Sender = message.Lane.Vantage, Recipient = message.Lane.Craft, Args = message.Args };
                var label = message.Args is Dictionary<string, object?> map && map.TryGetValue("label", out var text) ? text as string ?? "" : "";
                if (label.Length > 0)
                {
                    _pending.Add(PendingForHostLane(message, label, message.SentUt, null, null));
                }
            }
        }

        /// <summary>How a report ends a host lane command, or null when it only reports progress.</summary>
        private Commcast.LaneOutcomeKind? LaneOutcomeOf(ReportMessage report)
        {
            if (report.Kind == JourneyKind.Reply)
            {
                return Commcast.LaneOutcomeKind.Delivered;
            }
            var refusal = RefusalOf(report);
            if (refusal == null)
            {
                return null;
            }
            return refusal.Value.Code == FaultCode.CommandCancelled ? Commcast.LaneOutcomeKind.Cancelled : Commcast.LaneOutcomeKind.Expired;
        }

        /// <summary>A command the host sent down a lane has ended at its sender's centre: its entry leaves the queue and its owner is told.</summary>
        private bool EndHostLane(ReportMessage report)
        {
            if (!_hostLanes.TryGetValue(report.About, out var host))
            {
                return false;
            }
            var kind = LaneOutcomeOf(report);
            if (kind == null)
            {
                return true;
            }
            _hostLanes.Remove(report.About);
            _pending.RemoveAll(p => string.Equals(p.Id, report.About, StringComparison.Ordinal));
            if (_laneOutcomes.TryGetValue(host.Command, out var ended))
            {
                try
                {
                    ended(new Commcast.LaneOutcome
                    {
                        MessageId = report.About,
                        Sender = host.Sender,
                        Recipient = host.Recipient,
                        Command = host.Command,
                        Args = host.Args,
                        Kind = kind.Value,
                        AtUt = report.AtUt,
                    });
                }
                catch (Exception ex)
                {
                    LogHostFault("a lane outcome listener threw", ex);
                }
            }
            return true;
        }

        /// <summary>
        /// A game was loaded, carrying <paramref name="carried"/> and
        /// <paramref name="heard"/>: the next tick starts a new timeline and
        /// restores what the save held. When <paramref name="token"/> names a
        /// save this run wrote on the timeline being played, the timeline is
        /// rewound to the save and keeps its history before it; any other save
        /// starts a timeline with no history. Callable from any thread.
        /// </summary>
        /// <param name="savedUt">The UT the save was written at, or negative infinity when it does not say.</param>
        /// <param name="save">The save folder the game belongs to, or null when unknown.</param>
        /// <param name="token">The token the save was stamped with, or null when it carries none.</param>
        public void NoteGameLoaded(DeliverySnapshot? carried, HeardSnapshot? heard = null, double savedUt = double.NegativeInfinity, string? save = null, string? token = null)
        {
            var loaded = new SavedGame(carried ?? new DeliverySnapshot(), heard, savedUt, save, token);
            Volatile.Write(ref _latestSave, loaded);
            Volatile.Write(ref _loadedGame, loaded);
            if (IsOwnSaveOnThisTimeline(token))
            {
                Interlocked.Exchange(ref _gameRewound, 1);
            }
            else
            {
                Interlocked.Exchange(ref _gameLoaded, 1);
            }
            Interlocked.Exchange(ref _loadMarkedAt, 0);
        }

        /// <summary>
        /// The game loaded this process's own latest save. On a scene change that
        /// starts no new timeline. After <see cref="NoteLoadStarted"/> it is a real
        /// load of that save, which may move the clock either way, and is taken as
        /// <see cref="NoteGameLoaded"/>. Callable from any thread.
        /// </summary>
        public void NoteSaveReloaded(DeliverySnapshot? carried, HeardSnapshot? heard = null, double savedUt = double.NegativeInfinity, string? save = null, string? token = null)
        {
            if (Volatile.Read(ref _loadMarkedAt) != 0)
            {
                NoteGameLoaded(carried, heard, savedUt, save, token);
                return;
            }
            Volatile.Write(ref _latestSave, new SavedGame(carried ?? new DeliverySnapshot(), heard, savedUt, save, token));
        }

        /// <summary>
        /// The game was saved at <paramref name="ut"/>, holding
        /// <paramref name="delivery"/> and <paramref name="heard"/>, stamped with
        /// <paramref name="token"/>. Callable from any thread.
        ///
        /// <para>The newest save written or loaded is what any later reset of
        /// the timeline restores from, when that save lies behind the instant
        /// the timeline restarts at. A quickload turns the clock back before
        /// the game hands the save's record over, and a resumed game has been
        /// seen to reset twice a tick apart, so a record handed over once and
        /// used once left a centre with an older save's knowledge or with
        /// none. A rewind to before the newest save restores nothing of it:
        /// the load that caused it brings its own record.</para>
        /// </summary>
        public void NoteSaved(DeliverySnapshot? delivery, HeardSnapshot? heard, double ut, string? save = null, string? token = null)
        {
            Volatile.Write(ref _latestSave, new SavedGame(delivery ?? new DeliverySnapshot(), heard, ut, save, token));
            RememberOwnSave(token, ut);
        }

        private Func<HeardSnapshot?>? _heardNow;
        private Action<HeardSnapshot?>? _heardRestore;

        public void SetHeardStore(Func<HeardSnapshot?> now, Action<HeardSnapshot?> restoreAtReset)
        {
            _heardNow = now;
            _heardRestore = restoreAtReset;
        }

        /// <summary>
        /// What every command centre has heard of every craft right now, for
        /// saving with the game, or null when nothing here keeps it. While a
        /// loaded game waits for the tick that restores it, what it carried is
        /// what the game holds. Callable from any thread.
        /// </summary>
        public HeardSnapshot? HeardSnapshotNow()
        {
            var loaded = Volatile.Read(ref _loadedGame);
            if (loaded != null && _heardNow != null)
            {
                return loaded.Heard ?? new HeardSnapshot(new HeardAtCentre[0]);
            }
            return _heardNow?.Invoke();
        }

        private void CreateDelivery()
        {
            _delivery = new DeliveryNetwork(
                _clock,
                new EngineDeliveryLinks(this),
                // No shared plan: an engine nobody hands plans to holds a command
                // with no live path until one opens.
                new PlanRoutes(null),
                ExecuteDelivered,
                OnJourneyReport,
                beliefs: SenderPlans,
                deliverSpan: OnSpanDelivered)
            {
                Diagnostics = LogHost,
            };
        }

        private void DeclareDeliveryChannels()
        {
            CreateDelivery();
            _channelDeclarations[JourneyTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = JourneyTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed to the centre that sent the command, and to no other.
                // Each report is true as of when it was made at its node, and
                // reaches its centre when its own journey through the network
                // landed, which is the delay it is recorded under.
                Delay = DelayRole.Delayed,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            };
            _addressedTopics.Add(JourneyTopic);
            // A centre's journey is state, and an addressed sample is not kept for
            // whoever subscribes after it landed, so a session that has just sat
            // down is told its centre's journey again.
            OnAddressedSubscribed(JourneyTopic, centre => PublishJourney(centre, _clock.Now(), 0.0));

            _commandDeclarations[UplinkCancelCommand] = new CommandDeclaration { Command = UplinkCancelCommand };
            _commandArgTypes[UplinkCancelCommand] = typeof(UplinkCancelRequest);
            _commandDeclarations[UplinkResendCommand] = new CommandDeclaration { Command = UplinkResendCommand };
            _commandArgTypes[UplinkResendCommand] = typeof(UplinkResendRequest);
            _commandDeclarations[UplinkDismissCommand] = new CommandDeclaration { Command = UplinkDismissCommand };
            _commandArgTypes[UplinkDismissCommand] = typeof(UplinkDismissRequest);
        }

        /// <summary>The journey reports that have reached <paramref name="centre"/>, about its own commands, oldest first.</summary>
        internal CommsJourney JourneyAt(string centre)
        {
            var mine = new CommsJourney { Epoch = _courier.CurrentEpoch };
            foreach (var e in _journey)
            {
                if (_journeyVantage.TryGetValue(e.Id, out var vantage) && string.Equals(vantage, centre, StringComparison.Ordinal))
                {
                    mine.Events.Add(e);
                }
            }
            return mine;
        }

        /// <summary>
        /// Sends <paramref name="centre"/> its journey, true as of
        /// <paramref name="validAtUt"/> and arriving
        /// <paramref name="afterSeconds"/> later, and sends it to nobody else.
        /// </summary>
        private void PublishJourney(string centre, double validAtUt, double afterSeconds)
        {
            JourneyKeyframes.Said(JourneyTopic, centre, validAtUt + Math.Max(0.0, afterSeconds));
            PublishAddressedTo(
                JourneyTopic,
                JourneyAt(centre),
                validAtUt,
                new Dictionary<string, double>(StringComparer.Ordinal) { [centre] = Math.Max(0.0, afterSeconds) });
        }

        private readonly Dictionary<string, string> _journeyVantage = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>What an operator is told when an order would reuse the number of one already waiting to be sent.</summary>
        internal const string OrderAlreadyWaitingDetail = "Another order with the same number is already waiting to be sent, so this one was not sent.";

        /// <summary>What an operator is told when an order for the active craft is pressed with no craft loaded.</summary>
        internal const string NoActiveCraftDetail = "The game is not in flight, so no craft is the active vessel to receive this order.";

        /// <summary>
        /// Refuses at the press an order for the active craft that the operator
        /// pressed while looking at another one. The screen runs a signal delay
        /// behind the game, so the craft it shows can already have been switched
        /// away from; tagging the order with the craft that is active now would
        /// send it to a craft the operator had not seen. True when refused.
        /// </summary>
        private bool RefuseIfAnotherCraftIsActive(DispatchCommandJob job, string node)
        {
            if (!SeenAnotherCraft(job, node))
            {
                return false;
            }
            RememberNotice(job, null);
            job.OnResult(CommandResult.Fail(CommandErrorCode.WrongState, SwitchDetailFor(job)));
            job.Done?.Set();
            return true;
        }

        /// <summary>
        /// Refuses a delayed command or a scene operation sent from a run or a
        /// timeline that is no longer the game's, since the world it was aimed at
        /// is gone. A request that states no timeline is refused the same way. A
        /// command about the game rather than the flight is not checked, so a
        /// screen a moment behind can still pause. True when refused.
        /// </summary>
        private bool RefuseIfFromAnotherTimeline(DispatchCommandJob job)
        {
            if (job.SeenBootId == null || !(ResolveCommandDelay(job.Command) || FlightOpsCommandProvider.IsSceneOperation(job.Command)))
            {
                return false;
            }
            if (string.Equals(job.SeenBootId, BootId, StringComparison.Ordinal) && job.SeenEpoch == _courier.CurrentEpoch)
            {
                return false;
            }
            job.OnRefused?.Invoke(FaultCode.UndoneByLoad, "A game load has replaced the timeline this was sent from, so it will not run.");
            return true;
        }

        /// <summary>
        /// True when <paramref name="job"/> is for the active craft and names a
        /// different one as the craft the operator saw. Never true of a command
        /// that follows the active vessel, which is sent to the craft that is
        /// active now.
        /// </summary>
        private bool SeenAnotherCraft(DispatchCommandJob job, string node) =>
            !string.IsNullOrEmpty(job.SeenVesselId)
            && string.Equals(node, NodeId, StringComparison.Ordinal)
            && _activeCraftLoaded
            && !string.Equals("vessel:" + job.SeenVesselId, _activeCraftId, StringComparison.Ordinal)
            && !FollowsActiveVessel(job.Command);

        /// <summary>
        /// Whether <paramref name="command"/> sets a state on whichever craft is
        /// active, by its tag in the contract or its Uplink's declaration. Such a
        /// command pressed as the game switches craft is not refused for naming
        /// the craft switched away from.
        /// </summary>
        private bool FollowsActiveVessel(string command) =>
            CommandDelayCatalog.FollowsActiveVessel(command)
            || (_commandDeclarations.TryGetValue(command, out var declaration) && declaration.FollowsActiveVessel);

        /// <summary>What an operator is told when an order is pressed for a craft the game has already switched away from.</summary>
        /// <summary>The craft id a client sends when it read a craft and the game has since withdrawn it, with no new one read yet. No craft has it.</summary>
        internal const string CraftBeingSwitchedTo = "unknown";

        /// <summary>What an operator is told when an order is pressed while the screen has not yet heard the craft being switched to.</summary>
        internal const string StillSwitchingDetail = "Still switching vessels, so this order was not sent.";

        /// <summary>The refusal for <paramref name="job"/>: still switching when the screen has no craft yet, otherwise switched away.</summary>
        private static string SwitchDetailFor(DispatchCommandJob job) =>
            string.Equals(job.SeenVesselId, CraftBeingSwitchedTo, StringComparison.Ordinal)
                ? StillSwitchingDetail
                : SwitchedAwayDetail;

        internal const string SwitchedAwayDetail = "The active vessel has changed since the one on screen was current, so this order was not sent.";

        /// <summary>The craft id a courier node addresses, or null for one that is not a craft.</summary>
        private string? CraftIdFor(string node)
        {
            if (string.Equals(node, NodeId, StringComparison.Ordinal))
            {
                return _activeCraftId;
            }
            return node.StartsWith(FleetNodePrefix, StringComparison.Ordinal)
                ? "vessel:" + node.Substring(FleetNodePrefix.Length)
                : null;
        }

        /// <summary>Refuses at the press an order for the active craft when the game has no craft loaded as the active vessel. True when refused.</summary>
        private bool RefuseIfNoCraftIsLoaded(DispatchCommandJob job, string node)
        {
            if (!_activeCraftKnown || _activeCraftLoaded || _activeCraftId == null || !string.Equals(node, NodeId, StringComparison.Ordinal))
            {
                return false;
            }
            RememberNotice(job, null);
            job.OnResult(CommandResult.Fail(CommandErrorCode.WrongScene, NoActiveCraftDetail));
            job.Done?.Set();
            return true;
        }

        /// <summary>
        /// Takes a delayed command onto store-and-forward when it is addressed to a
        /// craft and is not a continuous input; a throttle or a fly-by-wire axis is
        /// sent live, or accepted with a warning and dropped where it would have
        /// waited. A switch on a control channel, lights or gear, is a command like
        /// any other, held and forwarded. True when taken.
        /// </summary>
        private bool TryDispatchHeld(DispatchCommandJob job, string node)
        {
            var craft = CraftIdFor(node);
            if (craft == null)
            {
                return false;
            }
            // Only a command centre holds a plan to send on. A dispatch from the
            // delay exemption, or from a vantage that is no active centre, has
            // nothing to reckon from and takes the path it always did.
            if (SenderPlans.Reckons && !_activeCentreIds.Contains(job.Vantage))
            {
                return false;
            }
            /* A command for the active craft runs only on the craft the game has
               loaded as the active vessel, so with none loaded it can never run, and
               waiting for a link would not change that. It is refused here, where the
               operator pressed, rather than after the light has landed. */
            if (RefuseIfNoCraftIsLoaded(job, node))
            {
                return true;
            }
            if (IsContinuousInput(job))
            {
                return DroppedAsContinuousAcrossAHold(job, craft);
            }

            var now = PressUt();
            var lane = new LaneKey(_courier.CurrentEpoch, job.Vantage, craft);
            _laneCraftNodes[craft] = node;
            var requestId = NextRequestId();
            var arriveBefore = ArriveBeforeUt(job);
            CommandMessage message;
            try
            {
                message = _delivery.SendCommand(lane, job.Command, job.Args, node, null, now, arriveBefore, requestId, job.ClientRequestId, ++_sendOrder);
            }
            catch (DuplicateMessageIdException duplicate)
            {
                LogHost("command \"" + job.Command + "\" was refused: " + duplicate.Message);
                RememberNotice(job, null);
                job.OnResult(CommandResult.Fail(CommandErrorCode.WrongState, OrderAlreadyWaitingDetail));
                job.Done?.Set();
                return true;
            }
            job.Carried = true;
            DeliveryMessagesBudget.Record(1, now);
            _deliveryJobs[message.Id] = job;
            if (job.SessionId != null)
            {
                _pendingDispatcher[requestId] = job.SessionId;
            }

            var prediction = Predict(lane, now, message.DeleteAtUt);
            if (SenderPlans.Reckons && lane.Vantage != lane.Craft)
            {
                _predictedJourneys[requestId] = new PredictedJourney(lane, now, prediction.Route ?? new PlannedHop[0], message.DeleteAtUt);
            }
            // No arrival predicted is no figure at all, never a figure of zero.
            var oneWay = prediction.ArrivalUt != null ? Math.Max(0.0, prediction.ArrivalUt.Value - now) : (double?)null;
            _pending.Add(new PendingUplink
            {
                Id = requestId,
                ClientRequestId = job.ClientRequestId,
                Command = job.Command,
                Label = job.Label ?? "",
                Topic = job.Topic ?? "",
                Vantage = job.Vantage,
                DispatchedAt = now,
                OneWaySeconds = oneWay,
                LaneSeq = message.LaneSeq,
                Craft = craft,
                ExpiresAtUt = message.DeleteAtUt,
                PredictedArrivalUt = prediction.ArrivalUt,
                PredictedReplyUt = prediction.ReplyUt,
                PredictedHeldAt = prediction.HeldAt,
                PredictedHeldUntilUt = prediction.HeldUntilUt,
                PredictedHeldFromUt = prediction.HeldFromUt,
                CancelDeadlineUt = prediction.CancelDeadlineUt,
                // What a switch on a control channel asked for, as the live path carries it for a throttle.
                CommandedValue = CommandedScalar(job),
                Attempts = 1,
                Members = job.GroupMembers?.Select(member => member.ClientRequestId).ToList() ?? new List<string> { requestId },
                MemberCommands = job.GroupMembers?.Select(member => member.Command).ToList() ?? new List<string> { job.Command },
            });
            // No arrival predicted: the centre's plan knows no route to the craft, whatever the live link says, so the command waits here with no release time.
            /* A centre that holds no plan yet has said nothing about a route: its first plan is under a second away. */
            var planHeld = !SenderPlans.Reckons || SenderPlans.PlanOf(lane.Vantage) != null;
            var noRoute = prediction.ArrivalUt == null && planHeld
                ? NoRoutePlannedWarning(message.DeleteAtUt)
                : null;
            if (job.OnAcceptedHeld != null)
            {
                job.OnAcceptedHeld(oneWay, prediction.ReplyUt, message.DeleteAtUt, noRoute);
            }
            else
            {
                job.OnAccepted?.Invoke(oneWay);
                if (noRoute != null)
                {
                    job.OnWarned?.Invoke(noRoute);
                }
            }
            SettleAtOnce(now);
            job.Done?.Set();
            return true;
        }

        /// <summary>What the operator is told when a command is held with no route planned to its craft, at the moment it is sent.</summary>
        internal static string NoRoutePlannedWarning(double? expiresAtUt) =>
            "This centre's plan has no route to the craft, so the command waits here with no release time"
            + (expiresAtUt == null ? "" : " and is dropped at UT " + expiresAtUt.Value.ToString("0", System.Globalization.CultureInfo.InvariantCulture) + " if none appears")
            + ". The link readings can still say connected: they come from the game's own network, not from the plan.";

        /// <summary>
        /// Lets what is due at this very instant happen now, so a command whose
        /// route has no delay is sent, run and answered inside the dispatch rather
        /// than on the next two ticks. Ticks follow the game's sample cadence, one
        /// a second at normal speed, so waiting for them put every such command
        /// two seconds from its answer. Bounded: each pass can only act on what the
        /// last one made due at the same instant (the send, the arrival, the reply).
        /// </summary>
        private void SettleAtOnce(double now)
        {
            for (var pass = 0; pass < SettlePasses; pass++)
            {
                if (_clockBehind)
                {
                    // The clock still owes callbacks from before this instant; the network is looked over once they have fired.
                    _settleOwedAt = now;
                    return;
                }
                _delivery.Tick(now);
                AdvanceClock(now);
            }
        }

        private const int SettlePasses = 4;

        /// <summary>What a journey report says of a continuous input dropped where it would have waited.</summary>
        internal const string ContinuousInputDropped = "it would have waited here, and a continuous input is not held";

        /// <summary>
        /// Takes a continuous input, a throttle or a fly-by-wire axis, whose
        /// sending centre's own plan says it would wait at a node on the way to
        /// the craft. It is accepted, with a warning that it will be lost where
        /// it waits, and it is dropped there: at the centre at once when the
        /// first hop is shut, or at the relay it would have reached, in which
        /// case the centre learns of it when a report from that relay could have
        /// come home. True when it was taken.
        ///
        /// <para>Sending it is the operator's call, not the instrument's: the
        /// centre and the pilot may have agreed a manoeuvre that opens the way.
        /// So it is never refused. It is never held either, because a held
        /// stream of stick positions arrives as a wall of stale ones.</para>
        ///
        /// <para>The centre's own plan decides, and never the live link, so
        /// nothing here tells the operator anything the centre has not heard. A
        /// plan that says the way is open leaves the write on the path it has
        /// always taken, as does a centre holding no plan at all, which has
        /// nothing to judge by. A wait no longer than a dish takes to turn is
        /// not a hold (<see cref="ContinuousInput.NotAHoldSeconds"/>).</para>
        /// </summary>
        private bool DroppedAsContinuousAcrossAHold(DispatchCommandJob job, string craft)
        {
            if (!SenderPlans.Reckons || string.Equals(job.Vantage, craft, StringComparison.Ordinal))
            {
                return false;
            }
            var plan = SenderPlans.PlanOf(job.Vantage);
            if (plan == null)
            {
                return false;
            }
            var now = PressUt();
            var route = plan.Route(job.Vantage, craft, now, now + DeliveryNetwork.CommandLifetimeSeconds);
            var hold = ContinuousInput.FirstHold(route, job.Vantage, now);
            if (hold == null)
            {
                return false;
            }

            var at = hold.Value.At;
            var droppedUt = hold.Value.ArrivesUt;
            // A report from the node it is dropped at takes as long to come home as the input took to get there.
            var knownUt = droppedUt + (droppedUt - now);
            var requestId = NextRequestId();
            var lane = new LaneKey(_courier.CurrentEpoch, job.Vantage, craft);
            _deliveryJobs[requestId] = job;
            if (job.SessionId != null)
            {
                _pendingDispatcher[requestId] = job.SessionId;
            }
            var warning = "A continuous input is lost if it has to wait, and this centre's plan says it would wait at "
                + NameOfNode(job.Vantage, at) + ". Fly this from a pilot aboard or leave it to automation on the craft.";
            job.PendingId = requestId;
            _pending.Add(new PendingUplink
            {
                Id = requestId,
                ClientRequestId = job.ClientRequestId,
                Command = job.Command,
                Label = job.Label ?? "",
                Topic = job.Topic ?? "",
                Vantage = job.Vantage,
                DispatchedAt = now,
                // It reaches no craft, so there is no light-time to the craft to quote.
                OneWaySeconds = null,
                Craft = craft,
                PredictedReplyUt = knownUt,
                PredictedHeldAt = at,
                Warning = warning,
                CommandedValue = CommandedScalar(job),
                Attempts = 1,
                Members = new List<string> { requestId },
            });

            if (job.OnAcceptedHeld != null)
            {
                job.OnAcceptedHeld(null, knownUt, null, warning);
            }
            else
            {
                job.OnAccepted?.Invoke(null);
                job.OnWarned?.Invoke(warning);
            }

            // What was sent on a timeline the game has since left never happened on this one.
            void Dropped()
            {
                if (_courier.CurrentEpoch != lane.Epoch)
                {
                    return;
                }
                // The pending backstop may have let the request go a moment before
                // the report it was waiting for; the report still settles it.
                _deliveryJobs[requestId] = job;
                OnJourneyReport(new ReportMessage
                {
                Id = requestId + "-dropped",
                To = job.Vantage,
                Kind = JourneyKind.Discarded,
                About = requestId,
                Lane = lane,
                At = at,
                AtUt = droppedUt,
                    LandedUt = knownUt,
                    Detail = ContinuousInputDropped,
                });
            }
            if (knownUt <= now)
            {
                Dropped();
            }
            else
            {
                _clock.Schedule(knownUt, Dropped);
            }
            job.Done?.Set();
            return true;
        }

        /// <summary>
        /// The signal delay the sending centre's own plan gives a control-channel
        /// write that the plan lets through: the way to the craft open all the
        /// way, nothing waiting. Null for anything else, which is timed as it
        /// always was.
        ///
        /// <para>The accept frame and the pending entry carry this and never the
        /// live path's figure, because the live path knows whether the far link
        /// is up. A write the plan lets through is accepted on it whatever the
        /// link is really doing.</para>
        /// </summary>
        private double? PlannedLiveSeconds(DispatchCommandJob job, string node)
        {
            var craft = CraftIdFor(node);
            if (craft == null || !IsContinuousInput(job) || !SenderPlans.Reckons
                || !_activeCentreIds.Contains(job.Vantage)
                || string.Equals(job.Vantage, craft, StringComparison.Ordinal))
            {
                return null;
            }
            var now = PressUt();
            var route = SenderPlans.PlanOf(job.Vantage)?.Route(job.Vantage, craft, now, now + DeliveryNetwork.CommandLifetimeSeconds);
            if (route == null || route.Count == 0)
            {
                return null;
            }
            return Math.Max(0.0, route[route.Count - 1].ArriveUt - now);
        }

        /// <summary>
        /// The deadline a command's own declared arrive-before field carries, when
        /// it has one and the args set it. One args type can declare several
        /// commands, as the six on/off switches share theirs, so the declaration
        /// read is the one naming this command.
        /// </summary>
        private double? ArriveBeforeUt(DispatchCommandJob job)
        {
            if (job.GroupMembers != null)
            {
                // A deadline on one member binds the whole group.
                return job.GroupMembers.Select(ArriveBeforeUt).Where(ut => ut != null).Min();
            }
            var attribute = CommandAttribute(job.Command);
            if (string.IsNullOrEmpty(attribute?.ArriveBefore) || !(job.Args is IDictionary<string, object?> args))
            {
                return null;
            }
            var key = char.ToLowerInvariant(attribute!.ArriveBefore![0]) + attribute.ArriveBefore.Substring(1);
            return args.TryGetValue(key, out var value) && value is double ut && !double.IsNaN(ut) && !double.IsInfinity(ut) ? ut : (double?)null;
        }

        private readonly struct DeliveryPrediction
        {
            public DeliveryPrediction(double? arrivalUt, double? replyUt, string? heldAt, double? heldUntilUt, double? cancelDeadlineUt, IReadOnlyList<PlannedHop>? route = null, double? heldFromUt = null)
            {
                Route = route;
                HeldFromUt = heldFromUt;
                ArrivalUt = arrivalUt;
                ReplyUt = replyUt;
                HeldAt = heldAt;
                HeldUntilUt = heldUntilUt;
                CancelDeadlineUt = cancelDeadlineUt;
            }

            public double? ArrivalUt { get; }

            public double? ReplyUt { get; }

            public string? HeldAt { get; }

            public double? HeldUntilUt { get; }

            /// <summary>When it reaches <see cref="HeldAt"/>, where it waits until <see cref="HeldUntilUt"/>.</summary>
            public double? HeldFromUt { get; }

            public double? CancelDeadlineUt { get; }

            /// <summary>The planned hops from the sender the prediction was read from, or null where it was not read from a plan.</summary>
            public IReadOnlyList<PlannedHop>? Route { get; }
        }

        /// <summary>
        /// What the sending centre predicts for a command sent now: when it arrives,
        /// where it first waits, when its reply comes back, and the last moment a
        /// cancel could still stop it.
        ///
        /// <para>From the centre's own plan, and so from nothing it has not heard.
        /// A prediction made from the live path would put the far end's link state
        /// on the sender's screen the instant it pressed send. Only an engine with
        /// no planner, which has no belief to predict from, reads the live path.</para>
        /// </summary>
        private DeliveryPrediction Predict(LaneKey lane, double now, double deleteAt)
        {
            if (string.Equals(lane.Vantage, lane.Craft, StringComparison.Ordinal))
            {
                return new DeliveryPrediction(now, now, null, null, null);
            }
            IDeliveryRoutes? routes;
            if (SenderPlans.Reckons)
            {
                routes = SenderPlans.PlanOf(lane.Vantage);
            }
            else
            {
                var links = new EngineDeliveryLinks(this);
                var live = links.LivePath(lane.Vantage, lane.Craft);
                if (live != null)
                {
                    var arrival = now + live.Value;
                    var back = links.LivePath(lane.Craft, lane.Vantage) ?? live.Value;
                    // Nothing waits, so the craft is the only stopping place: a cancel
                    // sent at t lands at t + light, which beats the command only if sent
                    // before it, which nothing can be on an unchanged plan.
                    return new DeliveryPrediction(arrival, arrival + back, null, null, null);
                }
                routes = new PlanRoutes(null);
            }
            if (routes == null)
            {
                return new DeliveryPrediction(null, null, lane.Vantage, null, deleteAt);
            }
            var prediction = ForecastFrom(lane, lane.Vantage, now, now, deleteAt, routes);
            return prediction.Route == null ? new DeliveryPrediction(null, null, lane.Vantage, null, deleteAt) : OnTheLedgerFlight(lane, lane.Vantage, now, prediction);
        }

        /*
         * A command the plan believes open all the way flies as one flight whose
         * length is the ledger's path when it has one, and the plan's own only
         * when it has none (DeliveryNetwork.Launch), so that is the arrival and
         * reply quoted. A command that waits on the way, or that has left its
         * centre, is left on the plan: no flight has a length to read yet.
         */
        private DeliveryPrediction OnTheLedgerFlight(LaneKey lane, string start, double now, DeliveryPrediction planned)
        {
            if (planned.ArrivalUt == null || planned.HeldAt != null || !string.Equals(start, lane.Vantage, StringComparison.Ordinal))
            {
                return planned;
            }
            var links = new EngineDeliveryLinks(this);
            var forward = links.LivePath(lane.Vantage, lane.Craft);
            if (forward == null)
            {
                return planned;
            }
            var arrival = now + forward.Value;
            var back = links.LivePath(lane.Craft, lane.Vantage) ?? forward.Value;
            return new DeliveryPrediction(arrival, arrival + back, null, null, planned.CancelDeadlineUt, planned.Route);
        }

        /// <summary>
        /// What the sending centre's plan predicts for a command it believes
        /// stands at <paramref name="start"/>, ready to leave at
        /// <paramref name="readyUt"/>: where it next waits and until when, its
        /// arrival and reply, and its cancel deadline. With no route on, it waits
        /// where it is with no arrival to quote, and the route is null.
        /// </summary>
        private static DeliveryPrediction ForecastFrom(LaneKey lane, string start, double readyUt, double now, double deleteAt, IDeliveryRoutes routes)
        {
            var route = routes.Route(start, lane.Craft, readyUt, deleteAt, turnsOnTheWay: true);
            if (route == null || route.Count == 0)
            {
                var cancel = start == lane.Vantage ? deleteAt : LatestSendToReach(lane.Vantage, start, now, deleteAt, routes);
                return new DeliveryPrediction(null, null, start, null, cancel);
            }
            var arrivalUt = route[route.Count - 1].ArriveUt;
            string? heldAt = null;
            double? heldUntil = null;
            double? heldFrom = null;
            var at = readyUt;
            for (var i = 0; i < route.Count; i++)
            {
                if (route[i].DepartUt > at + 1e-6)
                {
                    heldAt = i == 0 ? start : route[i - 1].To;
                    heldUntil = route[i].DepartUt;
                    heldFrom = at;
                    break;
                }
                at = route[i].ArriveUt;
            }
            var replyRoute = routes.Route(lane.Craft, lane.Vantage, arrivalUt, double.PositiveInfinity);
            var reply = replyRoute != null && replyRoute.Count > 0 ? replyRoute[replyRoute.Count - 1].ArriveUt : (double?)null;
            return new DeliveryPrediction(arrivalUt, reply, heldAt, heldUntil, CancelDeadline(lane, start, readyUt, now, route, routes), route, heldFrom);
        }

        /// <summary>The planned hops a held command's pending prediction was last read from, by its pending id. Courier-thread-only.</summary>
        private readonly Dictionary<string, PredictedJourney> _predictedJourneys = new Dictionary<string, PredictedJourney>(StringComparer.Ordinal);

        private sealed class PredictedJourney
        {
            public PredictedJourney(LaneKey lane, double sentUt, IReadOnlyList<PlannedHop> hops, double deleteAt)
            {
                Lane = lane;
                SentUt = sentUt;
                Hops = hops;
                DeleteAt = deleteAt;
            }

            public LaneKey Lane { get; }

            public double SentUt { get; }

            /// <summary>From the sender, as the centre believes the command has gone and will go.</summary>
            public IReadOnlyList<PlannedHop> Hops { get; }

            public double DeleteAt { get; }
        }

        /// <summary>
        /// Keeps each held command's pending prediction on what its centre's plan
        /// says now. Where the command stands is read off the hops it was last
        /// predicted to take, and the rest of its way is planned again from
        /// there: when that differs, because a relay stopped turning its dish or
        /// the plan learned of a move, the hold, arrival, reply and cancel
        /// deadline follow. Every tick, since a wait can be shorter than a
        /// second, and planned in full only when the way on has changed.
        /// </summary>
        private void FollowPendingPredictions(double now)
        {
            if (_predictedJourneys.Count == 0 || !SenderPlans.Reckons)
            {
                return;
            }
            var live = new HashSet<string>(StringComparer.Ordinal);
            foreach (var entry in _pending)
            {
                live.Add(entry.Id);
                if (!_predictedJourneys.TryGetValue(entry.Id, out var journey) || journey.Lane.Epoch != _courier.CurrentEpoch)
                {
                    continue;
                }
                var routes = SenderPlans.PlanOf(journey.Lane.Vantage);
                var (start, readyUt, taken) = Standing(journey, now);
                if (routes == null || start == journey.Lane.Craft)
                {
                    continue;
                }
                if (SameWay(routes.Route(start, journey.Lane.Craft, readyUt, journey.DeleteAt, turnsOnTheWay: true), journey.Hops, taken, now))
                {
                    continue;
                }
                var next = OnTheLedgerFlight(journey.Lane, start, journey.SentUt, ForecastFrom(journey.Lane, start, readyUt, now, journey.DeleteAt, routes));
                entry.PredictedHeldAt = next.HeldAt;
                entry.PredictedHeldUntilUt = next.HeldUntilUt;
                entry.PredictedHeldFromUt = next.HeldFromUt;
                entry.PredictedArrivalUt = next.ArrivalUt;
                entry.PredictedReplyUt = next.ReplyUt;
                entry.CancelDeadlineUt = next.CancelDeadlineUt;
                var hops = journey.Hops.Take(taken).ToList();
                if (next.Route != null)
                {
                    hops.AddRange(next.Route);
                }
                _predictedJourneys[entry.Id] = new PredictedJourney(journey.Lane, journey.SentUt, hops, journey.DeleteAt);
            }
            foreach (var id in _predictedJourneys.Keys.Where(id => !live.Contains(id)).ToList())
            {
                _predictedJourneys.Remove(id);
            }
        }

        /// <summary>
        /// The last node a command is believed to have reached on the hops it was
        /// predicted to take, when it got there, and how many hops lie behind it.
        /// A departure is not counted as made, because the plan can learn after
        /// the predicted moment that the way it was to leave by was shut. Ready is
        /// when it reached the node, never now: a wait that began on arrival, such
        /// as a dish turning, is not begun again by planning it again.
        /// </summary>
        private static (string Start, double ReadyUt, int Taken) Standing(PredictedJourney journey, double now)
        {
            var hops = journey.Hops;
            var taken = 0;
            while (taken < hops.Count && hops[taken].ArriveUt <= now)
            {
                taken++;
            }
            return taken == 0
                ? (journey.Lane.Vantage, journey.SentUt, 0)
                : (hops[taken - 1].To, hops[taken - 1].ArriveUt, taken);
        }

        /// <summary>
        /// Whether a route planned again is the one already predicted for the hops
        /// after the first <paramref name="taken"/>: the same nodes, and the same
        /// times for every hop not yet due to leave. A hop already under way is
        /// not moved by a plan made since, which starts later than it left.
        /// </summary>
        private static bool SameWay(IReadOnlyList<PlannedHop>? again, IReadOnlyList<PlannedHop> before, int taken, double now)
        {
            if (again == null)
            {
                return before.Count == taken;
            }
            if (again.Count != before.Count - taken)
            {
                return false;
            }
            for (var i = 0; i < again.Count; i++)
            {
                var was = before[taken + i];
                if (again[i].To != was.To)
                {
                    return false;
                }
                if (was.DepartUt > now && (Math.Abs(again[i].DepartUt - was.DepartUt) > 1e-6 || Math.Abs(again[i].ArriveUt - was.ArriveUt) > 1e-6))
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>
        /// The latest send time at which a cancel still reaches a stopping place
        /// before the command leaves it: the sender while it is held there, each
        /// predicted hold, and the craft before the command can run.
        /// </summary>
        private static double? CancelDeadline(LaneKey lane, string start, double readyUt, double now, IReadOnlyList<PlannedHop> route, IDeliveryRoutes routes)
        {
            double? best = null;
            void Consider(double? candidate)
            {
                if (candidate != null && candidate.Value >= now)
                {
                    best = best == null ? candidate : Math.Max(best.Value, candidate.Value);
                }
            }
            var at = readyUt;
            for (var i = 0; i < route.Count; i++)
            {
                var holdNode = i == 0 ? start : route[i - 1].To;
                if (route[i].DepartUt > at + 1e-6)
                {
                    if (holdNode == lane.Vantage)
                    {
                        Consider(route[i].DepartUt);
                    }
                    else
                    {
                        Consider(LatestSendToReach(lane.Vantage, holdNode, now, route[i].DepartUt, routes));
                    }
                }
                at = route[i].ArriveUt;
            }
            Consider(LatestSendToReach(lane.Vantage, lane.Craft, now, route[route.Count - 1].ArriveUt, routes));
            return best;
        }

        /// <summary>The latest send time from <paramref name="from"/> that reaches <paramref name="to"/> by <paramref name="byUt"/>, from the travel time of a cancel sent now.</summary>
        private static double? LatestSendToReach(string from, string to, double now, double byUt, IDeliveryRoutes routes)
        {
            var route = routes.Route(from, to, now, byUt, turnsOnTheWay: true);
            if (route == null || route.Count == 0)
            {
                return null;
            }
            var travel = route[route.Count - 1].ArriveUt - now;
            return byUt - travel;
        }

        /// <summary>Runs a command that reached its craft on the held path.</summary>
        private object? ExecuteDelivered(CommandMessage message, double atUt)
        {
            if (_laneHandlers.TryGetValue(message.Command, out var arrives))
            {
                // The host's own command between two centres: it runs here, on the Courier thread, and no craft or gate is asked.
                return arrives(new Commcast.LaneArrival
                {
                    MessageId = message.Id,
                    Sender = message.Lane.Vantage,
                    Recipient = message.Lane.Craft,
                    Command = message.Command,
                    Args = message.Args,
                    SentUt = message.SentUt,
                    AtUt = atUt,
                }) ?? CommandResult.Ok();
            }
            var craft = string.Equals(message.ExecNode, NodeId, StringComparison.Ordinal) ? message.Lane.Craft : null;
            if (string.Equals(message.Command, GroupCommandId, StringComparison.Ordinal))
            {
                return NotOnTheActiveCraft(craft, _activeCraftId, _activeCraftLoaded) ?? ExecuteGroupDelivered(message, craft);
            }
            return RunArrived(message.Command, message.Args, message.Lane.Vantage, craft);
        }

        /// <summary>
        /// Runs a delayed command that has arrived, on either path. One sent to
        /// the active vessel names that craft in <paramref name="craft"/>, and
        /// runs only if it is still the active one and is loaded: the game
        /// applies it through whatever craft is active, so a switch while it was
        /// on the way would otherwise run it on the wrong one. Its gates are
        /// checked again here, since the state they read may have moved since
        /// the press. Both checks are made on the thread that runs the handler.
        /// </summary>
        private object? RunArrived(string command, object? args, string vantage, string? craft)
        {
            var refusal = NotOnTheActiveCraft(craft, _activeCraftId, _activeCraftLoaded);
            if (refusal != null)
            {
                return refusal;
            }
            var followsActive = FollowsActiveVessel(command);
            if (!_executeCommandsOnMainThread)
            {
                return RunArrivedHere(command, args, vantage, craft, followsActive);
            }
            try
            {
                return RunOnMainThread(_ => RunArrivedHere(command, args, vantage, craft, followsActive), null);
            }
            catch (CommandFaultException fault)
            {
                return new HandlerFault(fault.Code, fault.Message);
            }
            catch (Exception ex)
            {
                return new HandlerFault(FaultCode.CommandUnavailable, "the command could not reach the game's main thread: " + SafeExceptionMessage(ex));
            }
        }

        private object? RunArrivedHere(string command, object? args, string vantage, string? craft, bool followsActive)
        {
            var refusal = NotOnTheActiveCraftHere(craft, followsActive);
            if (refusal != null)
            {
                return refusal;
            }
            var gate = Sendable(EvaluateGatesHere(command, new GateArguments(GateSubject(command, args)), null, vantage));
            if (gate.Outcome == GateOutcome.Fail)
            {
                return GateRefusalResult(gate);
            }
            if (gate.Outcome != GateOutcome.Pass)
            {
                return new HandlerFault(FaultCode.CommandUnavailable, GateRefusalReason(command, gate));
            }
            return InvokeCommandHandler(command, args, vantage, onThisThread: true);
        }

        /// <summary>
        /// Why a command sent to <paramref name="craft"/> as the active vessel
        /// cannot run while <paramref name="active"/> is the active craft, or null
        /// when it can. A null <paramref name="craft"/> named no craft and always can.
        /// </summary>
        private static CommandResult? NotOnTheActiveCraft(string? craft, string? active, bool loaded)
        {
            if (craft == null)
            {
                return null;
            }
            if (!string.Equals(craft, active, StringComparison.Ordinal))
            {
                return CommandResult.Fail(CommandErrorCode.WrongState, "the craft it was sent to is no longer the active vessel");
            }
            return loaded
                ? null
                : CommandResult.Fail(CommandErrorCode.WrongState, "the craft it was sent to was not loaded when it arrived, so the game could not apply it");
        }

        /// <summary>
        /// <see cref="NotOnTheActiveCraft"/> against the game's own active vessel,
        /// on the main thread. The Courier's view is the tick's snapshot, and a
        /// switch in the frames between that tick and this one is caught only
        /// here. With no main thread to read, or no vessel capability published,
        /// the snapshot's answer stands. A command for which
        /// <paramref name="followsActive"/> is true runs on the craft that switch
        /// went to, and is refused here only when no craft is loaded.
        /// </summary>
        private CommandResult? NotOnTheActiveCraftHere(string? craft, bool followsActive)
        {
            if (craft == null || !_executeCommandsOnMainThread || !TryReadActiveVessel(out var activeId))
            {
                return null;
            }
            if (activeId == null)
            {
                return NotOnTheActiveCraft(craft, _activeCraftId, loaded: false);
            }
            return NotOnTheActiveCraft(followsActive ? CraftPrefix + activeId : craft, CraftPrefix + activeId, loaded: true);
        }

        /// <summary>The active vessel's id as the game reports it now, null outside flight. False when no vessel capability answers.</summary>
        private bool TryReadActiveVessel(out string? activeId)
        {
            try
            {
                activeId = _kernel.Query<IActiveVessel>(ActiveVesselCapability.Id).ReportedId;
                return true;
            }
            catch (Exception)
            {
                activeId = null;
                return false;
            }
        }

        /// <summary>A journey report reached the centre that sent the command: record it, settle the client's request, and drop a settled pending entry.</summary>
        private void OnJourneyReport(ReportMessage report)
        {
            if (report.Kind == JourneyKind.Expired && _journey.Exists(j => j.Kind == JourneyEventKind.Expired && string.Equals(j.About, report.About, StringComparison.Ordinal)))
            {
                return;
            }
            var kind = KindOf(report.Kind);
            var e = new CommsJourneyEvent
            {
                Id = report.Id,
                About = report.About,
                Craft = report.Lane.Craft,
                LaneSeq = report.LaneSeq,
                Kind = kind,
                At = report.At,
                AtUt = report.AtUt,
                UntilUt = report.UntilUt,
                Detail = report.Detail,
                Missing = report.Missing?.ToList() ?? new List<long>(),
            };
            _journey.Add(e);
            _journeyVantage[e.Id] = report.To;
            if (_journey.Count > JourneyEventCap)
            {
                _journeyVantage.Remove(_journey[0].Id);
                _journey.RemoveAt(0);
            }
            // True when it was made, here when its journey landed: never sooner
            // than light could carry it.
            PublishJourney(report.To, report.AtUt, report.LandedUt - report.AtUt);

            if (EndHostLane(report))
            {
                return;
            }
            if (!_deliveryJobs.TryGetValue(report.About, out var job))
            {
                if (string.IsNullOrEmpty(report.ClientRequestId) || _settledDeliveries.Contains(report.About))
                {
                    return;
                }
                if (report.Kind == JourneyKind.Reply)
                {
                    Reply(report.ClientRequestId, null, report.To, ResponseFrame(report.ClientRequestId, report.Command, report.To, report.AtUt, report.Result), terminal: true);
                    return;
                }
                if (RefusalOf(report) is { } parked)
                {
                    Reply(report.ClientRequestId, null, report.To, ErrorFrame(report.ClientRequestId, parked.Code, parked.Reason), terminal: true);
                }
                return;
            }
            if (report.Kind == JourneyKind.Reply)
            {
                // Listed before Settle takes the entry, which says whether it was late.
                Deliver(job, report.Result, report.About);
                Settle(report.About);
                return;
            }
            if (RefusalOf(report) is { } refusal)
            {
                Settle(report.About);
                NoteFailed(job, refusal.Code, refusal.Reason, report.About);
                job.OnRefused?.Invoke(refusal.Code, refusal.Reason);
            }
        }

        /// <summary>
        /// The refusal a client is told when this report ends its command, or
        /// null when the report does not end it: a copy sent again may yet run,
        /// and most kinds are only progress.
        /// </summary>
        private (FaultCode Code, string Reason)? RefusalOf(ReportMessage report)
        {
            switch (report.Kind)
            {
                case JourneyKind.Expired when report.OtherCopiesOut:
                    return null;
                case JourneyKind.Expired when report.Detail == NoReplyDetail:
                    return (FaultCode.ReplyNotReceived, "No reply came home before it was given up on. It may have run on the craft, and its answer may be waiting there for a link.");
                case JourneyKind.Expired:
                    return (FaultCode.CommandExpired, "It expired at " + report.At + " before it could run.");
                case JourneyKind.Cancelled:
                    return (FaultCode.CommandCancelled, "It was cancelled at " + report.At + ".");
                case JourneyKind.Discarded when report.Detail == "its lane moved on" && report.OtherCopiesOut:
                    return null;
                case JourneyKind.Discarded when report.Detail == "its lane moved on":
                    return (FaultCode.CommandExpired, "Its place on the lane passed before it arrived.");
                case JourneyKind.Discarded when report.Detail == ContinuousInputDropped:
                    return (
                        FaultCode.ContinuousInputWouldWait,
                        "It was dropped at " + NameOfNode(report.To, report.At) + ": it would have waited there for its next window, and a continuous input is not held.");
                case JourneyKind.Discarded when report.Detail == "cancelled":
                    return (FaultCode.CommandCancelled, "It was cancelled at the craft.");
                default:
                    return null;
            }
        }

        /// <summary>What a journey report says of a command the centre gave up on without hearing anything back.</summary>
        internal const string NoReplyDetail = "no reply came home";

        /// <summary>
        /// A held command past its expiry whose settling report never reached
        /// the centre that sent it: nothing can run it now, so the centre reports
        /// the expiry itself and refuses the client's request.
        /// </summary>
        private void ExpireUnreported(PendingUplink entry, double ut)
        {
            OnJourneyReport(new ReportMessage
            {
                Id = entry.Id + "-expired",
                To = entry.Vantage,
                Kind = JourneyKind.Expired,
                About = entry.Id,
                Lane = new LaneKey(_courier.CurrentEpoch, entry.Vantage, entry.Craft),
                LaneSeq = entry.LaneSeq,
                At = entry.Vantage,
                AtUt = ut,
                LandedUt = ut,
                Detail = StillHeldAtCentre(entry) ? null : NoReplyDetail,
            });
        }

        /// <summary>
        /// Predicts as waiting where it is every held command that is still with the
        /// centre that sent it after the moment its plan had it arriving, or that
        /// the centre has not seen reach anyone by the time its reply was due. The plan
        /// did not foresee whatever is keeping it there (a craft out of contact, or
        /// with no electric charge to receive), so when it will leave is not known,
        /// and a command that has not left has no reply to be late.
        /// </summary>
        private void HoldWhatNeverLeft(double now)
        {
            foreach (var entry in _pending)
            {
                if (entry.LaneSeq == null)
                {
                    continue;
                }
                var waitingPastArrival = entry.PredictedArrivalUt is double arrival && now > arrival && _delivery.WaitingAt(entry.Vantage, entry.Id);
                var unseenPastReply = entry.PredictedReplyUt is double reply && now > reply && StillHeldAtCentre(entry);
                if (!waitingPastArrival && !unseenPastReply)
                {
                    continue;
                }
                entry.PredictedHeldAt = entry.Vantage;
                entry.PredictedHeldFromUt = entry.DispatchedAt;
                entry.PredictedHeldUntilUt = null;
                entry.PredictedArrivalUt = null;
                entry.PredictedReplyUt = null;
                entry.ReplyOverdueUt = null;
            }
        }

        /// <summary>Whether the command never got past the centre that sent it, so nothing of it can have run or been answered.</summary>
        private bool StillHeldAtCentre(PendingUplink entry) => _delivery.NeverLeft(entry.Vantage, entry.Id);

        /// <summary>Forgets the client request of a pending entry the backstop pruned, so a report that never comes home holds nothing.</summary>
        private void ForgetDeliveryJobs(PendingUplink entry)
        {
            if (!_deliveryJobs.TryGetValue(entry.Id, out var job))
            {
                return;
            }
            foreach (var copy in _deliveryJobs.Where(j => ReferenceEquals(j.Value, job)).Select(j => j.Key).ToList())
            {
                _deliveryJobs.Remove(copy);
            }
        }

        private const int SettledDeliveryCap = 512;

        /// <summary>
        /// Ids of commands this process has already answered, newest last. A late
        /// report about one of them has no job because it was settled, not
        /// because a restart lost it, so it must not be parked for the client
        /// as a second answer.
        /// </summary>
        private readonly HashSet<string> _settledDeliveries = new HashSet<string>(StringComparer.Ordinal);

        private readonly Queue<string> _settledDeliveryOrder = new Queue<string>();

        private void NoteSettled(string id)
        {
            if (!_settledDeliveries.Add(id))
            {
                return;
            }
            _settledDeliveryOrder.Enqueue(id);
            if (_settledDeliveryOrder.Count > SettledDeliveryCap)
            {
                _settledDeliveries.Remove(_settledDeliveryOrder.Dequeue());
            }
        }

        /// <summary>Forgets a settled command's client request and pending entry, and every copy sent of it.</summary>
        private void Settle(string id)
        {
            if (!_deliveryJobs.TryGetValue(id, out var job))
            {
                return;
            }
            foreach (var copy in _deliveryJobs.Where(j => ReferenceEquals(j.Value, job)).Select(j => j.Key).ToList())
            {
                _deliveryJobs.Remove(copy);
                NoteSettled(copy);
                _pending.RemoveAll(p => string.Equals(p.Id, copy, StringComparison.Ordinal));
                _pendingDispatcher.Remove(copy);
            }
        }

        private static JourneyEventKind KindOf(JourneyKind kind) => kind switch
        {
            JourneyKind.Held => JourneyEventKind.Held,
            JourneyKind.Departed => JourneyEventKind.Departed,
            JourneyKind.Expired => JourneyEventKind.Expired,
            JourneyKind.Cancelled => JourneyEventKind.Cancelled,
            JourneyKind.Waiting => JourneyEventKind.Waiting,
            JourneyKind.Discarded => JourneyEventKind.Discarded,
            JourneyKind.CancelStored => JourneyEventKind.CancelStored,
            JourneyKind.CancelLate => JourneyEventKind.CancelLate,
            JourneyKind.CancelLateHere => JourneyEventKind.CancelLateHere,
            JourneyKind.LostOnLanding => JourneyEventKind.LostOnLanding,
            _ => JourneyEventKind.Ran,
        };

        /// <summary>
        /// Answers a cancel, a send again or a dismissal on the Courier thread, where
        /// the network and the queue live, rather than on the game's main thread.
        /// True when the command was one of the three.
        /// </summary>
        private bool TryHandleUplinkAction(DispatchCommandJob job)
        {
            if (string.Equals(job.Command, UplinkCancelCommand, StringComparison.Ordinal))
            {
                job.OnResult(Cancel(BindCommandArgs(job.Args, typeof(UplinkCancelRequest)) as UplinkCancelRequest, job.Vantage));
                job.Done?.Set();
                return true;
            }
            if (string.Equals(job.Command, UplinkResendCommand, StringComparison.Ordinal))
            {
                job.OnResult(Resend(BindCommandArgs(job.Args, typeof(UplinkResendRequest)) as UplinkResendRequest, job.Vantage));
                job.Done?.Set();
                return true;
            }
            if (string.Equals(job.Command, UplinkDismissCommand, StringComparison.Ordinal))
            {
                job.OnResult(DismissNotice(BindCommandArgs(job.Args, typeof(UplinkDismissRequest)) as UplinkDismissRequest, job.Vantage, job.SessionId));
                job.Done?.Set();
                return true;
            }
            return false;
        }

        private object Cancel(UplinkCancelRequest? request, string vantage)
        {
            if (request == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "This cancel could not be read.");
            }
            if (request.Epoch != _courier.CurrentEpoch)
            {
                return CommandResult.Fail(CommandErrorCode.WrongState, "That command belongs to an earlier timeline.");
            }
            var lane = new LaneKey(request.Epoch, vantage, request.Craft);
            var cancel = _delivery.Cancel(lane, request.LaneSeq, request.AndBehind, _clock.Now());
            if (cancel == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "Nothing it names is still unresolved.");
            }
            return CommandResult<UplinkActionReply>.Ok(new UplinkActionReply { ThroughSeq = cancel.ThroughSeq, ExpiresAtUt = cancel.DeleteAtUt });
        }

        private object Resend(UplinkResendRequest? request, string vantage)
        {
            if (request == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "This send again could not be read.");
            }
            if (request.Epoch != _courier.CurrentEpoch)
            {
                return CommandResult.Fail(CommandErrorCode.WrongState, "That command belongs to an earlier timeline.");
            }
            var lane = new LaneKey(request.Epoch, vantage, request.Craft);
            var entry = _pending.FirstOrDefault(p =>
                p.LaneSeq == request.LaneSeq
                && string.Equals(p.Vantage, vantage, StringComparison.Ordinal)
                && string.Equals(p.Craft, request.Craft, StringComparison.Ordinal));
            if (!HeldOrOverdue(entry, request, vantage, PressUt()))
            {
                return CommandResult.Fail(
                    CommandErrorCode.WrongState,
                    "That command is on its way and its reply is not late. It can be sent again once it is held somewhere or overdue.");
            }
            var copy = _delivery.SendAgain(lane, request.LaneSeq, PressUt(), NextRequestId());
            if (copy == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "That command is already settled, or too late to send again in its place.");
            }
            if (entry != null)
            {
                entry.Attempts = copy.Attempt;
                entry.ExpiresAtUt = Math.Max(entry.ExpiresAtUt ?? 0.0, copy.DeleteAtUt);
                if (_deliveryJobs.TryGetValue(entry.Id, out var job))
                {
                    _deliveryJobs[copy.Id] = job;
                }
            }
            return CommandResult<UplinkActionReply>.Ok(new UplinkActionReply { ThroughSeq = request.LaneSeq, Id = copy.Id, ExpiresAtUt = copy.DeleteAtUt });
        }

        /// <summary>
        /// Whether a command may be sent again, by what its own centre knows: the
        /// last report to reach the centre says it is held somewhere, or the
        /// reply the centre predicted is late. A command that is on its way and
        /// not yet due is left to arrive.
        /// </summary>
        private bool HeldOrOverdue(PendingUplink? entry, UplinkResendRequest request, string vantage, double now)
        {
            for (var i = _journey.Count - 1; i >= 0; i--)
            {
                var e = _journey[i];
                if (e.LaneSeq != request.LaneSeq
                    || !string.Equals(e.Craft, request.Craft, StringComparison.Ordinal)
                    || !_journeyVantage.TryGetValue(e.Id, out var to)
                    || !string.Equals(to, vantage, StringComparison.Ordinal))
                {
                    continue;
                }
                if (e.Kind == JourneyEventKind.Held)
                {
                    return true;
                }
                break;
            }
            // No prediction at all is a command the centre knew no way to send, which is held where it stands.
            return entry == null || entry.PredictedReplyUt == null || now > entry.PredictedReplyUt.Value;
        }

        /// <summary>Courier thread, before the clock advance: which craft is active on this tick, and whether any is loaded at all.</summary>
        private void NoteActiveCraft(KspSnapshot? snapshot)
        {
            if (snapshot == null)
            {
                return;
            }
            var active = VesselViewProvider.TryGetActiveVesselId(snapshot);
            if (active == null && VesselViewProvider.IsVesselPresentButUnidentified(snapshot))
            {
                /* The vessel's readings arrived without its identity, which says a
                   craft is there and nothing about which. Not knowing is not the
                   same as there being none, so what the last tick established
                   stands, and a press is not refused as "not in flight" on it. */
                return;
            }
            _activeCraftKnown = true;
            _activeCraftLoaded = active != null;
            if (active != null)
            {
                _activeCraftId = "vessel:" + active;
            }
        }

        /// <summary>
        /// The ledger node that answers for <paramref name="craft"/>'s link now.
        /// A lane to the active vessel executes on the engine's own node, but
        /// that node reads the link of whatever craft is loaded as active, and
        /// outside flight none is. A craft that is not the loaded active vessel
        /// is answered for by its own fleet node, as every other craft is.
        /// </summary>
        private string LinkNodeOf(string craft, string execNode)
        {
            if (!string.Equals(execNode, NodeId, StringComparison.Ordinal)
                || (_activeCraftLoaded && string.Equals(craft, _activeCraftId, StringComparison.Ordinal))
                || !craft.StartsWith(CraftPrefix, StringComparison.Ordinal))
            {
                return execNode;
            }
            return FleetNodePrefix + craft.Substring(CraftPrefix.Length);
        }

        private const string CraftPrefix = "vessel:";

        /// <summary>Courier thread, after the clock advance: sends on whatever can leave, expires and releases.</summary>
        private void TickDelivery(double ut)
        {
            var version = _centrePlansVersion?.Invoke() ?? 0;
            if (version != _seenPlanVersion)
            {
                _seenPlanVersion = version;
                _delivery.PlanChanged();
            }
            EnsureRetargeting();
            _delivery.Tick(ut);
            if (_subscriptions.IsSubscribed(JourneyTopic))
            {
                foreach (var centre in JourneyKeyframes.DueCentres(JourneyTopic, ut, JourneyKeyframeIntervalUt))
                {
                    PublishJourney(centre, ut, 0.0);
                }
            }
        }

        private const double JourneyKeyframeIntervalUt = 30;

        private AddressedKeyframes? _journeyKeyframes;

        /* Reads the clock through the field, which a test replaces before Start. */
        private AddressedKeyframes JourneyKeyframes => _journeyKeyframes ??= new AddressedKeyframes(() => _nowRealSec());

        /// <summary>Whether a game load asked for a new timeline since the last tick.</summary>
        private bool TakeGameLoaded() => Interlocked.Exchange(ref _gameLoaded, 0) == 1;

        /// <summary>
        /// A new timeline starting at <paramref name="ut"/> in
        /// <paramref name="save"/>: drop everything in the network, then
        /// restore what the loaded game carried, or failing a load what the
        /// newest save behind that instant held. Returns what was restored
        /// from, for the log.
        /// </summary>
        private string ResetDelivery(double ut, string? save, IReadOnlyList<PendingUplink> pendingBefore, IReadOnlyDictionary<string, string> dispatchersBefore)
        {
            var jobsBefore = _deliveryJobs.ToList();
            var courierJobsBefore = _courierJobs.ToList();
            _courierJobs.Clear();
            _delivery.Reset();
            _deliveryJobs.Clear();
            _journey.Clear();
            _journeyVantage.Clear();
            JourneyKeyframes.Clear();
            _laneCraftNodes.Clear();
            var loaded = Interlocked.Exchange(ref _loadedGame, null);
            var latest = Volatile.Read(ref _latestSave);
            var from = loaded ?? (latest != null && latest.IsBehind(ut, save) ? latest : null);
            _heardRestore?.Invoke(from?.Heard);
            foreach (var section in _saveSections)
            {
                string? kept = null;
                from?.Delivery.Sections.TryGetValue(section.Key, out kept);
                try
                {
                    section.Value.Restore(kept);
                }
                catch (Exception ex)
                {
                    LogHostFault("restoring the saved section '" + section.Key + "' threw", ex);
                }
            }
            var carried = WithoutUndone(from?.Delivery);
            if (carried != null)
            {
                _delivery.Restore(carried, _courier.CurrentEpoch);
                var commands = carried.SentCommands
                    .Concat(carried.Held.Select(h => h.Message))
                    .Concat(carried.Flights.Select(f => f.Message))
                    .OfType<CommandMessage>();
                foreach (var command in commands)
                {
                    if (_laneHandlers.ContainsKey(command.Command))
                    {
                        // A message between two centres: only a craft at an end is timed by the ledger, a ground centre by the link graph.
                        foreach (var end in new[] { command.Lane.Vantage, command.Lane.Craft })
                        {
                            if (end.StartsWith(CraftPrefix, StringComparison.Ordinal))
                            {
                                _laneCraftNodes[end] = NodeOfCraft(end);
                            }
                        }
                    }
                    else
                    {
                        _laneCraftNodes[command.Lane.Craft] = command.ExecNode;
                    }
                    MoveRequestCountPast(command.Id);
                }
                RestoreLivePath(carried.LivePath);
            }
            RestoreHostLanes(carried);
            CarryOrUndo(jobsBefore, courierJobsBefore, pendingBefore, dispatchersBefore);
            SettleWaitingClaims(RestoredCommandsOf(carried));
            var ic = System.Globalization.CultureInfo.InvariantCulture;
            if (from != null)
            {
                var live = from.Delivery.LivePath.Commands;
                return (loaded != null ? "restored the loaded game, saved at UT " : "restored the newest save, written at UT ") + from.Ut.ToString("F2", ic)
                    + ", " + live.Count.ToString(ic) + " command(s) on the live path, " + live.Count(c => c.Ran).ToString(ic) + " of them already run";
            }
            return latest == null
                ? "restored nothing, no save has been written or loaded"
                : "restored nothing, the newest save is of UT " + latest.Ut.ToString("F2", ic) + " in '" + latest.Save + "'";
        }

        /// <summary>The commands a loaded save carries, each by the request id its client chose.</summary>
        private static IEnumerable<KeyValuePair<string, RestoredCommand>> RestoredCommandsOf(DeliverySnapshot? carried)
        {
            if (carried == null)
            {
                yield break;
            }
            foreach (var command in carried.SentCommands
                .Concat(carried.Held.Select(h => h.Message))
                .Concat(carried.Flights.Select(f => f.Message))
                .OfType<CommandMessage>())
            {
                if (!string.IsNullOrEmpty(command.ClientRequestId))
                {
                    yield return new KeyValuePair<string, RestoredCommand>(command.ClientRequestId, new RestoredCommand(command.Lane.Vantage, command.DeleteAtUt));
                }
            }
            foreach (var command in carried.LivePath.Commands)
            {
                if (!string.IsNullOrEmpty(command.Correlation))
                {
                    yield return new KeyValuePair<string, RestoredCommand>(command.Correlation, new RestoredCommand(command.Vantage, command.ConfirmUt));
                }
            }
        }

        /// <summary>
        /// Settles every request that was waiting on the timeline a reset left.
        /// A command the restored network or the restored live path still
        /// carries is still on its way, so its request and pending entry stay
        /// with it and its reply settles it as usual. Every other one will not
        /// run on this timeline, and its request is told so now rather than left
        /// waiting for a reply that cannot come.
        /// </summary>
        private void CarryOrUndo(
            IReadOnlyList<KeyValuePair<string, DispatchCommandJob>> jobsBefore,
            IReadOnlyList<KeyValuePair<string, DispatchCommandJob>> courierJobsBefore,
            IReadOnlyList<PendingUplink> pendingBefore,
            IReadOnlyDictionary<string, string> dispatchersBefore)
        {
            var carried = new HashSet<DispatchCommandJob>();
            foreach (var entry in jobsBefore)
            {
                if (_delivery.Carries(entry.Key))
                {
                    _deliveryJobs[entry.Key] = entry.Value;
                    carried.Add(entry.Value);
                }
            }
            foreach (var entry in courierJobsBefore)
            {
                if (_courier.Carries(entry.Key))
                {
                    _courierJobs[entry.Key] = entry.Value;
                    carried.Add(entry.Value);
                }
            }
            foreach (var entry in pendingBefore)
            {
                if (!_deliveryJobs.ContainsKey(entry.Id) && !_courierJobs.ContainsKey(entry.Id))
                {
                    continue;
                }
                _pending.Add(entry);
                if (dispatchersBefore.TryGetValue(entry.Id, out var dispatcher))
                {
                    _pendingDispatcher[entry.Id] = dispatcher;
                }
            }
            var undoneEntries = jobsBefore.Concat(courierJobsBefore)
                .Where(entry => !carried.Contains(entry.Value))
                .ToList();
            RememberUndone(undoneEntries.Select(entry => entry.Key)
                .Concat(undoneEntries.Select(entry => entry.Value.ClientRequestId ?? "")));
            var undone = undoneEntries.Select(entry => entry.Value).Distinct();
            foreach (var job in undone)
            {
                try
                {
                    job.OnRefused?.Invoke(FaultCode.UndoneByLoad, "A game load started a new timeline that does not carry it, so it will not run.");
                }
                catch (Exception ex)
                {
                    LogHost("command \"" + job.Command + "\" could not be told a load undid it: " + SafeExceptionMessage(ex));
                }
            }
        }

        /// <summary>
        /// Links as delivery sees them. Between a centre and a craft it has a lane
        /// to, the engine's own ledger decides, so a command with a live path is
        /// timed exactly as a command that is never held; between any other two
        /// nodes, the live link graph.
        /// </summary>
        private sealed class EngineDeliveryLinks : IDeliveryLinks, IReceiveCheck, ILightScale
        {
            private readonly ChannelEngine _engine;

            public EngineDeliveryLinks(ChannelEngine engine) => _engine = engine;

            public double? LivePath(string from, string to)
            {
                if (_engine._laneCraftNodes.TryGetValue(to, out var toNode) && !_engine._laneCraftNodes.ContainsKey(from))
                {
                    return Ledger(from, _engine.LinkNodeOf(to, toNode), CommsDirection.Forward);
                }
                if (_engine._laneCraftNodes.TryGetValue(from, out var fromNode) && !_engine._laneCraftNodes.ContainsKey(to))
                {
                    return Ledger(to, _engine.LinkNodeOf(from, fromNode), CommsDirection.Reverse);
                }
                var links = _engine._deliveryInputs.Links;
                return GroundNetwork.Shortest(from, to, _engine.HomeCentre(), _engine._activeGroundIds, links.LivePath);
            }

            public double LightFactor => _engine._deliveryInputs.LightFactor;

            public bool PeerCanReceive(string from, string to) =>
                _engine._dishBackend?.PeerCanReceive(to, from, _engine._clock.Now()) ?? true;

            /* A ground station is always there, and so is any craft with a link. A craft with
               none may be a relay between contacts, which still hears what was sent to it,
               or one that is destroyed or unpowered, which does not. */
            public bool StillThere(string node) =>
                node == _engine.HomeCentre()
                || node.StartsWith(HomeCentreIds.GroundPrefix, StringComparison.Ordinal)
                || _engine._deliveryInputs.Links.HasLink(node)
                || _engine.IsAPoweredCraftInTheGame(node);

            public double? LiveLink(string from, string to)
            {
                var links = _engine._deliveryInputs.Links;
                return GroundNetwork.Shortest(from, to, _engine.HomeCentre(), _engine._activeGroundIds, links.LiveLink);
            }

            private double? Ledger(string vantage, string node, CommsDirection direction) =>
                direction == CommsDirection.Forward
                    ? (_engine.CanSend(vantage, node) ? _engine.UplinkDelayTo(vantage, node) : (double?)null)
                    : (_engine.CanHear(vantage, node) ? _engine._network.DelayTo(vantage, node) : (double?)null);
        }
    }
}
