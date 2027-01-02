using System;
using System.Collections.Generic;
using System.Linq;

namespace Sitrep.Core.StoreAndForward
{
    /// <summary>What the game reports about links right now. The backend's live network decides what actually gets through.</summary>
    public interface IDeliveryLinks
    {
        /// <summary>The signal delay of a live path from one node to another right now, relays included, or null when there is none.</summary>
        double? LivePath(string from, string to);

        /// <summary>The signal delay of a direct live link between two nodes right now, or null when there is none.</summary>
        double? LiveLink(string from, string to);
    }

    /// <summary>
    /// A links source that can also say whether a node can still take light that
    /// has left its sender. Light already emitted travels on whatever becomes of
    /// the sender, so where only the sending end has changed the landing is judged
    /// on the receiver alone. A links source without it lets such light land.
    /// </summary>
    public interface IReceiveCheck
    {
        /// <summary>Whether <paramref name="to"/> can receive light a node <paramref name="from"/> sent it, with nothing changed on the receiving end.</summary>
        bool PeerCanReceive(string from, string to);

        /// <summary>Whether <paramref name="node"/> is there to take light at all.</summary>
        bool StillThere(string node);
    }

    /// <summary>One hop the contact plan predicts.</summary>
    public readonly struct PlannedHop
    {
        public PlannedHop(
            string to,
            double departUt,
            double arriveUt,
            string? fromDish = null,
            string? toDish = null,
            string? retargetDish = null,
            double turnUt = double.NaN)
        {
            To = to;
            DepartUt = departUt;
            ArriveUt = arriveUt;
            FromDish = fromDish;
            ToDish = toDish;
            RetargetDish = retargetDish;
            TurnUt = turnUt;
        }

        public string To { get; }

        /// <summary>The dish the hop leaves on, when the plan names one.</summary>
        public string? FromDish { get; }

        /// <summary>The dish the light lands on, when the plan names one.</summary>
        public string? ToDish { get; }

        /// <summary>The idle dish of the sending node that must be turned to the next node to carry this hop, or null for a hop on a dish's own aim.</summary>
        public string? RetargetDish { get; }

        /// <summary>When that turn is planned to start, or NaN.</summary>
        public double TurnUt { get; }

        public double DepartUt { get; }

        public double ArriveUt { get; }
    }

    /// <summary>
    /// What each command centre believes: the contact plan it holds, made from
    /// what it has heard. A sender decides when to send from its own, and never
    /// from what the far end of the link is really doing.
    /// </summary>
    public interface ISenderPlans
    {
        /// <summary>
        /// Whether centres plan at all here. False for a network with no contact
        /// planner behind it, which has no belief to send on and sends on the
        /// live path as it always did.
        /// </summary>
        bool Reckons { get; }

        /// <summary>The routes <paramref name="centre"/>'s own plan predicts now, or null when it holds no plan.</summary>
        IDeliveryRoutes? PlanOf(string centre);
    }

    /// <summary>The routes the contact plan predicts.</summary>
    public interface IDeliveryRoutes
    {
        /// <summary>The whole earliest-arrival route from one node to another for a message ready at <paramref name="readyUt"/> that must arrive by <paramref name="deadlineUt"/>, or null when the plan predicts none.</summary>
        /// <param name="turnsOnTheWay">
        /// Whether nodes past <paramref name="from"/> may turn an idle dish for the
        /// message: true for a command or a cancel, which any node holding one
        /// turns a dish for. A reply, a journey report or a span turns none past
        /// the node it starts from; at <paramref name="from"/> itself a route may
        /// always use a dish turned to the next node, which a message rides
        /// whoever started the turn.
        /// </param>
        IReadOnlyList<PlannedHop>? Route(string from, string to, double readyUt, double deadlineUt, bool turnsOnTheWay = false);
    }

    /// <summary>
    /// The links a network reads, remembering each answer while one sweep over
    /// held messages runs, so a node holding thousands of messages for the same
    /// few peers asks the game once per pair and not once per message. A span's
    /// route is remembered the same way: every span a node holds for one centre
    /// by one plan has the same way there. Outside a sweep every question goes
    /// through.
    /// </summary>
    internal sealed class SweepLinks : IDeliveryLinks, IReceiveCheck, ILightScale
    {
        private readonly IDeliveryLinks _inner;
        private readonly Dictionary<(string, string), double?> _paths = new Dictionary<(string, string), double?>();
        private readonly Dictionary<(string, string), double?> _links = new Dictionary<(string, string), double?>();
        private readonly Dictionary<(IDeliveryRoutes, string, string, double), IReadOnlyList<PlannedHop>?> _spanRoutes =
            new Dictionary<(IDeliveryRoutes, string, string, double), IReadOnlyList<PlannedHop>?>();
        private int _depth;

        internal SweepLinks(IDeliveryLinks inner)
        {
            _inner = inner;
        }

        internal void BeginSweep() => _depth++;

        internal void EndSweep()
        {
            if (--_depth == 0)
            {
                _paths.Clear();
                _links.Clear();
                _spanRoutes.Clear();
            }
        }

        /// <summary>The route <paramref name="plan"/> gives a span ready at <paramref name="readyUt"/>, which never expires and turns no dish on the way.</summary>
        internal IReadOnlyList<PlannedHop>? SpanRoute(IDeliveryRoutes plan, string from, string to, double readyUt)
        {
            if (_depth == 0)
            {
                return plan.Route(from, to, readyUt, double.PositiveInfinity);
            }
            var key = (plan, from, to, readyUt);
            if (!_spanRoutes.TryGetValue(key, out var route))
            {
                route = plan.Route(from, to, readyUt, double.PositiveInfinity);
                _spanRoutes[key] = route;
            }
            return route;
        }

        public double? LivePath(string from, string to) => Remember(_paths, from, to, _inner.LivePath);

        public double? LiveLink(string from, string to) => Remember(_links, from, to, _inner.LiveLink);

        public double LightFactor => _inner is ILightScale scale ? scale.LightFactor : 1.0;

        public bool PeerCanReceive(string from, string to) => !(_inner is IReceiveCheck check) || check.PeerCanReceive(from, to);

        public bool StillThere(string node) => !(_inner is IReceiveCheck check) || check.StillThere(node);

        private double? Remember(Dictionary<(string, string), double?> known, string from, string to, Func<string, string, double?> ask)
        {
            if (_depth == 0)
            {
                return ask(from, to);
            }
            if (!known.TryGetValue((from, to), out var answer))
            {
                answer = ask(from, to);
                known[(from, to)] = answer;
            }
            return answer;
        }
    }

    /// <summary>
    /// Store-and-forward delivery of delayed commands, cancels and reports.
    ///
    /// <para><b>Who decides a departure, and from what.</b> A command centre
    /// sends when its own plan says the way is open, and that is all it knows:
    /// it cannot see whether the far end is really listening. A relay or a craft
    /// follows the plan the message carries, the sending centre's as it stood
    /// when the command left, and sends on when its own link to the next node is
    /// up, which is the one thing it can sense. Nobody reads the state of a link
    /// that is not its own. Whether light that was sent actually lands is physics,
    /// and is asked of the live network: light sent with no route to carry it is
    /// lost, and a command or a cancel lands only once its light has reached where
    /// its receiver has moved to.</para>
    ///
    /// <para><b>Custody.</b> A node that sends keeps its copy until twice the
    /// hop's signal delay after it left, which is the soonest it could know the
    /// hop failed. Until then the copy can be neither sent again nor stopped:
    /// a cancel pressed in that window goes after the command and says no more
    /// than that it was sent. A hop whose link was gone when the light landed
    /// is caught, the message was never received, and at the end of custody the
    /// copy waits again, never for the same next node until the plan changes.</para>
    ///
    /// <para>A network with no <see cref="ISenderPlans"/> that reckons sends as
    /// it did before centres planned: along the backend's live path when there is
    /// one, or else on the one shared plan's next hop.</para>
    ///
    /// <para>Commands run at the craft in lane order (<see cref="LaneCollector"/>).
    /// A cancel is stored at every node it passes and becomes a permanent mark on
    /// the craft's lane. Every way a command can end is reported back to its
    /// sender as a journey report, routed like any other message.</para>
    ///
    /// <para>One lock guards everything, so a save can snapshot it from another
    /// thread.</para>
    /// </summary>
    public sealed partial class DeliveryNetwork
    {
        /// <summary>The lifetime of every delayed command, in game seconds.</summary>
        public const double CommandLifetimeSeconds = 3600.0;

        private const double Tolerance = 1e-6;

        /// <summary>
        /// How much sooner, in game seconds, a new plan must say a held span
        /// arrives before the span leaves the plan it carries. Plans move a little
        /// every round, and a span that changed route for every small gain would
        /// flap between two nearly equal ways and leave by neither.
        /// </summary>
        public const double SpanRerouteGainSeconds = 60.0;

        private readonly object _gate = new object();
        private readonly IClock _clock;
        private readonly SweepLinks _links;
        private readonly Dictionary<string, double> _spanSweepUt = new Dictionary<string, double>(StringComparer.Ordinal);
        // The instant a landing last looked over everything each node holds, forgotten at every tick.
        private readonly Dictionary<string, double> _landingSweepUt = new Dictionary<string, double>(StringComparer.Ordinal);
        // The instant a wake last looked over everything each node holds.
        private readonly Dictionary<string, double> _wakeSweepUt = new Dictionary<string, double>(StringComparer.Ordinal);
        // The instant news of each node last reached each centre.
        private readonly Dictionary<(string Centre, string Node), double> _lastHeardUt = new Dictionary<(string, string), double>();
        private readonly IDeliveryRoutes _routes;
        private readonly ISenderPlans? _beliefs;
        private readonly Func<CommandMessage, double, object?> _execute;
        private readonly Action<ReportMessage> _deliverReport;
        private readonly Action<SpanMessage, double>? _deliverSpan;
        private readonly Dictionary<string, List<Held>> _held = new Dictionary<string, List<Held>>(StringComparer.Ordinal);
        private readonly List<Flight> _flights = new List<Flight>();

        // Where each command stands in the order everything was sent in, when its sender said.
        private readonly Dictionary<string, long> _sendOrder = new Dictionary<string, long>(StringComparer.Ordinal);
        private readonly Dictionary<string, List<CancelMessage>> _storedCancels = new Dictionary<string, List<CancelMessage>>(StringComparer.Ordinal);
        // What each node has taken in, and when, so a second arrival of the same message is told from the first.
        private readonly Dictionary<string, Dictionary<string, double>> _seen = new Dictionary<string, Dictionary<string, double>>(StringComparer.Ordinal);

        // The copies of each lane number its centre has sent and not yet had word of.
        private readonly Dictionary<(LaneKey Lane, long Seq), HashSet<string>> _copiesOut = new Dictionary<(LaneKey, long), HashSet<string>>();
        private readonly Dictionary<LaneKey, LaneCollector> _collectors = new Dictionary<LaneKey, LaneCollector>();
        private readonly Dictionary<LaneKey, LaneSender> _senders = new Dictionary<LaneKey, LaneSender>();
        private readonly Dictionary<string, CommandMessage> _sentCommands = new Dictionary<string, CommandMessage>(StringComparer.Ordinal);
        private readonly HashSet<string> _leftSender = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<(CommandMessage Command, double AtUt)> _toRun = new List<(CommandMessage, double)>();
        private bool _running;

        /*
         * The command whose handler is running now, outside the lock. Its
         * collector counts it as run from the moment it was released, so a save
         * taken before it returns has to be told otherwise.
         */
        private (CommandMessage Command, double AtUt)? _inRun;
        private ControlValueRelease _release;
        private long _nextId;
        private int _planVersion;

        /// <param name="clock">The clock each light is scheduled on, so it lands at its own instant rather than at the next tick.</param>
        /// <param name="links">What the game reports about links, asked whenever a message could leave or a light lands.</param>
        /// <param name="routes">What the contact plan predicts.</param>
        /// <param name="execute">Runs a command on its craft and returns the result to report back.</param>
        /// <param name="deliverReport">Takes each report as it reaches its command centre.</param>
        /// <param name="beliefs">What each command centre believes, or null for a network that sends on the live path.</param>
        /// <param name="deliverSpan">Takes each span as it reaches its command centre, with the instant it arrived; null for a network that carries none.</param>
        public DeliveryNetwork(
            IClock clock,
            IDeliveryLinks links,
            IDeliveryRoutes routes,
            Func<CommandMessage, double, object?> execute,
            Action<ReportMessage> deliverReport,
            ControlValueRelease release = ControlValueRelease.RunEvery,
            ISenderPlans? beliefs = null,
            Action<SpanMessage, double>? deliverSpan = null)
        {
            _beliefs = beliefs;
            _deliverSpan = deliverSpan;
            _clock = clock ?? throw new ArgumentNullException(nameof(clock));
            _links = new SweepLinks(links ?? throw new ArgumentNullException(nameof(links)));
            _routes = routes ?? throw new ArgumentNullException(nameof(routes));
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
            _deliverReport = deliverReport ?? throw new ArgumentNullException(nameof(deliverReport));
            _release = release;
        }

        /// <summary>What the craft does with superseded control values.</summary>
        public ControlValueRelease Release
        {
            get { lock (_gate) return _release; }
            set { lock (_gate) _release = value; }
        }

        /// <summary>The plan changed: every hop excluded after a catch may be tried again.</summary>
        public void PlanChanged()
        {
            lock (_gate)
            {
                _planVersion++;
                PlanChangedRetargets();
                foreach (var held in _held.Values.SelectMany(h => h))
                {
                    held.Excluded = null;
                }
                RerouteHeldSpans(_clock.Now());
            }
        }

        /// <summary>
        /// News of <paramref name="node"/> has reached <paramref name="centre"/>:
        /// whatever the centre holds that was caught on its way there may be
        /// tried again. Hearing from a node is the one sign a centre gets that
        /// the node is listening, but only after a silence: a copy lost on
        /// landing goes again early only when the node had gone unheard for at
        /// least the wait that loss started, and a node heard all along leaves
        /// the wait to run.
        /// </summary>
        public void Heard(string centre, string node)
        {
            lock (_gate)
            {
                var now = _clock.Now();
                var silence = _lastHeardUt.TryGetValue((centre, node), out var lastUt) ? now - lastUt : double.PositiveInfinity;
                _lastHeardUt[(centre, node)] = now;
                if (!_held.TryGetValue(centre, out var list))
                {
                    return;
                }
                foreach (var held in list)
                {
                    if (held.Losses > 0 && silence < held.RetryExcludedUt - held.EligibleUt)
                    {
                        continue;
                    }
                    held.Excluded?.Remove(node);
                }
            }
        }

        /// <summary>
        /// Sends a delayed command from its lane's command centre: takes the next
        /// lane number and its gap expiry, and puts it on hold at the sender until
        /// it can leave. <paramref name="id"/> names the message, or a fresh id is
        /// minted when it is null. <paramref name="lifetimeSeconds"/> is how long
        /// it waits before it is deleted wherever it is, <see cref="CommandLifetimeSeconds"/>
        /// when null. Returns the message as sent.
        /// </summary>
        public CommandMessage SendCommand(
            LaneKey lane,
            string command,
            object? args,
            string execNode,
            string? channel,
            double nowUt,
            double? arriveBeforeUt,
            string? id = null,
            string clientRequestId = "",
            long sendOrder = 0,
            double? lifetimeSeconds = null)
        {
            try
            {
                lock (_gate)
                {
                    var messageId = id ?? MintId("cmd");
                    if (List(_held, lane.Vantage).Any(h => string.Equals(h.Message.Id, messageId, StringComparison.Ordinal)))
                    {
                        throw new DuplicateMessageIdException(messageId, lane.Vantage);
                    }
                    var deleteAt = nowUt + (lifetimeSeconds ?? CommandLifetimeSeconds);
                    if (arriveBeforeUt != null)
                    {
                        deleteAt = Math.Min(deleteAt, arriveBeforeUt.Value);
                    }
                    var (seq, gap) = Sender(lane).Assign(nowUt, deleteAt);
                    var message = new CommandMessage
                    {
                        Id = messageId,
                        Lane = lane,
                        LaneSeq = seq,
                        GapExpiresUt = gap,
                        SentUt = nowUt,
                        DeleteAtUt = deleteAt,
                        Command = command,
                        Args = args,
                        ExecNode = execNode,
                        Channel = channel,
                        ClientRequestId = clientRequestId,
                    };
                    _sentCommands[message.Id] = message;
                    if (sendOrder != 0)
                    {
                        _sendOrder[message.Id] = sendOrder;
                    }
                    CopiesOut(lane, seq).Add(message.Id);
                    Hold(lane.Vantage, message, nowUt, null);
                    Depart(lane.Vantage, nowUt);
                    return message;
                }
            }
            finally
            {
                RunQueued();
            }
        }

        /// <summary>
        /// Sends a lane number again, in its own place: a new copy of the command
        /// with the same lane number and a fresh lifetime, which must arrive before
        /// the commands behind it stop waiting for it. Null when the number is
        /// unknown or already settled at the sender. <paramref name="id"/> names
        /// the copy, or a fresh id is minted when it is null.
        /// </summary>
        public CommandMessage? SendAgain(LaneKey lane, long seq, double nowUt, string? id = null)
        {
            try
            {
                lock (_gate)
                {
                    var sender = Sender(lane);
                    var original = _sentCommands.Values
                        .Where(c => c.Lane.Equals(lane) && c.LaneSeq == seq)
                        .OrderByDescending(c => c.Attempt)
                        .FirstOrDefault();
                    if (original == null || !sender.IsUnresolved(seq))
                    {
                        return null;
                    }
                    var deleteAt = Math.Min(nowUt + CommandLifetimeSeconds, original.DeleteAtUt);
                    if (deleteAt <= nowUt)
                    {
                        return null;
                    }
                    var copy = new CommandMessage
                    {
                        Id = id ?? MintId("cmd"),
                        Lane = lane,
                        LaneSeq = seq,
                        GapExpiresUt = sender.GapBefore(seq, nowUt),
                        SentUt = nowUt,
                        DeleteAtUt = deleteAt,
                        Command = original.Command,
                        Args = original.Args,
                        ExecNode = original.ExecNode,
                        Channel = original.Channel,
                        Attempt = original.Attempt + 1,
                        ClientRequestId = original.ClientRequestId,
                    };
                    sender.AddCopy(seq, deleteAt);
                    _sentCommands[copy.Id] = copy;
                    CopiesOut(lane, seq).Add(copy.Id);
                    Hold(lane.Vantage, copy, nowUt, null);
                    Depart(lane.Vantage, nowUt);
                    return copy;
                }
            }
            finally
            {
                RunQueued();
            }
        }

        /// <summary>
        /// Cancels lane number <paramref name="seq"/>, or it and every later number
        /// the sender has assigned so far. Anything still at the sender is stopped
        /// at once; for the rest a cancel goes to the craft by its own fastest
        /// route, with a second copy to any predicted hold it can reach before the
        /// command leaves it. Returns the cancel, or null when nothing it names is
        /// still unresolved.
        /// </summary>
        public CancelMessage? Cancel(LaneKey lane, long seq, bool andBehind, double nowUt)
        {
            try
            {
                lock (_gate)
                {
                    var sender = Sender(lane);
                    var through = andBehind ? Math.Max(seq, sender.NewestSeq) : seq;
                    var named = sender.Unresolved.Where(e => e.Key >= seq && e.Key <= through).ToList();
                    if (named.Count == 0)
                    {
                        return null;
                    }
                    var cancel = new CancelMessage
                    {
                        Id = MintId("cancel"),
                        Lane = lane,
                        FromSeq = seq,
                        ThroughSeq = through,
                        SentUt = nowUt,
                        DeleteAtUt = named.Max(e => e.Value),
                    };

                    // The sender is local to the operator: anything still here stops now.
                    // Whether a copy ever left is the sender's own knowledge, so when
                    // none did there is nothing anywhere else to chase.
                    var anyLeft = false;
                    foreach (var entry in named)
                    {
                        StopHeld(lane.Vantage, lane, entry.Key, nowUt);
                        anyLeft |= _sentCommands.Values.Any(c => c.Lane.Equals(lane) && c.LaneSeq == entry.Key && _leftSender.Contains(c.Id));
                    }
                    if (!anyLeft)
                    {
                        return cancel;
                    }

                    StoreCancel(lane.Vantage, cancel);
                    Hold(lane.Vantage, cancel, nowUt, null);
                    SendSecondCopies(cancel, nowUt);
                    Depart(lane.Vantage, nowUt);
                    return cancel;
                }
            }
            finally
            {
                RunQueued();
            }
        }

        /// <summary>Advances the network to <paramref name="nowUt"/>: lands every light due, expires what has outlived its lifetime, releases gaps and sends on whatever can leave.</summary>
        public void Tick(double nowUt)
        {
            try
            {
                lock (_gate)
                {
                    Expire(nowUt);
                    _landingSweepUt.Clear();
                    foreach (var collector in _collectors.Values.ToList())
                    {
                        collector.Tick(nowUt);
                    }
                    foreach (var node in _held.Keys.ToList())
                    {
                        Depart(node, nowUt);
                    }
                    TickRetargets(nowUt);
                }
            }
            finally
            {
                RunQueued();
            }
        }

        /// <summary>
        /// Puts a span on hold at <paramref name="node"/>, the node whose history
        /// it carries, to leave for its centre by the plan that centre holds as it
        /// stands now. It goes the moment that node's own link to the next hop is
        /// up, and otherwise waits. While an earlier span of the same history for
        /// the same centre is still waiting there, having never left, the samples
        /// join it and travel as one: a node with no way on holds one span for
        /// each topic and centre, however long it waits.
        /// </summary>
        /// <param name="atUt">The instant the links stand as they do, which the span leaves at when one is up, or null for the clock's own. A caller that has read a tick's links before moving the clock to that tick gives the tick's.</param>
        public void AddSpan(string node, SpanMessage span, double? atUt = null)
        {
            lock (_gate)
            {
                var nowUt = Math.Max(_clock.Now(), atUt ?? double.NegativeInfinity);
                var held = WaitingSpanToJoin(node, span);
                if (held != null)
                {
                    Join(held, span);
                }
                else
                {
                    span.Id = MintId("span");
                    span.Plan = PlanAt(span.Centre);
                    held = Hold(node, span, nowUt, null);
                }
                if (held == null)
                {
                    return;
                }
                // The first span added to a node at an instant sends on everything
                // the node holds; the rest of that instant's batch sends only itself.
                var swept = _spanSweepUt.TryGetValue(node, out var sweptUt) && sweptUt == nowUt;
                _spanSweepUt[node] = nowUt;
                if (swept)
                {
                    Depart(node, nowUt, held);
                }
                else
                {
                    Depart(node, nowUt);
                }
            }
        }

        /// <summary>
        /// Sends <paramref name="span"/> from <paramref name="node"/> now or not at all, for a
        /// node that may not exist a moment later. It goes over whichever of
        /// <paramref name="links"/> gets it to its centre first: straight there, or to a
        /// neighbour the centre's plan has a way on from. The node's own later windows are not
        /// counted on: a neighbour whose planned way on is back through this node is used only
        /// when there is no other, and waits for a link of its own. Returns false, with
        /// nothing held, when no link leads there.
        /// </summary>
        /// <param name="links">The nodes this one has a link to, each with its signal delay.</param>
        /// <param name="atUt">The instant it leaves at, where the clock has yet to reach it, or null for the clock's own.</param>
        public bool SendNowOrNever(string node, SpanMessage span, IReadOnlyDictionary<string, double> links, double? atUt = null)
        {
            lock (_gate)
            {
                var nowUt = Math.Max(_clock.Now(), atUt ?? double.NegativeInfinity);
                var plan = PlanAt(span.Centre);
                List<PlannedHop>? best = null;
                var bestUt = double.PositiveInfinity;
                foreach (var link in links.OrderBy(l => l.Key, StringComparer.Ordinal))
                {
                    var landsUt = nowUt + link.Value;
                    var arriveUt = landsUt;
                    var route = new List<PlannedHop> { new PlannedHop(link.Key, nowUt, landsUt) };
                    if (!string.Equals(link.Key, span.Centre, StringComparison.Ordinal))
                    {
                        var onward = RouteBy(plan, span, link.Key, span.Centre, landsUt, turnsOnTheWay: false);
                        if (onward == null || onward.Count == 0)
                        {
                            continue;
                        }
                        if (onward.Any(hop => string.Equals(hop.To, node, StringComparison.Ordinal)))
                        {
                            arriveUt = double.PositiveInfinity;
                        }
                        else
                        {
                            route.AddRange(onward);
                            arriveUt = onward[onward.Count - 1].ArriveUt;
                        }
                    }
                    if (best == null || arriveUt < bestUt)
                    {
                        best = route;
                        bestUt = arriveUt;
                    }
                }
                if (best == null)
                {
                    return false;
                }
                span.Id = MintId("span");
                span.Plan = plan;
                span.Route = best;
                var to = best[0].To;
                Launch(node, Hold(node, span, nowUt, null)!, to, nowUt, links[to], endToEnd: string.Equals(to, span.Centre, StringComparison.Ordinal));
                return true;
            }
        }

        /// <summary>
        /// The span waiting at <paramref name="node"/> that <paramref name="span"/>'s
        /// samples can join, or null when it has to travel as its own: the newest
        /// one of the same history, topic and centre that has never been sent and
        /// ends no later than <paramref name="span"/> begins. A span that starts
        /// after a hole joins nothing, since the hole it states is the one before
        /// its own first sample.
        /// </summary>
        private Held? WaitingSpanToJoin(string node, SpanMessage span)
        {
            if (span.StartsAfterAHole || span.Samples.Count == 0 || !_held.TryGetValue(node, out var list))
            {
                return null;
            }
            for (var i = list.Count - 1; i >= 0; i--)
            {
                var held = list[i];
                if (!(held.Message is SpanMessage waiting)
                    || !string.Equals(waiting.Topic, span.Topic, StringComparison.Ordinal)
                    || !string.Equals(waiting.Centre, span.Centre, StringComparison.Ordinal)
                    || !string.Equals(waiting.Craft, span.Craft, StringComparison.Ordinal)
                    || waiting.StaysAboard != span.StaysAboard)
                {
                    continue;
                }
                var joins = held.Away == null
                    && held.Losses == 0
                    && waiting.Samples.Count > 0
                    && waiting.Samples[waiting.Samples.Count - 1].Ut <= span.Samples[0].Ut;
                return joins ? held : null;
            }
            return null;
        }

        /// <summary>
        /// A held span takes up its centre's plan as it stands now when that plan
        /// gets it there <see cref="SpanRerouteGainSeconds"/> sooner than the plan
        /// it carries, or gets it there at all where the carried plan does not. A
        /// node holds a span for the way it was told, and a way that has opened
        /// since is one it could not otherwise know. One route is worked out per
        /// node and centre, however many spans wait there.
        /// </summary>
        private void RerouteHeldSpans(double nowUt)
        {
            var fresh = new Dictionary<(string Node, string Centre), (IDeliveryRoutes? Plan, IReadOnlyList<PlannedHop>? Route)>();
            var carriedArrivals = new Dictionary<(IDeliveryRoutes Plan, string Node, string Centre), double>();
            foreach (var entry in _held)
            {
                foreach (var held in entry.Value)
                {
                    if (held.Away != null || !(held.Message is SpanMessage span) || span.StaysAboard)
                    {
                        continue;
                    }
                    var key = (entry.Key, span.Centre);
                    if (!fresh.TryGetValue(key, out var now))
                    {
                        var plan = PlanAt(span.Centre);
                        now = (plan, plan?.Route(entry.Key, span.Centre, nowUt, double.PositiveInfinity));
                        fresh[key] = now;
                    }
                    if (now.Plan == null || now.Route == null || now.Route.Count == 0)
                    {
                        continue;
                    }
                    var carriedArrival = double.PositiveInfinity;
                    if (span.Plan != null && !carriedArrivals.TryGetValue((span.Plan, entry.Key, span.Centre), out carriedArrival))
                    {
                        var carried = span.Plan.Route(entry.Key, span.Centre, nowUt, double.PositiveInfinity);
                        carriedArrival = carried == null || carried.Count == 0 ? double.PositiveInfinity : carried[carried.Count - 1].ArriveUt;
                        carriedArrivals[(span.Plan, entry.Key, span.Centre)] = carriedArrival;
                    }
                    if (now.Route[now.Route.Count - 1].ArriveUt + SpanRerouteGainSeconds < carriedArrival)
                    {
                        span.Plan = now.Plan;
                        span.Route = now.Route.ToList();
                    }
                }
            }
        }

        /// <summary>The bytes of every span payload held at a node, a copy in custody of a hop included, each payload once however many spans carry it.</summary>
        public long HeldSpanBytes()
        {
            lock (_gate)
            {
                var seen = new HashSet<SpanPayload>();
                long total = 0;
                foreach (var held in _held.Values.SelectMany(h => h))
                {
                    if (held.Message is SpanMessage span)
                    {
                        foreach (var sample in span.Samples)
                        {
                            if (seen.Add(sample.Payload))
                            {
                                total += sample.Payload.Bytes;
                            }
                        }
                    }
                }
                return total;
            }
        }

        /// <summary>
        /// Drops the oldest samples of the spans held at nodes, across every span,
        /// until at least <paramref name="bytes"/> are freed or nothing is left to
        /// drop, and says what went. A span in custody of a hop is on its way and
        /// stays. A span emptied is let go.
        /// </summary>
        public IReadOnlyList<SpanShed> ShedSpans(long bytes)
        {
            lock (_gate)
            {
                var shed = new List<SpanShed>();
                long freed = 0;
                while (freed < bytes)
                {
                    SpanMessage? oldest = null;
                    string? at = null;
                    Held? oldestHeld = null;
                    var oldestUt = double.PositiveInfinity;
                    foreach (var entry in _held)
                    {
                        foreach (var held in entry.Value)
                        {
                            if (held.Away == null && held.Message is SpanMessage span && span.Samples.Count > 0 && span.Samples[0].Ut < oldestUt)
                            {
                                oldestUt = span.Samples[0].Ut;
                                oldest = span;
                                at = entry.Key;
                                oldestHeld = held;
                            }
                        }
                    }
                    if (oldest == null)
                    {
                        break;
                    }

                    var dropped = oldest.Samples[0];
                    oldest.Samples.RemoveAt(0);
                    oldest.StartsAfterAHole = true;
                    dropped.Payload.Carriers--;
                    if (dropped.Payload.Carriers <= 0)
                    {
                        freed += dropped.Payload.Bytes;
                    }
                    shed.Add(new SpanShed(oldest.Craft, oldest.Centre, oldest.Topic, dropped.Ut, dropped.Payload));
                    if (oldest.Samples.Count == 0)
                    {
                        _held[at!].Remove(oldestHeld!);
                        oldestHeld!.EndWatch?.Invoke();
                        oldestHeld.CancelWake?.Invoke();
                    }
                }
                return shed;
            }
        }

        /// <summary>The instant the oldest sample of any span held at a node describes, or null when none is held.</summary>
        public double? OldestHeldSpanUt()
        {
            lock (_gate)
            {
                double? oldest = null;
                foreach (var held in _held.Values.SelectMany(h => h))
                {
                    if (held.Away == null && held.Message is SpanMessage span && span.Samples.Count > 0 && (oldest == null || span.Samples[0].Ut < oldest))
                    {
                        oldest = span.Samples[0].Ut;
                    }
                }
                return oldest;
            }
        }

        /// <summary>
        /// Lets go of everything held at <paramref name="node"/>, a craft that no
        /// longer exists and took what it carried with it, and returns the span
        /// payloads that lost a carrier. A reply held aboard has no way home and
        /// never expires, so left here it would be routed every tick and saved
        /// with every game. What was already handed on stays with its holders.
        /// </summary>
        public IReadOnlyList<SpanPayload> DiscardHeldAt(string node)
        {
            lock (_gate)
            {
                _storedCancels.Remove(node);
                return _held.TryGetValue(node, out var list) ? LetGo(list, _ => true) : new List<SpanPayload>();
            }
        }

        /// <summary>
        /// Lets go of <paramref name="craft"/>'s own history still aboard it, for
        /// the topics <paramref name="which"/> admits, and returns the span payloads
        /// that lost a carrier. Everything else it holds stays: its other history,
        /// replies, and whatever it carries for another craft.
        /// </summary>
        public IReadOnlyList<SpanPayload> DiscardOwnSpans(string craft, Func<string, bool> which)
        {
            lock (_gate)
            {
                if (!_held.TryGetValue(craft, out var list))
                {
                    return new List<SpanPayload>();
                }
                return LetGo(list, held => held.Message is SpanMessage span && string.Equals(span.Craft, craft, StringComparison.Ordinal) && which(span.Topic));
            }
        }

        /// <summary>Takes from <paramref name="craft"/> the spans that stay aboard it, oldest first, with their payloads still counted as carried.</summary>
        public IReadOnlyList<SpanMessage> TakeStayingAboard(string craft)
        {
            lock (_gate)
            {
                if (!_held.TryGetValue(craft, out var list))
                {
                    return Array.Empty<SpanMessage>();
                }
                var taken = list.Where(held => held.Message is SpanMessage { StaysAboard: true }).ToList();
                list.RemoveAll(taken.Contains);
                return taken.Select(held => (SpanMessage)held.Message).ToList();
            }
        }

        /// <summary>Lets go of what <paramref name="list"/> holds and <paramref name="which"/> admits, less what is already on its way, and returns the span payloads that lost a carrier.</summary>
        private static List<SpanPayload> LetGo(List<Held> list, Func<Held, bool> which)
        {
            var freed = new List<SpanPayload>();
            foreach (var held in list.Where(h => h.Away == null && which(h)).ToList())
            {
                list.Remove(held);
                held.EndWatch?.Invoke();
                held.CancelWake?.Invoke();
                if (held.Message is SpanMessage span)
                {
                    foreach (var sample in span.Samples)
                    {
                        sample.Payload.Carriers--;
                        freed.Add(sample.Payload);
                    }
                }
            }
            return freed;
        }

        /// <summary>The spans held at nodes and in flight, for tests and diagnostics.</summary>
        public IReadOnlyList<(string Node, SpanMessage Span, bool InFlight)> Spans()
        {
            lock (_gate)
            {
                var spans = _held
                    .SelectMany(n => n.Value.Where(h => h.Away == null && h.Message is SpanMessage).Select(h => (n.Key, (SpanMessage)h.Message, false)))
                    .ToList();
                spans.AddRange(_flights.Where(f => f.Message is SpanMessage).Select(f => (f.To, (SpanMessage)f.Message, true)));
                return spans;
            }
        }

        /// <summary>
        /// Every span anywhere on the network with the hops it has made, one in flight
        /// with the hop it is making as well. The copies a node keeps until it hears that
        /// the next one has them are included, so the same samples can be listed more than
        /// once.
        /// </summary>
        /// <param name="which">The topics whose spans are wanted, or null for all.</param>
        public IReadOnlyList<(SpanMessage Span, IReadOnlyList<SpanHop> Journey)> EverySpan(Func<string, bool>? which = null)
        {
            lock (_gate)
            {
                var all = new List<(SpanMessage, IReadOnlyList<SpanHop>)>();
                foreach (var span in _held.SelectMany(n => n.Value.Select(h => h.Message)).OfType<SpanMessage>().Where(span => which == null || which(span.Topic)).Distinct())
                {
                    all.Add((span, span.Journey));
                }
                foreach (var flight in _flights)
                {
                    if (flight.Message is SpanMessage span && (which == null || which(span.Topic)))
                    {
                        all.Add((span, WithHop(span.Journey, flight)));
                    }
                }
                return all;
            }
        }

        private static IReadOnlyList<SpanHop> WithHop(IReadOnlyList<SpanHop> journey, Flight flight) =>
            journey.Append(new SpanHop(flight.From, flight.To, flight.DepartUt, flight.ArriveUt)).ToArray();

        /// <summary>
        /// Puts <paramref name="span"/> in flight on <paramref name="hop"/>, for one a load
        /// found on its way. The node it left keeps its copy, as it does of anything it sends.
        /// </summary>
        public void ResumeSpan(SpanMessage span, SpanHop hop) => Locked(() =>
        {
            span.Id = MintId("span");
            span.Plan = PlanAt(span.Centre);
            var custody = new Held(span, hop.LeftUt, null) { Away = hop.To, CustodyUntilUt = hop.LeftUt + (2 * (hop.ArriveUt - hop.LeftUt)) };
            List(_held, hop.From).Add(custody);
            Fly(new Flight(span, hop.From, hop.To, hop.LeftUt, hop.ArriveUt, endToEnd: string.Equals(hop.To, span.Centre, StringComparison.Ordinal)) { Custody = custody });
            WatchCustody(hop.From, custody);
        });

        /// <summary>
        /// Adds <paramref name="span"/>'s samples to one waiting at the same node. The two
        /// go by the later journey from then on, so no sample is said to have been here
        /// before it was.
        /// </summary>
        private static void Join(Held waiting, SpanMessage span)
        {
            var into = (SpanMessage)waiting.Message;
            into.Samples.AddRange(span.Samples);
            if (span.Journey.Count > 0 && (into.Journey.Count == 0 || span.Journey[span.Journey.Count - 1].ArriveUt > into.Journey[into.Journey.Count - 1].ArriveUt))
            {
                into.Journey = span.Journey;
            }
        }

        /// <summary>Everything held, in flight, stored and settled, for saving with the game.</summary>
        public DeliverySnapshot Snapshot()
        {
            lock (_gate)
            {
                return new DeliverySnapshot
                {
                    // A copy whose light is still on its way is saved once, as its
                    // flight, which restores both. One whose light has landed or
                    // been lost is saved as the custody it still is.
                    Held = _held.SelectMany(n => n.Value
                        .Where(h => !(h.Message is SpanMessage))
                        .Where(h => h.Away == null || !_flights.Any(f => ReferenceEquals(f.Custody, h)))
                        .Select(h => new HeldRecord
                        {
                            Node = n.Key,
                            Message = h.Message,
                            ArrivedUt = h.ArrivedUt,
                            EligibleUt = h.EligibleUt,
                            ReportedHeld = h.ReportedHeld,
                            CameFrom = h.CameFrom,
                            Away = h.Away,
                            CustodyUntilUt = h.Away == null ? (double?)null : h.CustodyUntilUt,
                            Landed = h.Landed,
                            Excluded = h.Excluded == null ? null : h.Excluded.ToList(),
                        })).ToList(),
                    Flights = _flights.Where(f => !(f.Message is SpanMessage)).Select(f => new FlightRecord
                    {
                        Message = f.Message,
                        From = f.From,
                        To = f.To,
                        DepartUt = f.DepartUt,
                        ArriveUt = f.ArriveUt,
                        EndToEnd = f.EndToEnd,
                        ReportedHeld = f.Custody != null && f.Custody.ReportedHeld,
                        ToDish = f.ToDish,
                        Retargeted = f.Retargeted,
                        NoRoute = f.NoRoute,
                        LightSeconds = f.LightSeconds,
                        LightFactor = f.LightFactor,
                    }).ToList(),
                    StoredCancels = _storedCancels.SelectMany(n => n.Value.Select(c => new StoredCancelRecord { Node = n.Key, Cancel = c })).ToList(),
                    Senders = _senders.Select(s => new SenderRecord { Lane = s.Key, NextSeq = s.Value.NextSeq, Unresolved = s.Value.Unresolved.ToList() }).ToList(),
                    Collectors = _collectors.Select(c => CollectorRecordOf(c.Key, c.Value)).ToList(),
                    SentCommands = _sentCommands.Values.ToList(),
                    NextId = _nextId,
                    Retargets = SnapshotRetargets(),
                };
            }
        }

        /// <summary>
        /// One collector as a save holds it. A command it has released whose
        /// handler has not returned has done nothing the save can show, so it is
        /// saved as due to run at the instant it was released rather than as run,
        /// and a load runs it.
        /// </summary>
        private CollectorRecord CollectorRecordOf(LaneKey lane, LaneCollector collector)
        {
            var notYetRun = _toRun
                .Concat(_inRun == null ? Enumerable.Empty<(CommandMessage Command, double AtUt)>() : new[] { _inRun.Value })
                .Where(r => r.Command.Lane.Equals(lane))
                .ToList();
            var notYetRunSeqs = new HashSet<long>(notYetRun.Select(r => r.Command.LaneSeq));
            return new CollectorRecord
            {
                Lane = lane,
                Next = collector.Next,
                Cancelled = collector.Cancelled.ToList(),
                Ran = collector.Ran.Where(r => !notYetRunSeqs.Contains(r.Key)).ToList(),
                Waiting = collector.Waiting.Values.ToList(),
                Expired = collector.Expired.ToList(),
                Scheduled = collector.Scheduled
                    .Concat(notYetRun)
                    .OrderBy(d => d.AtUt)
                    .ThenBy(d => d.Command.LaneSeq)
                    .Select(d => new ScheduledRecord { Command = d.Command, AtUt = d.AtUt })
                    .ToList(),
                LastRunUt = collector.Cadence.RunUt,
                LastSentUt = collector.Cadence.SentUt,
            };
        }

        /// <summary>Drops everything: a new timeline.</summary>
        public void Reset()
        {
            lock (_gate)
            {
                foreach (var held in _held.Values.SelectMany(h => h))
                {
                    held.EndWatch?.Invoke();
                    held.CancelWake?.Invoke();
                }
                _held.Clear();
                foreach (var flight in _flights)
                {
                    flight.Cancel?.Invoke();
                }
                _flights.Clear();
                _storedCancels.Clear();
                _seen.Clear();
                _copiesOut.Clear();
                _collectors.Clear();
                _senders.Clear();
                _sentCommands.Clear();
                _leftSender.Clear();
                _landingSweepUt.Clear();
                _wakeSweepUt.Clear();
                _lastHeardUt.Clear();
                ResetRetargets();
            }
        }

        /// <summary>
        /// Replaces everything with what a save carried, moved into the timeline
        /// <paramref name="epoch"/>: every load is a new timeline, and the messages
        /// it carried belong to it.
        /// </summary>
        public void Restore(DeliverySnapshot snapshot, long epoch)
        {
            try
            {
                lock (_gate)
                {
                    Reset();
                    LaneKey Move(LaneKey lane) => new LaneKey(epoch, lane.Vantage, lane.Craft);
                    DeliveryMessage Rekey(DeliveryMessage message)
                    {
                        switch (message)
                        {
                            case CommandMessage c:
                                c.Lane = Move(c.Lane);
                                break;
                            case CancelMessage x:
                                x.Lane = Move(x.Lane);
                                break;
                            case ReportMessage r:
                                r.Lane = Move(r.Lane);
                                break;
                        }
                        return message;
                    }
                    foreach (var record in snapshot.Held)
                    {
                        var held = new Held(Rekey(record.Message), record.ArrivedUt, record.CameFrom)
                        {
                            EligibleUt = record.EligibleUt,
                            ReportedHeld = record.ReportedHeld,
                            Away = record.Away,
                            CustodyUntilUt = record.CustodyUntilUt ?? 0.0,
                            Landed = record.Landed,
                            Excluded = record.Excluded == null ? null : new HashSet<string>(record.Excluded, StringComparer.Ordinal),
                            ExcludedAtPlan = _planVersion,
                            RetryExcludedUt = _clock.Now() + MaxRetrySeconds,
                        };
                        List(_held, record.Node).Add(held);
                        if (held.Away != null)
                        {
                            WatchCustody(record.Node, held);
                        }
                    }
                    foreach (var record in snapshot.Flights)
                    {
                        var message = Rekey(record.Message);
                        var custody = new Held(message, record.DepartUt, null)
                        {
                            Away = record.To,
                            CustodyUntilUt = record.DepartUt + (2 * (record.ArriveUt - record.DepartUt)),
                            ReportedHeld = record.ReportedHeld,
                        };
                        List(_held, record.From).Add(custody);
                        Fly(new Flight(message, record.From, record.To, record.DepartUt, record.ArriveUt, record.EndToEnd)
                        {
                            Custody = custody,
                            ToDish = record.ToDish,
                            Retargeted = record.Retargeted,
                            NoRoute = record.NoRoute,
                            LightSeconds = record.LightSeconds ?? record.ArriveUt - record.DepartUt,
                            LightFactor = record.LightFactor,
                        });
                        WatchCustody(record.From, custody);
                    }
                    foreach (var stored in snapshot.StoredCancels)
                    {
                        List(_storedCancels, stored.Node).Add((CancelMessage)Rekey(stored.Cancel));
                    }
                    foreach (var sender in snapshot.Senders)
                    {
                        _senders[Move(sender.Lane)] = LaneSender.Restore(sender.NextSeq, sender.Unresolved);
                    }
                    foreach (var record in snapshot.Collectors)
                    {
                        var lane = Move(record.Lane);
                        var collector = NewCollector(lane);
                        collector.Restore(
                            record.Next,
                            record.Cancelled,
                            record.Ran,
                            record.Waiting.Select(w => (CommandMessage)Rekey(w)),
                            record.Expired,
                            record.Scheduled.Select(d => ((CommandMessage)Rekey(d.Command), d.AtUt)),
                            (record.LastRunUt, record.LastSentUt));
                        _collectors[lane] = collector;
                    }
                    foreach (var sent in snapshot.SentCommands)
                    {
                        _sentCommands[sent.Id] = (CommandMessage)Rekey(sent);
                    }
                    foreach (var sent in _sentCommands.Values)
                    {
                        var atSender = _held.TryGetValue(sent.Lane.Vantage, out var waiting) && waiting.Any(h => h.Away == null && h.Message.Id == sent.Id);
                        if (!atSender)
                        {
                            _leftSender.Add(sent.Id);
                        }
                    }
                    // A copy the save still held somewhere is one its centre has had no last word of.
                    var stillOut = snapshot.Held.Select(h => h.Message)
                        .Concat(snapshot.Flights.Select(f => f.Message))
                        .Concat(snapshot.Collectors.SelectMany(c => c.Waiting))
                        .Concat(snapshot.Collectors.SelectMany(c => c.Scheduled.Select(d => d.Command)))
                        .OfType<CommandMessage>();
                    foreach (var copy in stillOut)
                    {
                        CopiesOut(copy.Lane, copy.LaneSeq).Add(copy.Id);
                    }
                    _nextId = Math.Max(_nextId, snapshot.NextId);
                    RestoreRetargets(snapshot.Retargets ?? new RetargetSnapshot(), _clock.Now());
                }
            }
            finally
            {
                RunQueued();
            }
        }

        /// <summary>Whether <paramref name="id"/> names a command this network has sent and still keeps.</summary>
        public bool Carries(string id)
        {
            lock (_gate)
            {
                return _sentCommands.ContainsKey(id);
            }
        }

        /// <summary>
        /// Whether <paramref name="node"/> holds the copy <paramref name="id"/> and
        /// it has not reached anyone: waiting there, or sent and lost on its hop.
        /// </summary>
        public bool NeverLeft(string node, string id)
        {
            lock (_gate)
            {
                return _held.TryGetValue(node, out var list)
                    && list.Any(h => string.Equals(h.Message.Id, id, StringComparison.Ordinal) && (h.Away == null || !h.Landed));
            }
        }

        /// <summary>
        /// Whether <paramref name="node"/> holds the copy <paramref name="id"/> and
        /// it is waiting there: not yet sent on, or sent again after a hop lost it.
        /// A first send still on its way is not waiting.
        /// </summary>
        public bool WaitingAt(string node, string id)
        {
            lock (_gate)
            {
                return _held.TryGetValue(node, out var list)
                    && list.Any(h => string.Equals(h.Message.Id, id, StringComparison.Ordinal) && (h.Away == null || (!h.Landed && h.Losses > 0)));
            }
        }

        /// <summary>Where every message is right now, for tests and diagnostics.</summary>
        public IReadOnlyList<(string Node, DeliveryMessage Message)> HeldMessages()
        {
            lock (_gate)
            {
                return _held.SelectMany(n => n.Value.Where(h => h.Away == null).Select(h => (n.Key, h.Message))).ToList();
            }
        }

        /// <summary>Every copy a node has sent and still keeps, not yet knowing whether it was received, for tests and diagnostics.</summary>
        public IReadOnlyList<(string Node, string To, DeliveryMessage Message, double UntilUt)> InCustody()
        {
            lock (_gate)
            {
                return _held.SelectMany(n => n.Value.Where(h => h.Away != null).Select(h => (n.Key, h.Away!, h.Message, h.CustodyUntilUt))).ToList();
            }
        }

        /// <summary>Every light on its way, for tests and diagnostics.</summary>
        public IReadOnlyList<(string From, string To, DeliveryMessage Message, double ArriveUt)> InFlight()
        {
            lock (_gate)
            {
                return _flights.Select(f => (f.From, f.To, f.Message, f.ArriveUt)).ToList();
            }
        }

        /// <summary>
        /// Runs <paramref name="action"/> under the lock, then runs every command it
        /// released outside the lock, reporting each reply as its result comes back.
        /// A command's handler can wait on another thread, which must be free to
        /// take the lock meanwhile.
        /// </summary>
        private void Locked(Action action)
        {
            lock (_gate)
            {
                action();
            }
            RunQueued();
        }

        private void RunQueued()
        {
            RunActuations();
            RunQueuedCommands();
            RunActuations();
        }

        private void RunQueuedCommands()
        {
            while (true)
            {
                (CommandMessage Command, double AtUt) next;
                lock (_gate)
                {
                    if (_running || _toRun.Count == 0)
                    {
                        return;
                    }
                    next = _toRun[0];
                    _toRun.RemoveAt(0);
                    _running = true;
                    _inRun = next;
                }
                object? result;
                try
                {
                    result = _execute(next.Command, next.AtUt);
                }
                finally
                {
                    lock (_gate)
                    {
                        _running = false;
                        _inRun = null;
                    }
                }
                lock (_gate)
                {
                    var reply = new ReportMessage
                    {
                        Id = MintId("report"),
                        To = next.Command.Lane.Vantage,
                        Kind = JourneyKind.Reply,
                        About = next.Command.Id,
                        Lane = next.Command.Lane,
                        LaneSeq = next.Command.LaneSeq,
                        At = next.Command.Lane.Craft,
                        AtUt = next.AtUt,
                        Result = result,
                        ClientRequestId = next.Command.ClientRequestId,
                        Command = next.Command.Command,
                        Plan = next.Command.Plan,
                    };
                    Route(next.Command.Lane.Craft, reply, next.AtUt);
                    Depart(next.Command.Lane.Craft, next.AtUt);
                }
            }
        }

        /// <summary>
        /// The light arrives. What is sent home, a report or a span of history,
        /// left while there was a route and is received whatever has become of its
        /// sender since: out of contact, unpowered or destroyed. It is caught only
        /// where the receiving node cannot take it. A command or a cancel is
        /// received only if its link is still there, since its receiver is the
        /// craft. Light that left with no route to carry it never arrives, whatever
        /// has opened since. A caught hop does nothing here, since the node that sent it
        /// cannot know yet. It learns when its custody ends.
        /// </summary>
        private void Land(Flight flight)
        {
            if (flight.NoRoute)
            {
                return;
            }
            var stillLinked = string.Equals(flight.From, flight.To, StringComparison.Ordinal)
                || (flight.EndToEnd
                    ? _links.LivePath(flight.From, flight.To) != null
                    : _links.LiveLink(flight.From, flight.To) != null);
            var sentHome = flight.Message is ReportMessage || flight.Message is SpanMessage;
            if (!stillLinked && (sentHome || flight.Retargeted))
            {
                // Only the sending end is judged to have changed. A relay broken partway along a
                // flight of several hops is not seen: the flight names its two ends and no more.
                stillLinked = !(_links is IReceiveCheck check)
                    || (check.PeerCanReceive(flight.From, flight.To) && (!sentHome || check.StillThere(flight.To)));
            }
            if (!stillLinked)
            {
                return;
            }
            if (flight.Custody != null)
            {
                flight.Custody.Landed = true;
            }
            if (flight.Message is SpanMessage landed)
            {
                landed.Journey = WithHop(landed.Journey, flight);
            }
            Deliver(flight.To, flight.Message, flight.ArriveUt, flight.From);
        }

        private void Deliver(string node, DeliveryMessage message, double atUt, string? cameFrom)
        {
            // A node acts once on a message that is for it. One only passing
            // through, come round again because the plan changed under it, is held
            // again like any other arrival: dropped here it would be gone, with the
            // node that sent it sure it had been received.
            var seen = SeenAt(node);
            var again = seen.ContainsKey(message.Id);
            seen[message.Id] = atUt;
            if (again && (IsFor(node, message) || IsHeldAt(node, message.Id)))
            {
                return;
            }
            switch (message)
            {
                case CommandMessage command:
                    DeliverCommand(node, command, atUt, cameFrom);
                    break;
                case CancelMessage cancel:
                    DeliverCancel(node, cancel, atUt, cameFrom);
                    break;
                case ReportMessage report:
                    if (string.Equals(node, report.To, StringComparison.Ordinal))
                    {
                        report.LandedUt = atUt;
                        Settle(report);
                        _deliverReport(report);
                    }
                    else
                    {
                        Hold(node, report, atUt, cameFrom);
                    }
                    break;
                case SpanMessage span:
                    if (string.Equals(node, span.Centre, StringComparison.Ordinal))
                    {
                        _deliverSpan?.Invoke(span, atUt);
                        break;
                    }
                    // A relay holds one span of a history for a centre while it
                    // waits. The copy that flew stays its sender's, untouched.
                    if (WaitingSpanToJoin(node, span) is { } waiting)
                    {
                        Join(waiting, span);
                        break;
                    }
                    Hold(node, span, atUt, cameFrom);
                    break;
            }
        }

        private void DeliverCommand(string node, CommandMessage command, double atUt, string? cameFrom)
        {
            if (atUt > command.DeleteAtUt)
            {
                Report(node, command, JourneyKind.Expired, atUt);
                return;
            }
            if (StoredCancelFor(node, command) != null)
            {
                Report(node, command, JourneyKind.Cancelled, atUt);
                return;
            }
            if (string.Equals(node, command.Destination, StringComparison.Ordinal))
            {
                Collector(command.Lane).Arrive(command, atUt);
                return;
            }
            Hold(node, command, atUt, cameFrom);
        }

        private void DeliverCancel(string node, CancelMessage cancel, double atUt, string? cameFrom)
        {
            if (string.Equals(node, cancel.Destination, StringComparison.Ordinal))
            {
                Collector(cancel.Lane).Cancel(cancel, atUt);
                return;
            }
            StoreCancel(node, cancel);
            for (var seq = cancel.FromSeq; seq <= cancel.ThroughSeq; seq++)
            {
                StopHeld(node, cancel.Lane, seq, atUt);
                foreach (var flight in _flights.Where(f => f.Message is CommandMessage c && c.Lane.Equals(cancel.Lane) && c.LaneSeq == seq
                                                           && string.Equals(f.From, node, StringComparison.Ordinal)).ToList())
                {
                    // Left already: follow it to where it lands, where it may still be held.
                    var command = (CommandMessage)flight.Message;
                    Report(node, command, JourneyKind.CancelLateHere, atUt, detail: "departed " + flight.DepartUt.ToString(System.Globalization.CultureInfo.InvariantCulture), until: flight.DepartUt);
                    var copy = CopyOf(cancel, flight.To);
                    Hold(node, copy, atUt, cameFrom);
                }
            }
            if (cancel.TargetNode == null || !string.Equals(cancel.TargetNode, node, StringComparison.Ordinal))
            {
                Hold(node, cancel, atUt, cameFrom);
            }
        }

        /// <summary>Whether <paramref name="node"/> is where <paramref name="message"/> is going: the craft for a command, the craft or the node it is aimed at for a cancel, the centre for a report.</summary>
        private static bool IsFor(string node, DeliveryMessage message) =>
            string.Equals(node, message.Destination, StringComparison.Ordinal)
            || (message is CancelMessage cancel && cancel.TargetNode != null && string.Equals(node, cancel.TargetNode, StringComparison.Ordinal));

        private bool IsHeldAt(string node, string id) =>
            _held.TryGetValue(node, out var list) && list.Any(h => string.Equals(h.Message.Id, id, StringComparison.Ordinal));

        private HashSet<string> CopiesOut(LaneKey lane, long seq)
        {
            if (!_copiesOut.TryGetValue((lane, seq), out var copies))
            {
                copies = new HashSet<string>(StringComparer.Ordinal);
                _copiesOut[(lane, seq)] = copies;
            }
            return copies;
        }

        /// <summary>Stops every copy of lane number <paramref name="seq"/> held at <paramref name="node"/>. True when the node held one.</summary>
        private bool StopHeld(string node, LaneKey lane, long seq, double atUt)
        {
            if (!_held.TryGetValue(node, out var list))
            {
                return false;
            }
            // A copy in custody is on its way: this node cannot stop what it has
            // already sent, and does not yet know whether it was received.
            var stopped = list.Where(h => h.Away == null && h.Message is CommandMessage c && c.Lane.Equals(lane) && c.LaneSeq == seq).ToList();
            foreach (var held in stopped)
            {
                list.Remove(held);
                Report(node, (CommandMessage)held.Message, JourneyKind.Cancelled, atUt);
            }
            return stopped.Count > 0;
        }

        /// <summary>
        /// A second copy of the cancel to each predicted hold of a command it names
        /// that it can reach before the command leaves, and that is not on its own
        /// route to the craft.
        /// </summary>
        private void SendSecondCopies(CancelMessage cancel, double nowUt)
        {
            var plan = PlanAt(cancel.Lane.Vantage);
            if (plan == null)
            {
                return;
            }
            var own = plan.Route(cancel.Lane.Vantage, cancel.Lane.Craft, nowUt, cancel.DeleteAtUt, turnsOnTheWay: true);
            var onOwnRoute = new HashSet<string>(own?.Select(h => h.To) ?? Enumerable.Empty<string>(), StringComparer.Ordinal);
            var targets = new HashSet<string>(StringComparer.Ordinal);
            foreach (var command in _sentCommands.Values.Where(c => c.Lane.Equals(cancel.Lane) && cancel.Names(c.LaneSeq)))
            {
                var predicted = plan.Route(cancel.Lane.Vantage, cancel.Lane.Craft, command.SentUt, command.DeleteAtUt, turnsOnTheWay: true);
                if (predicted == null)
                {
                    continue;
                }
                for (var i = 0; i < predicted.Count - 1; i++)
                {
                    var holdAt = predicted[i].To;
                    var leaves = predicted[i + 1].DepartUt;
                    if (leaves <= predicted[i].ArriveUt + Tolerance || onOwnRoute.Contains(holdAt) || !targets.Add(holdAt))
                    {
                        continue;
                    }
                    var toHold = plan.Route(cancel.Lane.Vantage, holdAt, nowUt, leaves, turnsOnTheWay: true);
                    if (toHold != null && toHold.Count > 0 && toHold[toHold.Count - 1].ArriveUt <= leaves)
                    {
                        Hold(cancel.Lane.Vantage, CopyOf(cancel, holdAt), nowUt, null);
                    }
                }
            }
        }

        private CancelMessage CopyOf(CancelMessage cancel, string target) => new CancelMessage
        {
            Id = cancel.Id + "@" + target,
            Lane = cancel.Lane,
            FromSeq = cancel.FromSeq,
            ThroughSeq = cancel.ThroughSeq,
            SentUt = cancel.SentUt,
            DeleteAtUt = cancel.DeleteAtUt,
            TargetNode = target,
            Plan = cancel.Plan,
        };

        private void Depart(string node, double nowUt, Held only) => Depart(node, nowUt, held => ReferenceEquals(held, only));

        /// <summary>Sends on whatever can leave <paramref name="node"/>, of the messages <paramref name="which"/> admits, or of everything it holds.</summary>
        private void Depart(string node, double nowUt, Func<Held, bool>? which = null)
        {
            if (!_held.TryGetValue(node, out var list) || list.Count == 0)
            {
                return;
            }
            _links.BeginSweep();
            try
            {
                Depart(node, list, nowUt, which);
            }
            finally
            {
                _links.EndSweep();
            }
        }

        private void Depart(string node, List<Held> list, double nowUt, Func<Held, bool>? which)
        {
            foreach (var held in (which == null ? list : list.Where(which)).OrderBy(Order, InOrder).ToList())
            {
                if (held.Away != null || nowUt < held.EligibleUt || held.Message is SpanMessage { StaysAboard: true })
                {
                    continue;
                }
                var message = held.Message;
                var successor = _release == ControlValueRelease.LatestWins && message is CommandMessage value && value.Channel != null
                    ? list.Where(other => other.Away == null).Select(other => other.Message).OfType<CommandMessage>()
                        .Where(later => later.Lane.Equals(value.Lane) && later.LaneSeq > value.LaneSeq && string.Equals(later.Channel, value.Channel, StringComparison.Ordinal))
                        .OrderBy(later => later.LaneSeq)
                        .FirstOrDefault()
                    : null;
                if (successor != null && message is CommandMessage superseded)
                {
                    list.Remove(held);
                    successor.Supersedes.Add(superseded.LaneSeq);
                    successor.Supersedes.AddRange(superseded.Supersedes);
                    Report(node, superseded, JourneyKind.Discarded, nowUt, detail: "superseded by a later " + superseded.Channel + " value");
                    continue;
                }
                var destination = message is CancelMessage c && c.TargetNode != null ? c.TargetNode : message.Destination;
                if (held.Excluded != null && held.ExcludedAtPlan == _planVersion && nowUt >= held.RetryExcludedUt)
                {
                    held.RetryAnnounced = held.Losses > 0;
                }
                if (held.ExcludedAtPlan != _planVersion || nowUt >= held.RetryExcludedUt)
                {
                    held.Excluded = null;
                }

                var onATurn = false;
                var waitsUntil = Reckoning
                    ? LeaveOnBelief(node, held, destination, nowUt, out onATurn)
                    : LeaveOnTheLivePath(node, held, destination, nowUt);
                if (held.Away != null)
                {
                    continue;
                }
                // A retry that did not leave on its announced instant is no longer the departure the loss report named.
                held.RetryAnnounced = false;
                if (!held.ReportedHeld && message is CommandMessage command)
                {
                    held.ReportedHeld = true;
                    Report(node, command, JourneyKind.Held, nowUt, until: waitsUntil);
                }
                /* A wait that is only a dish turn's link-up time sets no wake. The
                   plan gives such a hop a departure that long after whenever it is
                   asked, so a wake for it would find the same wait and set the next,
                   every few seconds for as long as the retarget window lasts. What
                   can end the wait is the link coming up, which the turn's own
                   event looks for when it is due and every tick looks for after it. */
                WakeAt(node, held, onATurn && !WakesOnDishTurnWaits ? null : waitsUntil, nowUt);
            }
        }

        /// <summary>
        /// True has a message waiting on a dish turn's link-up time wake itself
        /// for it, every link-up time for as long as it waits. Off in the mod;
        /// the comparison of the two runs one script each way.
        /// </summary>
        internal bool WakesOnDishTurnWaits { get; set; }

        /// <summary>
        /// Has a message that is waiting for a window looked again at the instant
        /// the window is planned to open, rather than at whichever tick comes
        /// next. Under warp a tick spans many seconds, and a window shorter than
        /// that opens and shuts between two of them. Every message waiting for
        /// the same window wakes at the same instant, and the first to wake
        /// looks at everything its node holds, so the rest find it done.
        /// </summary>
        private void WakeAt(string node, Held held, double? opensUt, double nowUt)
        {
            if (opensUt == null || opensUt.Value <= nowUt + Tolerance || held.WakeUt == opensUt.Value)
            {
                return;
            }
            held.CancelWake?.Invoke();
            var at = opensUt.Value;
            held.WakeUt = at;
            held.CancelWake = _clock.Schedule(at, () => Locked(() =>
            {
                held.WakeUt = double.NaN;
                held.CancelWake = null;
                var looked = _wakeSweepUt.TryGetValue(node, out var lookedUt) && lookedUt == at;
                if (!looked && _held.TryGetValue(node, out var waiting) && waiting.Contains(held))
                {
                    _wakeSweepUt[node] = at;
                    Depart(node, at);
                }
            }));
        }

        /// <summary>Whether command centres here plan from what they have heard, and send on that.</summary>
        private bool Reckoning => _beliefs != null && _beliefs.Reckons;

        /// <summary>The plan a command centre sends by: its own when centres plan, the one shared plan when they do not.</summary>
        private IDeliveryRoutes? PlanAt(string centre) => Reckoning ? _beliefs!.PlanOf(centre) : _routes;

        /// <summary>
        /// Sends <paramref name="held"/> on if the backend has a live path to its
        /// destination, or else on the shared plan's next hop when that link is
        /// live. Returns when the plan next expects it to leave, for a message
        /// that stays.
        /// </summary>
        private double? LeaveOnTheLivePath(string node, Held held, string destination, double nowUt)
        {
            var message = held.Message;
            var live = _links.LivePath(node, destination);
            if (live != null && nowUt + live.Value <= message.ExpiresUt && !IsExcluded(held, destination))
            {
                Launch(node, held, destination, nowUt, live.Value, endToEnd: true);
                return null;
            }

            var route = RouteBy(_routes, message, node, destination, nowUt, turnsOnTheWay: false);
            var next = route != null && route.Count > 0 ? route[0] : (PlannedHop?)null;
            if (next != null && next.Value.DepartUt <= nowUt + Tolerance && !IsExcluded(held, next.Value.To))
            {
                var light = _links.LiveLink(node, next.Value.To);
                if (light != null && nowUt + light.Value <= message.ExpiresUt)
                {
                    Launch(node, held, next.Value.To, nowUt, light.Value, endToEnd: false);
                }
            }
            return next?.DepartUt;
        }

        /// <summary>
        /// Sends <paramref name="held"/> on if whoever holds it believes it can
        /// go. A command centre sending its own command or cancel goes by its own
        /// plan as it stands now and by nothing else. Any other node goes by the
        /// plan the message carries, and only when its own link to the next node
        /// is up. Returns when the plan next expects it to leave, for a message
        /// that stays.
        /// </summary>
        /// <param name="onATurn">Whether the wait returned is the link-up time of a dish turn that could start now, and not a window still to open.</param>
        private double? LeaveOnBelief(string node, Held held, string destination, double nowUt, out bool onATurn)
        {
            onATurn = false;
            var message = held.Message;
            if (string.Equals(node, destination, StringComparison.Ordinal))
            {
                // A centre aboard the craft it is commanding is no distance from it.
                Launch(node, held, destination, nowUt, 0.0, endToEnd: true);
                return null;
            }
            var own = IsItsOwnCentre(node, message);
            if (own)
            {
                message.Plan = _beliefs!.PlanOf(node);
            }
            if (message is SpanMessage && !IsExcluded(held, destination))
            {
                // A craft that has a path to the centre right now sends its history
                // down it, whatever the plan expected, as one flight with the
                // light time the path really has.
                var live = _links.LivePath(node, destination);
                if (live != null)
                {
                    Launch(node, held, destination, nowUt, live.Value, endToEnd: true);
                    return null;
                }
            }

            var turnsOnTheWay = message is CommandMessage || message is CancelMessage;
            var route = RouteBy(message.Plan, message, node, destination, nowUt, turnsOnTheWay);
            if ((route == null || route.Count == 0) && !own && message.Plan == null)
            {
                route = CarriedFrom(message, node);
            }
            if ((route == null || route.Count == 0) && !own && message.Plan == null)
            {
                // No plan and no hops left to follow: one a game load carried
                // without either. A load is where every centre starts again from
                // nothing heard, and the message starts again with its centre's
                // plan as it stands, rather than waiting for ever.
                message.Plan = _beliefs!.PlanOf(CentreOf(message));
                route = RouteBy(message.Plan, message, node, destination, nowUt, turnsOnTheWay);
            }
            if (route == null || route.Count == 0)
            {
                // Nothing here knows a way. A relay left without one still sends
                // straight to the destination the moment it can see it.
                if (!own)
                {
                    TryOwnLink(node, held, destination, nowUt, new[] { new PlannedHop(destination, nowUt, nowUt) });
                    TryPathHome(node, held, destination, nowUt);
                }
                return null;
            }

            var next = route[0];
            onATurn = next.RetargetDish != null && !(next.TurnUt > nowUt + Tolerance);
            if (IsExcluded(held, next.To))
            {
                if (!own)
                {
                    TryPathHome(node, held, destination, nowUt);
                }
                return next.DepartUt > nowUt + Tolerance ? next.DepartUt : (double?)null;
            }
            var clearAt = AfterAnnouncedWindow(node, next, nowUt);
            if (clearAt != null)
            {
                onATurn = false;
                return clearAt;
            }
            if (next.RetargetDish != null && TurnsADish(message, node))
            {
                NoteRetargetNeeded(node, held, next, nowUt);
            }
            if (!own)
            {
                TryOwnLink(node, held, next.To, nowUt, route);
                TryPathHome(node, held, destination, nowUt);
                return next.DepartUt > nowUt + Tolerance ? next.DepartUt : (double?)null;
            }

            if (next.DepartUt > nowUt + Tolerance)
            {
                return next.DepartUt;
            }
            message.Route = route.ToList();
            if (IsLive(route, nowUt))
            {
                if (IsExcluded(held, destination))
                {
                    /* The last flight sent all the way was lost. An end-to-end
                       flight is excluded by its destination and not by the
                       route's first hop, so the check on the first hop above
                       does not see it; the copy waits for the retry its loss set. */
                    return null;
                }
                // Believed open all the way: one flight to the destination, as a
                // command with a live path has always travelled. The real path,
                // when there is one, sets how long the light takes; when there is
                // none the light is lost, even if a path opens before it would
                // have landed, and the centre finds out by hearing nothing back.
                var believed = route[route.Count - 1].ArriveUt - nowUt;
                var real = _links.LivePath(node, destination);
                Launch(node, held, destination, nowUt, real ?? believed, endToEnd: true, expectedLight: believed, toDish: route[route.Count - 1].ToDish, noRoute: real == null);
                return null;
            }
            var hopBelieved = next.ArriveUt - next.DepartUt;
            var link = _links.LiveLink(node, next.To);
            Launch(node, held, next.To, nowUt, link ?? hopBelieved, endToEnd: false, expectedLight: hopBelieved, toDish: next.ToDish, noRoute: link == null);
            return null;
        }

        /// <summary>The route <paramref name="plan"/> gives <paramref name="message"/> from <paramref name="node"/> now, or null with no plan.</summary>
        private IReadOnlyList<PlannedHop>? RouteBy(IDeliveryRoutes? plan, DeliveryMessage message, string node, string destination, double nowUt, bool turnsOnTheWay)
        {
            if (plan == null)
            {
                return null;
            }
            return message is SpanMessage
                ? _links.SpanRoute(plan, node, destination, nowUt)
                : plan.Route(node, destination, nowUt, message.ExpiresUt, turnsOnTheWay);
        }

        /// <summary>Sends <paramref name="held"/> to <paramref name="to"/> if this node's own link there is up and the light lands in time.</summary>
        private void TryOwnLink(string node, Held held, string to, double nowUt, IReadOnlyList<PlannedHop> route)
        {
            var light = _links.LiveLink(node, to);
            if (light == null || nowUt + light.Value > held.Message.ExpiresUt)
            {
                return;
            }
            held.Message.Route = route.ToList();
            Launch(node, held, to, nowUt, light.Value, endToEnd: false, toDish: route.Count > 0 && string.Equals(route[0].To, to, StringComparison.Ordinal) ? route[0].ToDish : null);
        }

        /// <summary>
        /// Sends a report home along the path the node has to its centre right
        /// now, when no direct link of its own carried it: a way home through a
        /// node the link capture does not hold is still a way home. It is judged
        /// by the same rule that judged the command's way out, so a craft that
        /// cannot be sent to cannot answer either.
        /// </summary>
        private void TryPathHome(string node, Held held, string destination, double nowUt)
        {
            if (held.Away != null || !(held.Message is ReportMessage) || IsExcluded(held, destination))
            {
                return;
            }
            var live = _links.LivePath(node, destination);
            if (live != null && nowUt + live.Value <= held.Message.ExpiresUt)
            {
                Launch(node, held, destination, nowUt, live.Value, endToEnd: true);
            }
        }

        /// <summary>Whether <paramref name="node"/> is the command centre that sent <paramref name="message"/>: true only for a command or a cancel still at its own lane's centre.</summary>
        private static bool IsItsOwnCentre(string node, DeliveryMessage message) => message switch
        {
            CommandMessage command => string.Equals(node, command.Lane.Vantage, StringComparison.Ordinal),
            CancelMessage cancel => string.Equals(node, cancel.Lane.Vantage, StringComparison.Ordinal),
            _ => false,
        };

        /// <summary>The command centre a message is from, or for a report, going to.</summary>
        private static string CentreOf(DeliveryMessage message) => message switch
        {
            CommandMessage command => command.Lane.Vantage,
            CancelMessage cancel => cancel.Lane.Vantage,
            ReportMessage report => report.To,
            SpanMessage span => span.Centre,
            _ => "",
        };

        /// <summary>Whether nothing on <paramref name="route"/> waits: each hop leaves as the one before it lands.</summary>
        private static bool IsLive(IReadOnlyList<PlannedHop> route, double nowUt)
        {
            var at = nowUt;
            foreach (var hop in route)
            {
                if (hop.DepartUt > at + Tolerance)
                {
                    return false;
                }
                at = hop.ArriveUt;
            }
            return true;
        }

        /// <summary>
        /// What is left of the route <paramref name="message"/> carries, from
        /// <paramref name="node"/> on, or null when it names no hop after this
        /// node: for a message whose plan a game load did not keep.
        /// </summary>
        private static IReadOnlyList<PlannedHop>? CarriedFrom(DeliveryMessage message, string node)
        {
            for (var i = 0; i < message.Route.Count; i++)
            {
                if (string.Equals(message.Route[i].To, node, StringComparison.Ordinal))
                {
                    var rest = message.Route.Skip(i + 1).ToList();
                    return rest.Count > 0 ? rest : null;
                }
            }
            return null;
        }

        /// <summary>
        /// Sends <paramref name="held"/> on its way. The node keeps its copy, in
        /// custody, until twice the signal delay has passed: see
        /// <see cref="EndCustody"/>.
        /// </summary>
        /// <param name="light">How long the light really takes, which is when it lands and what custody is timed by.</param>
        /// <param name="expectedLight">How long the node sending it expects the light to take, which is all its report may say: a centre sending on its plan knows only what the plan says. Null when the node measured the link itself.</param>
        /// <param name="noRoute">Whether nothing really joined the two as it left, so the light is lost.</param>
        private void Launch(string node, Held held, string to, double nowUt, double light, bool endToEnd, double? expectedLight = null, string? toDish = null, bool noRoute = false)
        {
            if (held.Message is CommandMessage sent && string.Equals(node, sent.Lane.Vantage, StringComparison.Ordinal))
            {
                _leftSender.Add(sent.Id);
            }
            // A copy sent again when its loss report said it would be is not reported a second time.
            if (held.ReportedHeld && !held.RetryAnnounced && held.Message is CommandMessage command)
            {
                Report(node, command, JourneyKind.Departed, nowUt, detail: RetargetDetail(node, to, nowUt), until: nowUt + (expectedLight ?? light));
            }
            held.RetryAnnounced = false;
            var retargeted = IsRetargetedFlight(node, to);
            NoteLaunched(node, held, nowUt);
            var flight = new Flight(held.Message, node, to, nowUt, nowUt + light, endToEnd) { CameFrom = held.CameFrom, Custody = held, ToDish = toDish, Retargeted = retargeted, NoRoute = noRoute, LightFactor = _links.LightFactor };
            held.Away = to;
            held.Landed = false;
            held.LaunchedUt = nowUt;
            // Twice the time the light really takes where there is a real path,
            // since an answer cannot be back sooner, and twice what the node
            // expected where there is none. Either way the node learns nothing
            // before light could have told it.
            held.CustodyUntilUt = nowUt + (2 * light);
            Fly(flight);
            WatchCustody(node, held);
        }

        /// <summary>Puts a light on its way and schedules its landing on the clock.</summary>
        private void Fly(Flight flight)
        {
            _flights.Add(flight);
            ScheduleLanding(flight);
        }

        private void ScheduleLanding(Flight flight)
        {
            flight.Cancel = _clock.Schedule(flight.ArriveUt, () => Locked(() =>
            {
                if (!_flights.Contains(flight) || StillOnItsWay(flight))
                {
                    return;
                }
                _flights.Remove(flight);
                Land(flight);
                DepartAfterLanding(flight);
            }));
        }

        /// <summary>
        /// Whether a command or a cancel due to land has yet to reach its receiver,
        /// which has moved away since it left. It is put back on the clock for when
        /// its light gets to where the receiver is now, and asked again then. A
        /// route that is down gives no distance, and is <see cref="Land"/>'s to judge.
        /// </summary>
        private bool StillOnItsWay(Flight flight)
        {
            if (flight.NoRoute || !(flight.Message is CommandMessage || flight.Message is CancelMessage)
                || string.Equals(flight.From, flight.To, StringComparison.Ordinal))
            {
                return false;
            }
            var delayNow = flight.EndToEnd ? _links.LivePath(flight.From, flight.To) : _links.LiveLink(flight.From, flight.To);
            var more = LightTime.StillToGo(flight.LightSeconds, flight.LightFactor ?? _links.LightFactor, delayNow, _links.LightFactor);
            if (more <= 0.0)
            {
                return false;
            }
            flight.LightSeconds += more;
            flight.ArriveUt += more;
            ScheduleLanding(flight);
            if (flight.Custody?.EndWatch != null)
            {
                flight.Custody.EndWatch();
                flight.Custody.CustodyUntilUt += 2 * more;
                WatchCustody(flight.From, flight.Custody);
            }
            return true;
        }

        /// <summary>
        /// Sends on whatever can leave the node a light has just landed at: a
        /// relay forwarding on a live link holds nothing. The first landing at a
        /// node in an instant looks over everything held there. A span landing
        /// after it in the same instant changes nothing for the other spans, so
        /// only it and the messages that are not spans are looked at, and a
        /// history handed over as many spans costs one look for each of them.
        /// </summary>
        private void DepartAfterLanding(Flight flight)
        {
            var swept = _landingSweepUt.TryGetValue(flight.To, out var sweptUt) && sweptUt == flight.ArriveUt;
            _landingSweepUt[flight.To] = flight.ArriveUt;
            if (swept && flight.Message is SpanMessage landed)
            {
                Depart(flight.To, flight.ArriveUt, held => !(held.Message is SpanMessage) || ReferenceEquals(held.Message, landed));
                return;
            }
            Depart(flight.To, flight.ArriveUt);
        }

        /// <summary>
        /// What <see cref="BringForward"/> would do, as one step per light on its
        /// way. Each carries the order its command was sent in, so a caller that
        /// also holds commands elsewhere can apply the steps of both in one send
        /// order; a message that is not a command with a known place in that order
        /// follows the commands, in the order its light left.
        ///
        /// <para>Only light already on a hop is moved, because that is delay. A
        /// copy waiting at a node for a hop that is not yet open is waiting for a
        /// path, and it leaves when the path does, on whatever delay is then in
        /// force.</para>
        /// </summary>
        public IReadOnlyList<Retiming> PlanBringForward(double remainingFactor, double nowUt)
        {
            var plan = new List<Retiming>();
            if (double.IsNaN(remainingFactor) || remainingFactor >= 1.0)
            {
                return plan;
            }

            var factor = Math.Max(0.0, remainingFactor);
            lock (_gate)
            {
                var left = 0;
                foreach (var flight in _flights.ToList())
                {
                    left++;
                    var order = flight.Message is CommandMessage && _sendOrder.TryGetValue(flight.Message.Id, out var sent)
                        ? sent
                        : long.MaxValue - 1000000 + left;
                    var arrive = flight.ArriveUt > nowUt ? nowUt + ((flight.ArriveUt - nowUt) * factor) : flight.ArriveUt;
                    var custody = flight.Custody;
                    var until = custody != null && custody.CustodyUntilUt > nowUt
                        ? nowUt + ((custody.CustodyUntilUt - nowUt) * factor)
                        : custody?.CustodyUntilUt ?? 0.0;
                    var target = flight;
                    plan.Add(new Retiming(order, flight.Message.Id, arrive, arrive, arrive != flight.ArriveUt, () => Locked(() =>
                    {
                        if (!_flights.Contains(target))
                        {
                            return;
                        }
                        target.Cancel?.Invoke();
                        target.ArriveUt = arrive;
                        target.LightSeconds *= factor;
                        target.LightFactor *= factor;
                        ScheduleLanding(target);
                        if (target.Custody != null && target.Custody.EndWatch != null)
                        {
                            target.Custody.EndWatch();
                            target.Custody.CustodyUntilUt = until;
                            WatchCustody(target.From, target.Custody);
                        }
                    })));
                }
            }

            return plan;
        }

        /// <summary>Schedules the end of <paramref name="held"/>'s custody at <paramref name="node"/>.</summary>
        private void WatchCustody(string node, Held held)
        {
            var until = held.CustodyUntilUt;
            held.EndWatch = _clock.Schedule(until, () => Locked(() => EndCustody(node, held, until)));
        }

        /// <summary>
        /// Twice the signal delay after a copy left: the soonest its node could know
        /// whether the hop was received. A copy that landed is let go. A copy that
        /// was caught is the node's again: it is stopped if a cancel has been
        /// stored here since, and otherwise waits to leave, never for the node it
        /// was caught on the way to until the plan changes.
        /// </summary>
        private void EndCustody(string node, Held held, double atUt)
        {
            if (held.Away == null || !_held.TryGetValue(node, out var list) || !list.Contains(held))
            {
                return;
            }
            var to = held.Away;
            held.Away = null;
            held.EndWatch = null;
            if (held.Landed)
            {
                list.Remove(held);
                return;
            }
            held.EligibleUt = atUt;
            (held.Excluded ??= new HashSet<string>(StringComparer.Ordinal)).Add(to);
            held.ExcludedAtPlan = _planVersion;
            /* Every node, the sending centre included, tries the hop again after a
               wait that doubles with each loss: nothing tells a node the link is
               back. A plan change ends the wait sooner, and so does news of the
               node after a silence as long as the wait (see Heard). */
            held.Losses++;
            var wait = Math.Max(MinRetrySeconds, atUt - held.LaunchedUt) * Math.Pow(2.0, Math.Min(held.Losses - 1, 16));
            held.RetryExcludedUt = atUt + Math.Min(MaxRetrySeconds, wait);
            if (held.Message is CommandMessage command && StoredCancelFor(node, command) != null)
            {
                list.Remove(held);
                Report(node, command, JourneyKind.Cancelled, atUt);
                return;
            }
            if (held.Message is CommandMessage lostCommand)
            {
                ReportLostOnLanding(node, held, lostCommand, to, atUt);
            }
            Depart(node, atUt);
            if (held.Away == null && list.Contains(held))
            {
                WakeAt(node, held, held.RetryExcludedUt, atUt);
            }
        }

        /// <summary>Tells the centre a copy it was sent on never landed, and when the node holding it sends it again.</summary>
        private void ReportLostOnLanding(string node, Held held, CommandMessage command, string to, double atUt)
        {
            var own = IsItsOwnCentre(node, command);
            var detail = "copy " + held.Losses + " lost on its way to " + to
                + (own ? "; it is sent again when its wait ends or its plan changes" : "");
            Report(node, command, JourneyKind.LostOnLanding, atUt, detail: detail, until: held.RetryExcludedUt);
        }

        private static bool IsExcluded(Held held, string to) => held.Excluded != null && held.Excluded.Contains(to);

        /// <summary>Commands leave in lane order, ahead of cancels and reports, and a node's spans leave last, oldest first.</summary>
        private static (int, long, string) Order(Held held) => held.Message switch
        {
            CommandMessage c => (0, c.LaneSeq, c.Id),
            CancelMessage x => (1, x.FromSeq, x.Id),
            SpanMessage span => (3, span.Samples.Count == 0 ? 0 : (long)Math.Floor(span.Samples[0].Ut * 1000.0), span.Id),
            _ => (2, 0, held.Message.Id),
        };

        /// <summary>
        /// Compares <see cref="Order"/> keys with the id by ordinal. A tuple's own
        /// comparison takes its string by the machine's culture, which costs many
        /// times more on each of the comparisons a sort of a node's whole hold
        /// makes, and need not give the same order on every machine.
        /// </summary>
        private static readonly IComparer<(int Kind, long Seq, string Id)> InOrder = Comparer<(int Kind, long Seq, string Id)>.Create((a, b) =>
        {
            var byKind = a.Kind.CompareTo(b.Kind);
            if (byKind != 0)
            {
                return byKind;
            }
            var bySeq = a.Seq.CompareTo(b.Seq);
            return bySeq != 0 ? bySeq : string.CompareOrdinal(a.Id, b.Id);
        });

        private const double MinRetrySeconds = 1.0;

        private const double MaxRetrySeconds = 300.0;

        private void Expire(double nowUt)
        {
            foreach (var entry in _held)
            {
                foreach (var held in entry.Value.Where(h => h.Away == null && nowUt > h.Message.ExpiresUt).ToList())
                {
                    entry.Value.Remove(held);
                    if (held.Message is CommandMessage command)
                    {
                        Report(entry.Key, command, JourneyKind.Expired, nowUt);
                    }
                }
            }
            foreach (var entry in _storedCancels)
            {
                entry.Value.RemoveAll(c => nowUt > c.DeleteAtUt);
            }
            Forget(nowUt);
        }

        /// <summary>
        /// Lets go of what nothing can still need. A sent command is kept so it
        /// can be sent again, chased by a cancel, and so a report about it can
        /// find the plan it went by: all of that is over a lifetime after the
        /// last instant it could have run. What a node has seen is kept to tell a
        /// second arrival from the first, which is over after two.
        /// </summary>
        private void Forget(double nowUt)
        {
            foreach (var collector in _collectors.Values)
            {
                collector.Forget(nowUt, CommandLifetimeSeconds);
            }
            List<string>? finished = null;
            foreach (var sent in _sentCommands.Values)
            {
                if (nowUt > sent.DeleteAtUt + CommandLifetimeSeconds && !StillSomewhere(sent.Id))
                {
                    (finished ??= new List<string>()).Add(sent.Id);
                }
            }
            if (finished != null)
            {
                foreach (var id in finished)
                {
                    var sent = _sentCommands[id];
                    _sentCommands.Remove(id);
                    _leftSender.Remove(id);
                    if (_copiesOut.TryGetValue((sent.Lane, sent.LaneSeq), out var copies) && copies.Remove(id) && copies.Count == 0)
                    {
                        _copiesOut.Remove((sent.Lane, sent.LaneSeq));
                    }
                }
            }

            var longAgo = nowUt - (2.0 * CommandLifetimeSeconds);
            foreach (var seen in _seen.Values)
            {
                List<string>? old = null;
                foreach (var entry in seen)
                {
                    if (entry.Value < longAgo)
                    {
                        (old ??= new List<string>()).Add(entry.Key);
                    }
                }
                if (old != null)
                {
                    foreach (var id in old)
                    {
                        seen.Remove(id);
                    }
                }
            }
        }

        /// <summary>Whether a copy is still held at a node or on its way to one.</summary>
        private bool StillSomewhere(string id) =>
            _held.Values.Any(list => list.Any(h => string.Equals(h.Message.Id, id, StringComparison.Ordinal)))
            || _flights.Any(f => string.Equals(f.Message.Id, id, StringComparison.Ordinal));

        private Held? Hold(string node, DeliveryMessage message, double atUt, string? cameFrom)
        {
            var list = List(_held, node);
            if (list.Any(h => string.Equals(h.Message.Id, message.Id, StringComparison.Ordinal)))
            {
                return null;
            }
            var held = new Held(message, atUt, cameFrom);
            list.Add(held);
            return held;
        }

        private void StoreCancel(string node, CancelMessage cancel)
        {
            var list = List(_storedCancels, node);
            if (!list.Any(c => string.Equals(c.Id, cancel.Id, StringComparison.Ordinal)))
            {
                list.Add(cancel);
            }
        }

        private CancelMessage? StoredCancelFor(string node, CommandMessage command) =>
            _storedCancels.TryGetValue(node, out var list)
                ? list.FirstOrDefault(c => c.Lane.Equals(command.Lane) && c.Names(command.LaneSeq))
                : null;

        /// <summary>Reports from <paramref name="node"/> back to the command's sender, at once when the node is the sender.</summary>
        private void Report(string node, CommandMessage command, JourneyKind kind, double atUt, string? detail = null, double? until = null)
        {
            var report = new ReportMessage
            {
                Id = MintId("report"),
                To = command.Lane.Vantage,
                Kind = kind,
                About = command.Id,
                Lane = command.Lane,
                LaneSeq = command.LaneSeq,
                At = node,
                AtUt = atUt,
                Detail = detail,
                UntilUt = until,
                ClientRequestId = command.ClientRequestId,
                Command = command.Command,
                Plan = command.Plan,
            };
            Route(node, report, atUt);
        }

        private void Route(string node, ReportMessage report, double atUt)
        {
            if (string.Equals(node, report.To, StringComparison.Ordinal))
            {
                report.LandedUt = atUt;
                Settle(report);
                _deliverReport(report);
                return;
            }
            Hold(node, report, atUt, null);
        }

        /// <summary>A report that settles a lane number tells the sender so.</summary>
        private void Settle(ReportMessage report)
        {
            if (report.LaneSeq == null)
            {
                return;
            }
            var seq = report.LaneSeq.Value;
            var key = (report.Lane, seq);
            switch (report.Kind)
            {
                case JourneyKind.Reply:
                case JourneyKind.Cancelled:
                case JourneyKind.CancelStored:
                case JourneyKind.CancelLate:
                    _copiesOut.Remove(key);
                    Sender(report.Lane).Resolve(seq);
                    break;
                case JourneyKind.Expired:
                case JourneyKind.Discarded:
                    // One copy is accounted for. A copy sent again may still be out
                    // there and may still run, and while it is the number is not
                    // settled: its own expiry closes it if nothing else does.
                    if (_copiesOut.TryGetValue(key, out var copies))
                    {
                        copies.Remove(report.About);
                        report.OtherCopiesOut = copies.Count > 0;
                        if (copies.Count == 0)
                        {
                            _copiesOut.Remove(key);
                        }
                    }
                    if (!report.OtherCopiesOut && report.Detail != "a copy is already waiting")
                    {
                        Sender(report.Lane).Resolve(seq);
                    }
                    break;
            }
        }

        private LaneSender Sender(LaneKey lane)
        {
            if (!_senders.TryGetValue(lane, out var sender))
            {
                sender = new LaneSender();
                _senders[lane] = sender;
            }
            return sender;
        }

        private LaneCollector Collector(LaneKey lane)
        {
            if (!_collectors.TryGetValue(lane, out var collector))
            {
                collector = NewCollector(lane);
                _collectors[lane] = collector;
            }
            return collector;
        }

        private LaneCollector NewCollector(LaneKey lane) =>
            new LaneCollector(
                lane,
                (command, atUt) =>
                {
                    _toRun.Add((command, atUt));
                    return null;
                },
                report =>
                {
                    // A run's reply waits for its result, which the run queue supplies.
                    if (report.Kind == JourneyKind.Reply)
                    {
                        return;
                    }
                    report.Id = MintId("report");
                    // It goes home by the plan the command it is about came by; a
                    // report about a cancel, by the plan of the command it named.
                    report.Plan = _sentCommands.TryGetValue(report.About, out var about)
                        ? about.Plan
                        : _sentCommands.Values.FirstOrDefault(c => c.Lane.Equals(lane) && c.LaneSeq == report.LaneSeq && c.Plan != null)?.Plan;
                    Route(lane.Craft, report, report.AtUt);
                },
                _release,
                (atUt, run) => _clock.Schedule(atUt, () => Locked(run)));

        private Dictionary<string, double> SeenAt(string node)
        {
            if (!_seen.TryGetValue(node, out var seen))
            {
                seen = new Dictionary<string, double>(StringComparer.Ordinal);
                _seen[node] = seen;
            }
            return seen;
        }

        private string MintId(string kind) => kind + "-" + (++_nextId).ToString(System.Globalization.CultureInfo.InvariantCulture);

        private static List<T> List<T>(Dictionary<string, List<T>> map, string key)
        {
            if (!map.TryGetValue(key, out var list))
            {
                list = new List<T>();
                map[key] = list;
            }
            return list;
        }

        private sealed class Held
        {
            public Held(DeliveryMessage message, double arrivedUt, string? cameFrom)
            {
                Message = message;
                ArrivedUt = arrivedUt;
                CameFrom = cameFrom;
            }

            public DeliveryMessage Message { get; }

            public double ArrivedUt { get; }

            public string? CameFrom { get; }

            public double EligibleUt { get; set; } = double.NegativeInfinity;

            public bool ReportedHeld { get; set; }

            public HashSet<string>? Excluded { get; set; }

            public int ExcludedAtPlan { get; set; }

            /// <summary>When the hop that was caught may be tried again without the plan changing.</summary>
            public double RetryExcludedUt { get; set; } = double.PositiveInfinity;

            /// <summary>How many times a hop has lost this copy's light, which lengthens the wait to try again.</summary>
            public int Losses { get; set; }

            /// <summary>Whether this copy is leaving at the time its last loss report named, so leaving says nothing new.</summary>
            public bool RetryAnnounced { get; set; }

            /// <summary>When this copy last left.</summary>
            public double LaunchedUt { get; set; }

            /// <summary>The node this copy was sent to, while its own node still has custody of it; null for a copy that is waiting here.</summary>
            public string? Away { get; set; }

            /// <summary>When custody ends: twice the hop's signal delay after it left.</summary>
            public double CustodyUntilUt { get; set; }

            /// <summary>Whether the copy that was sent was received. The node holding custody does not know this until custody ends.</summary>
            public bool Landed { get; set; }

            /// <summary>Cancels the scheduled end of custody.</summary>
            public Action? EndWatch { get; set; }

            /// <summary>When this copy is next due to look for its window, or NaN when no look is scheduled.</summary>
            public double WakeUt { get; set; } = double.NaN;

            /// <summary>Cancels that scheduled look.</summary>
            public Action? CancelWake { get; set; }
        }

        private sealed class Flight
        {
            public Flight(DeliveryMessage message, string from, string to, double departUt, double arriveUt, bool endToEnd)
            {
                Message = message;
                From = from;
                To = to;
                DepartUt = departUt;
                ArriveUt = arriveUt;
                LightSeconds = arriveUt - departUt;
                EndToEnd = endToEnd;
            }

            public DeliveryMessage Message { get; }

            public string From { get; }

            public string To { get; }

            public double DepartUt { get; }

            public double ArriveUt { get; set; }

            public bool EndToEnd { get; }

            public string? CameFrom { get; set; }

            /// <summary>The dish the light lands on, when the route names one: an arrival booked onto it.</summary>
            public string? ToDish { get; set; }

            /// <summary>Whether the light left on a dish turned for it.</summary>
            public bool Retargeted { get; set; }

            /// <summary>Whether nothing joined the two nodes as the light left, so it is lost.</summary>
            public bool NoRoute { get; set; }

            /// <summary>The signal delay the arrival stands for, under <see cref="LightFactor"/>: the whole of it, however much is left.</summary>
            public double LightSeconds { get; set; }

            /// <summary>The light factor the flight is timed under, or null for one from a save that did not say.</summary>
            public double? LightFactor { get; set; }

            public Action? Cancel { get; set; }

            /// <summary>The copy the sending node keeps until custody ends.</summary>
            public Held? Custody { get; set; }
        }
    }

    /// <summary>Everything the delivery network carries, for saving with the game.</summary>
    public sealed class DeliverySnapshot
    {
        public List<HeldRecord> Held { get; set; } = new List<HeldRecord>();

        public List<FlightRecord> Flights { get; set; } = new List<FlightRecord>();

        public List<StoredCancelRecord> StoredCancels { get; set; } = new List<StoredCancelRecord>();

        public List<SenderRecord> Senders { get; set; } = new List<SenderRecord>();

        public List<CollectorRecord> Collectors { get; set; } = new List<CollectorRecord>();

        public List<CommandMessage> SentCommands { get; set; } = new List<CommandMessage>();

        public long NextId { get; set; }

        /// <summary>The dish turns under way and the windows announced for them.</summary>
        public RetargetSnapshot Retargets { get; set; } = new RetargetSnapshot();

        /// <summary>
        /// The commands sent on the live path rather than held, which the
        /// <see cref="Courier"/> carries: see <see cref="Courier.SnapshotCommands"/>.
        /// </summary>
        public CommandQueueState LivePath { get; set; } = new CommandQueueState();

        /// <summary>What the parts of the host that keep their own records saved with the game, by name: each is one opaque string.</summary>
        public Dictionary<string, string> Sections { get; set; } = new Dictionary<string, string>(StringComparer.Ordinal);
    }

    public sealed class HeldRecord
    {
        public string Node { get; set; } = "";

        public DeliveryMessage Message { get; set; } = null!;

        public double ArrivedUt { get; set; }

        public double EligibleUt { get; set; }

        public bool ReportedHeld { get; set; }

        public string? CameFrom { get; set; }

        /// <summary>Where the copy was sent, for one its node still has custody of after its light landed or was lost; null for a copy that is waiting.</summary>
        public string? Away { get; set; }

        /// <summary>When that custody ends.</summary>
        public double? CustodyUntilUt { get; set; }

        /// <summary>Whether the copy that was sent was received.</summary>
        public bool Landed { get; set; }

        /// <summary>The nodes a caught copy may not be sent to again until the plan changes; null when none.</summary>
        public List<string>? Excluded { get; set; }
    }

    /// <summary>A light on its way: the sender's custody copy and the arrival it carries, one record, so a restore never yields both.</summary>
    public sealed class FlightRecord
    {
        public DeliveryMessage Message { get; set; } = null!;

        public string From { get; set; } = "";

        public string To { get; set; } = "";

        public double DepartUt { get; set; }

        public double ArriveUt { get; set; }

        public bool EndToEnd { get; set; }

        /// <summary>Whether the node it left had reported holding it.</summary>
        public bool ReportedHeld { get; set; }

        /// <summary>The dish the light lands on, when the route named one.</summary>
        public string? ToDish { get; set; }

        /// <summary>Whether the light left on a dish turned for it.</summary>
        public bool Retargeted { get; set; }

        /// <summary>Whether nothing joined the two nodes as the light left, so it is lost.</summary>
        public bool NoRoute { get; set; }

        /// <summary>The signal delay the arrival stands for; null in a save that did not say.</summary>
        public double? LightSeconds { get; set; }

        /// <summary>The light factor the flight is timed under; null in a save that did not say.</summary>
        public double? LightFactor { get; set; }
    }

    public sealed class StoredCancelRecord
    {
        public string Node { get; set; } = "";

        public CancelMessage Cancel { get; set; } = null!;
    }

    public sealed class SenderRecord
    {
        public LaneKey Lane { get; set; }

        public long NextSeq { get; set; }

        public List<KeyValuePair<long, double>> Unresolved { get; set; } = new List<KeyValuePair<long, double>>();
    }

    public sealed class CollectorRecord
    {
        public LaneKey Lane { get; set; }

        public long Next { get; set; }

        public List<long> Cancelled { get; set; } = new List<long>();

        public List<KeyValuePair<long, double>> Ran { get; set; } = new List<KeyValuePair<long, double>>();

        public List<CommandMessage> Waiting { get; set; } = new List<CommandMessage>();

        public List<long> Expired { get; set; } = new List<long>();

        /// <summary>Commands due to run later in a replayed span.</summary>
        public List<ScheduledRecord> Scheduled { get; set; } = new List<ScheduledRecord>();

        public double LastRunUt { get; set; } = double.NaN;

        public double LastSentUt { get; set; } = double.NaN;
    }

    public sealed class ScheduledRecord
    {
        public CommandMessage Command { get; set; } = null!;

        public double AtUt { get; set; }
    }

    /// <summary>
    /// A command was sent under an id a message already held at the same node has.
    /// It is refused before it takes a lane number, because a held message of that
    /// id would leave it never held, and every later command on its lane would
    /// then wait behind a number that was never sent.
    /// </summary>
    public sealed class DuplicateMessageIdException : InvalidOperationException
    {
        public DuplicateMessageIdException(string messageId, string node)
            : base("a message with id " + messageId + " is already held at " + node)
        {
            MessageId = messageId;
        }

        public string MessageId { get; }
    }
}
