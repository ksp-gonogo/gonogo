using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;

// Sitrep.Core has no reason to carry the TS StreamData<T>/CommandResponse<TResult>
// type parameter: Payload/Result are object?, matching how Archive already
// treats recorded values. These file-scoped aliases pin the closed generic
// form so the rest of this file (and Sitrep.Core.Tests, which declares the
// same aliases) can keep referring to the plain names StreamData /
// CommandResponse, exactly as before the Sitrep.Contract reconciliation.
using StreamData = Sitrep.Contract.StreamData<object?>;
using CommandResponse = Sitrep.Contract.CommandResponse<object?>;

namespace Sitrep.Core
{
    /// <summary>Executes a dispatched command on <c>node</c>; returns the result carried back in the confirmation.</summary>
    /// <summary>
    /// Runs a command that has arrived.
    ///
    /// <para><paramref name="vantage"/> is the command centre it was sent from, and
    /// it is carried through because some commands cannot be answered without it: a
    /// question like "where does this craft go" has a different correct answer at
    /// each vantage, since each has been told different things. Dropping it here
    /// meant a handler could only ever answer from the game's own state, which is
    /// every vantage's future.</para>
    ///
    /// <para><paramref name="craft"/> is the craft the dispatcher said the command
    /// was for, null when it named none. A node that stands for whichever craft
    /// is active can hold a different one when the command arrives, and only the
    /// handler can tell.</para>
    /// </summary>
    public delegate object? CommandHandler(string command, object? args, string node, string vantage, string? craft);

    /// <summary>
    /// C# port of <c>mod/sitrep-server/src/courier.ts</c>'s <c>Courier</c>:
    /// the reference delay engine for both telemetry (streams) and commands
    /// (round-trip request/response). Semantics must stay byte-for-byte
    /// identical to the TS reference: conformance is asserted by
    /// <c>Sitrep.Core.Tests</c> against the shared golden fixtures in
    /// <c>mod/golden-fixtures/courier.json</c>, not by re-deriving semantics
    /// here. If you touch this file, regenerate the fixture from the TS side
    /// (`pnpm --filter @ksp-gonogo/sitrep-server gen:golden-fixtures`) and re-run
    /// `dotnet test` to confirm the two still agree.
    ///
    /// Streams: a sample recorded at UT <c>V</c> for a node/topic is
    /// delivered to a subscribing Vantage at UT
    /// <c>V + network.DelayTo(vantage, node)</c>, scheduled on the Clock and
    /// read back through that node's <see cref="Archive"/> at the vantage's
    /// own cursor.
    ///
    /// Commands: symmetric uplink/downlink. A command dispatched at
    /// <c>t0</c> travels uplink and executes on the node at <c>t0 + up</c>,
    /// then its confirmation travels downlink and is delivered back to the
    /// vantage at <c>t0 + up + down</c> (<c>up == down ==
    /// network.DelayTo(vantage, node)</c>). If the node is unreachable at
    /// dispatch time, the command is dropped with honest silence, no
    /// execute, no response.
    ///
    /// <see cref="SnapshotCommands"/> / <see cref="RestoreCommands"/> are a
    /// C#-ONLY addition (no TS reference): the in-flight command queue saved
    /// with a game and put back when it is loaded.
    /// </summary>
    public sealed class Courier
    {
        private sealed class Subscriber
        {
            public string Vantage = string.Empty;
            public Action<StreamData> OnData = null!;

            /// <summary>The newest ValidAt delivered to this subscriber, so a break opened at or before it has been told; null before the first delivery.</summary>
            public double? GapToldThrough;

            /// <summary>What it has read of the samples its vantage read live, in this subscription and its reader's earlier ones.</summary>
            public ReadAboard Read = null!;

            /// <summary>
            /// A hole stated on a sample this subscriber already had, and the instant that
            /// sample's recording was released: still to be told on the next one of it sent.
            /// </summary>
            private (double SinceUt, double ReleasedUt)? _owedHole;

            /// <summary>Notes a sample from before the subscribe that this subscriber has been handed.</summary>
            public void NoteHanded(ArchiveSample sample)
            {
                if (sample.Stamp is { IsDeliveryIndexed: true } stamp && stamp.TakenBy == Vantage)
                {
                    Read.Note(sample.SampleId);
                }
            }

            /// <summary>
            /// The samples of a released recording this subscriber lacks, by index, each with the
            /// hole it states. A hole stated on a sample that is left out goes with the first one
            /// sent after it, unless the subscriber read its craft live right through the hole.
            /// </summary>
            public IEnumerable<(int Index, double? GapSinceUt)> Lacks(
                IReadOnlyList<ArchiveSample> samples, IReadOnlyList<string?>? readAboardBy, double? gapSinceUt, double releasedUt)
            {
                var hole = gapSinceUt;
                if (hole == null && _owedHole is { } owed && samples[0].ValidAt <= owed.ReleasedUt)
                {
                    hole = owed.SinceUt;
                }
                _owedHole = null;
                var fromAboard = false;
                for (var i = 0; i < samples.Count; i++)
                {
                    if (readAboardBy?[i] == Vantage)
                    {
                        fromAboard = true;
                        if (hole != null && Read.Throughout(hole.Value, samples[i].ValidAt))
                        {
                            hole = null;
                        }
                        if (Read.Has(samples[i].SampleId, samples[i].ValidAt))
                        {
                            continue;
                        }
                    }
                    yield return (i, hole);
                    hole = null;
                }
                if (hole != null)
                {
                    _owedHole = (hole.Value, releasedUt);
                }
                if (fromAboard)
                {
                    Read.NoteStretch(samples[0].ValidAt, samples[samples.Count - 1].ValidAt);
                }
            }
        }

        private sealed class PendingCommand
        {
            public string RequestId = string.Empty;
            public string Node = string.Empty;
            public string Command = string.Empty;
            public object? Args;
            public string Vantage = string.Empty;
            public double ExecuteUt;
            public double ConfirmUt;
            public string Correlation = string.Empty;
            public string Label = string.Empty;
            public string Topic = string.Empty;
            public string? Craft;
            public bool Ran;
            public object? Result;
            public Action<CommandResponse> OnResponse = null!;

            // The order the command was sent in, and the handles that withdraw
            // what is scheduled for it.
            public long Sent;

            // The light factor its times were worked out under, or null for one from a save that did not say.
            public double? LightFactor;
            public Action? CancelExecute;
            public Action? CancelConfirm;
        }

        private long _sent;

        private readonly IClock _clock;
        private readonly INetwork _network;

        private Func<string, bool>? _notCarriedByTheNode;

        /// <summary>
        /// Names the topics on a craft's node that are not light the craft
        /// sent: what the ground knows of itself (a centre's outbox), and a
        /// centre's own observation of the link (the outage report). A break in
        /// the craft's route catches what the craft transmitted, and nothing
        /// else, so these are never refused as lost in flight.
        /// </summary>
        public void SetNotCarriedByTheNode(Func<string, bool> topic) => _notCarriedByTheNode = topic;

        private Func<string, bool>? _sentAtOnce;

        /// <summary>
        /// Names the topics whose deliveries <see cref="HandOverRecorded"/> may
        /// be asked for. Only their deliveries are kept findable by topic, so a
        /// topic not named here costs nothing and is never handed over.
        /// </summary>
        public void SetSentAtOnce(Func<string, bool> topic) => _sentAtOnce = topic;

        private readonly Dictionary<(string Node, string Topic), List<ScheduledDelivery>> _awaitingHandOver =
            new Dictionary<(string, string), List<ScheduledDelivery>>();

        /// <summary>
        /// C#-only addition (no TS reference). Delivers, without moving the
        /// clock, the deliveries of one topic that are due by
        /// <paramref name="throughUt"/>, in the order they were scheduled, and
        /// returns how many. For a caller that has just recorded a sample of a
        /// topic named through <see cref="SetSentAtOnce"/> and will not wait
        /// for the next advance of the clock to fire it.
        ///
        /// <para>A delivery due later than <paramref name="throughUt"/> stays
        /// on the clock, so a sample recorded under a delay is never handed
        /// over before that delay has passed, and no delivery of any other
        /// topic is touched.</para>
        /// </summary>
        public int HandOverRecorded(string node, string topic, double throughUt)
        {
            if (!_awaitingHandOver.TryGetValue((node, topic), out var waiting) || waiting.Count == 0)
            {
                return 0;
            }

            // A delivery can schedule another of this topic, so the list is settled before anything fires.
            var due = new List<ScheduledDelivery>();
            var kept = 0;
            for (var i = 0; i < waiting.Count; i++)
            {
                var delivery = waiting[i];
                if (delivery.Fired)
                {
                    continue;
                }
                if (delivery.FireUt > throughUt)
                {
                    waiting[kept++] = delivery;
                    continue;
                }
                due.Add(delivery);
            }
            waiting.RemoveRange(kept, waiting.Count - kept);

            foreach (var delivery in due)
            {
                delivery.Cancel?.Invoke();
                Fire(delivery);
            }
            return due.Count;
        }

        private Func<string, string, bool>? _aboard;

        /// <summary>
        /// Names the vantages aboard a node, handed the node and the vantage: the
        /// crew of a craft read it where they sit, over no route, so a break in
        /// the craft's route never catches what they read.
        /// </summary>
        public void SetAboard(Func<string, string, bool> aboard) => _aboard = aboard;

        /// <summary>Whether a sample of <paramref name="topic"/> sent from <paramref name="node"/> at <paramref name="sentAtUt"/> ran into a break in the node's route on its way to <paramref name="vantage"/> (see <see cref="INetwork.DropPath"/>).</summary>
        private bool LostInFlight(string node, string topic, double sentAtUt, string vantage) =>
            (_notCarriedByTheNode == null || !_notCarriedByTheNode(topic))
            && (_aboard == null || !_aboard(node, vantage))
            && _network.Lost(node, sentAtUt);

        // node -> Archive (one archive per node, shared across all topics on it).
        private readonly Dictionary<string, Archive> _archives = new Dictionary<string, Archive>();

        // node -> topic -> subscribers for that (node, topic) pair. Nested map
        // (rather than a string-concat key) so there's no collision risk
        // between e.g. node "a" topic "bc" and node "ab" topic "c".
        private readonly Dictionary<string, Dictionary<string, HashSet<Subscriber>>> _subscribers =
            new Dictionary<string, Dictionary<string, HashSet<Subscriber>>>();

        // requestId -> in-flight (dispatched, not-yet-confirmed) command. Under
        // _commandsGate, because a save reads it from the game's own thread.
        private readonly Dictionary<string, PendingCommand> _pendingCommands =
            new Dictionary<string, PendingCommand>();

        private readonly object _commandsGate = new object();

        // node -> topic -> vantage -> the newest ValidAt delivered there on a
        // topic NewestWins names. Cleared by ResetTimeline: a rewind makes an
        // earlier instant the newest again.
        private readonly Dictionary<string, Dictionary<string, Dictionary<string, double>>> _newestDelivered =
            new Dictionary<string, Dictionary<string, Dictionary<string, double>>>();

        // node -> vantage -> the UT the link was marked down since (absent =
        // currently up). See MarkLinkDown/MarkLinkUp and ResolveStaleness --
        // what makes a late or reconnecting subscriber's catch-up sample
        // honestly labeled instead of Fresh. Nothing in production marks a
        // single vantage; Sitrep.Host.ChannelEngine's blackout authority
        // (SetSubjectConnected) marks the whole subject, in
        // _subjectLinkDownSince below.
        // Deliberately untouched by ResetTimeline: link
        // reachability is a NETWORK-topology fact, orthogonal to the
        // quickload timeline it resets (same rationale as _subscribers).
        private readonly Dictionary<string, Dictionary<string, double>> _linkDownSince =
            new Dictionary<string, Dictionary<string, double>>();

        // node -> the UT the subject's link went down for every vantage (absent =
        // up). Held against the node so a vantage that subscribes after the mark
        // is graded by it too. See MarkSubjectLinkDown. Untouched by
        // ResetTimeline for the same reason as _linkDownSince.
        private readonly Dictionary<string, double> _subjectLinkDownSince = new Dictionary<string, double>();

        // node -> topic -> the samples on that topic that open a known break in
        // the record, oldest first, each as (its ValidAt, the ValidAt the break
        // runs back to). See Meta.GapSinceUt.
        //
        // A subscriber is told a break on the first sample it is delivered at or
        // after the one that opened it, rather than only on that exact sample: a
        // LossyLatest delivery is a fire-time archive RE-READ (see Deliver), and
        // under a signal delay several newer samples are recorded before the
        // opening one reaches a centre, so the re-read can land past it. Which
        // breaks a subscriber has been told is kept on it (Subscriber.GapToldThrough).
        private readonly Dictionary<string, Dictionary<string, List<(double ValidAt, double GapSinceUt, string? ReadAt)>>> _gapOpeningSample =
            new Dictionary<string, Dictionary<string, List<(double, double, string?)>>>();

        // The breaks a topic keeps once it has more: enough to cover every
        // vantage's delay, never a history.
        private const int GapsKeptPerTopic = 16;

        // node -> topic -> the last REVEALED (i.e. already-Record()ed, so
        // already past whatever reveal gate the caller runs in front of this
        // Courier: see Record's isKeyframe parameter) sample explicitly
        // flagged as a self-contained "keyframe" for a cursor-relative diff
        // stream (Delivery.ReliableOrdered channels like the kOS terminal,
        // see ChannelDeclaration.IsKeyframe). C#-ONLY addition, no TS
        // reference (same class as ResetTimeline / the ReliableOrdered lane
        // itself): mirrors, for an event/diff stream, what Archive's plain
        // "latest recorded sample" ALREADY gives a value/LossyLatest channel
        // for free (see ReadAtVantage) -- a diff stream additionally needs
        // the catch-up to be specifically the last KEYFRAME, never a bare
        // diff with no baseline to apply it to. Empty unless a caller
        // explicitly passes isKeyframe:true to Record, so every existing
        // call site (including every golden-fixture conformance test) is
        // byte-for-byte unaffected.
        private readonly Dictionary<string, Dictionary<string, ArchiveSample>> _stickyKeyframes =
            new Dictionary<string, Dictionary<string, ArchiveSample>>();

        /// <summary>
        /// One <see cref="RecordAddressed"/> sample still crossing to at least one
        /// of its audience. Held apart from the <see cref="Archive"/> because an
        /// addressed sample is a transmission rather than state: nothing reads it
        /// back once the last delivery it owes has fired.
        /// </summary>
        private sealed class AddressedSample
        {
            public ArchiveSample Sample;
            public HashSet<string> Audience = null!;
            public double LastFireUt;
        }

        // node -> topic -> addressed samples not yet delivered to their whole audience.
        private readonly Dictionary<string, Dictionary<string, List<AddressedSample>>> _addressed =
            new Dictionary<string, Dictionary<string, List<AddressedSample>>>();

        private long _seq;
        private CommandHandler _commandHandler = (_, __, ___, ____, _____) => null;

        // Generation counter for the current timeline -- see Meta.TimelineEpoch's
        // doc comment. Incremented once per ResetTimeline call (quickload/
        // rewind); stamped on every envelope Meta via MakeMeta, and threaded
        // into Archive.Record so every STORED point also carries the epoch
        // it was actually recorded under (not whatever epoch happens to be
        // current at delivery/catch-up time).
        private int _epoch;

        // Where the newest reset put the clock: what ReissueRetainedAfterReset answers as of.
        private double _lastResetUt = double.NegativeInfinity;

        /// <summary>The current timeline generation -- see <see cref="Meta.TimelineEpoch"/>.</summary>
        public int CurrentEpoch => _epoch;

        /// <summary>
        /// Which topics are state reports where only the newest matters: a
        /// delivery whose sample is older than one already delivered to the
        /// same vantage is not sent. Without it a report that travelled a
        /// shorter route overtakes an older one still crossing a longer one,
        /// and the older lands after it and reads as the current state.
        /// </summary>
        public Func<string, bool>? NewestWins { get; set; }

        /// <summary>
        /// Which topics a craft's blackout does not withhold: a report of the
        /// blackout itself, such as the craft's link, and a reading taken at the
        /// ground, which crosses no craft link. A catch-up of one is the newest
        /// value that has reached the vantage, so it is served as fresh, never as
        /// held or as the last thing out before the blackout.
        /// </summary>
        public Func<string, bool>? CrossesBlackout { get; set; }

        /// <summary>
        /// The UT from which a topic on a node is kept whatever the vantages reading
        /// it have already read, or null to prune it to them alone. For a topic a
        /// vantage not reading it now may come to read, as a screen moving to a
        /// command centre farther from the node does: it is shown what has already
        /// reached that centre, which the nearer centre's reads have passed.
        /// </summary>
        public Func<string, string, double?>? KeepFrom { get; set; }

        /// <summary>
        /// Which topics carry events, each sample news of its own. A prune never drops
        /// one for a later one having arrived.
        /// </summary>
        public Func<string, bool>? IsEvent { get; set; }

        public Courier(IClock clock, INetwork network)
        {
            _clock = clock;
            _network = network;
        }

        /// <summary>Set the handler invoked (on the vessel, at uplink UT) to execute a dispatched command.</summary>
        public void SetCommandHandler(CommandHandler fn)
        {
            _commandHandler = fn;
        }

        private Func<string, string, bool>? _landsOnArrival;
        private Action<string>? _lostOnArrival;

        /// <summary>
        /// Asks, as each command reaches its node, whether the node can take it
        /// from that vantage now: <paramref name="lands"/> is handed the node and
        /// the vantage. A command that cannot land is neither run nor answered,
        /// the same silence as one sent into a link that is down, and
        /// <paramref name="lost"/> is told its request id. With no check set every
        /// command lands.
        /// </summary>
        public void SetArrivalCheck(Func<string, string, bool> lands, Action<string>? lost = null)
        {
            _landsOnArrival = lands;
            _lostOnArrival = lost;
        }

        private Func<string, string, string?, bool>? _answerComesBack;

        /// <summary>
        /// Asks, as each command runs, whether its answer can get back to the vantage
        /// that sent it: <paramref name="comesBack"/> is handed the node, the vantage
        /// and the craft the command names, if any. A command whose answer cannot has
        /// run and is never answered, and the lost callback of
        /// <see cref="SetArrivalCheck"/> is told its request id. With no check set
        /// every answer comes back.
        /// </summary>
        public void SetAnswerCheck(Func<string, string, string?, bool> comesBack) => _answerComesBack = comesBack;

        private Func<string, string, string?, double?>? _commandDelayNow;
        private Func<double>? _lightFactor;

        /// <summary>
        /// Has each command run only once its light can have reached where its node
        /// has moved to. <paramref name="delayNow"/> is handed the node, the vantage
        /// and the craft the command names, if any, as it is due, and answers the signal delay between them
        /// then, or null when there is none to give, which leaves the command's own
        /// time standing. <paramref name="lightFactor"/> answers what a real signal
        /// delay is multiplied by, so a light speed changed since the command was
        /// sent is not taken for movement. With neither set, every command runs at
        /// the time it was sent for.
        /// </summary>
        public void SetLightTime(Func<string, string, string?, double?> delayNow, Func<double> lightFactor)
        {
            _commandDelayNow = delayNow;
            _lightFactor = lightFactor;
        }

        /// <summary>
        /// Whether <paramref name="pending"/>, due to run, has yet to reach a node
        /// that has moved away since it was sent. It is put back on the clock for
        /// when it does, and its answer that much later again, since the answer has
        /// the same distance to come home.
        /// </summary>
        private bool StillOnItsWay(PendingCommand pending)
        {
            if (_commandDelayNow == null || _lightFactor == null)
            {
                return false;
            }
            var factorNow = _lightFactor();
            // Up and down take the same time, so the answer's leg is the delay the command was timed by.
            var more = LightTime.StillToGo(
                pending.ConfirmUt - pending.ExecuteUt, pending.LightFactor ?? factorNow, _commandDelayNow(pending.Node, pending.Vantage, pending.Craft), factorNow);
            if (more <= 0.0)
            {
                return false;
            }
            lock (_commandsGate)
            {
                pending.ExecuteUt += more;
                pending.ConfirmUt += 2 * more;
            }
            ScheduleCommand(pending);
            return true;
        }

        /// <summary>
        /// Expected wall-clock (UT) duration of a full command round trip
        /// between <paramref name="vantage"/> and <paramref name="node"/>:
        /// uplink + downlink, i.e. twice the one-way delay.
        /// </summary>
        public double RoundTripEta(string node, string vantage)
        {
            return 2 * _network.DelayTo(vantage, node);
        }

        /// <summary>
        /// Dispatch a command from <paramref name="vantage"/> to
        /// <paramref name="node"/>. Symmetric uplink/downlink: the command
        /// travels uplink and executes at <c>t0 + up</c>, then the
        /// confirmation travels downlink and is delivered at
        /// <c>t0 + up + down</c> (<c>up == down ==
        /// network.DelayTo(vantage, node)</c>).
        ///
        /// Honest silence on loss: if <paramref name="node"/> is unreachable
        /// from <paramref name="vantage"/> at dispatch time, the command is
        /// dropped entirely: the handler never runs and
        /// <paramref name="onResponse"/> never fires. The client is expected
        /// to infer loss via ETA timeout rather than an explicit error
        /// response.
        ///
        /// <para>Reachability of the route is asked once, here, so a command
        /// dispatched into a route that dies mid-flight is not caught on the way.
        /// What is asked again is whether the node can take it when it arrives
        /// (see <see cref="SetArrivalCheck"/>): a craft whose own link is down by
        /// then, out of contact or unpowered, never receives it. One that has moved
        /// away receives it when its light gets there (see
        /// <see cref="SetLightTime"/>).</para>
        ///
        /// <para><paramref name="sentAtUt"/> is the instant the command left, when
        /// the caller knows a later one than the clock has reached: the clock moves
        /// only as the caller ticks it, so a command sent between two ticks would
        /// otherwise be dated at the earlier tick and execute that much early.</para>
        ///
        /// <para><paramref name="correlation"/> is saved with the command and
        /// handed back by <see cref="RestoreCommands"/>, for a dispatcher that
        /// has to find who asked once <paramref name="onResponse"/> is gone.
        /// <paramref name="craft"/> is saved the same way and handed to the
        /// command handler when the command runs.</para>
        /// </summary>
        public void DispatchCommand(
            string node,
            string requestId,
            string command,
            object? args,
            string vantage,
            Action<CommandResponse> onResponse,
            double? uplinkDelaySeconds = null,
            string correlation = "",
            string label = "",
            string topic = "",
            string? craft = null,
            long sendOrder = 0,
            double? sentAtUt = null)
        {
            if (!_network.Reachable(vantage, node))
            {
                return;
            }

            // uplinkDelaySeconds is a C#-ONLY extension (no TS reference, same
            // class as ResetTimeline / the ReliableOrdered lane): the caller
            // can override the one-way delay with a LIVE value, the host's
            // signal delay: so a delayed command reaches the craft at
            // t0 + signalDelay, symmetric with the downlink reveal gate, rather
            // than the fixed network hop. Omitted (every golden-fixture call
            // site) ⇒ the historical _network.DelayTo, byte-for-byte unchanged.
            var up = uplinkDelaySeconds ?? _network.DelayTo(vantage, node);
            var down = up;
            var t0 = sentAtUt ?? _clock.Now();
            var executeUt = t0 + up;
            var confirmUt = executeUt + down;

            var pending = new PendingCommand
            {
                RequestId = requestId,
                Node = node,
                Command = command,
                Args = args,
                Vantage = vantage,
                ExecuteUt = executeUt,
                ConfirmUt = confirmUt,
                Correlation = correlation,
                Label = label,
                Topic = topic,
                Craft = craft,
                LightFactor = _lightFactor?.Invoke(),
                OnResponse = onResponse,
            };
            lock (_commandsGate)
            {
                pending.Sent = sendOrder != 0 ? sendOrder : ++_sent;
                _pendingCommands[requestId] = pending;
            }

            ScheduleCommand(pending);
        }

        /// <summary>
        /// Schedules the execute-then-confirm pair for an already-recorded
        /// <see cref="PendingCommand"/>, or the confirm alone for one that has
        /// already run. Shared by <see cref="DispatchCommand"/> and
        /// <see cref="RestoreCommands"/> so the execute@ExecuteUt /
        /// confirm@ConfirmUt behavior has one home.
        /// </summary>
        private void ScheduleCommand(PendingCommand pending)
        {
            if (pending.Ran)
            {
                ScheduleConfirm(pending);
                return;
            }
            pending.CancelExecute = _clock.Schedule(pending.ExecuteUt, () =>
            {
                if (_landsOnArrival != null && !_landsOnArrival(pending.Node, pending.Vantage))
                {
                    lock (_commandsGate)
                    {
                        _pendingCommands.Remove(pending.RequestId);
                    }
                    _lostOnArrival?.Invoke(pending.RequestId);
                    return;
                }
                if (StillOnItsWay(pending))
                {
                    return;
                }
                var result = _commandHandler(
                    pending.Command, pending.Args, pending.Node, pending.Vantage, pending.Craft);
                lock (_commandsGate)
                {
                    pending.Result = result;
                    pending.Ran = true;
                }
                if (_answerComesBack != null && !_answerComesBack(pending.Node, pending.Vantage, pending.Craft))
                {
                    lock (_commandsGate)
                    {
                        _pendingCommands.Remove(pending.RequestId);
                    }
                    _lostOnArrival?.Invoke(pending.RequestId);
                    return;
                }
                ScheduleConfirm(pending);
            });
        }

        private void ScheduleConfirm(PendingCommand pending)
        {
            pending.CancelConfirm = _clock.Schedule(pending.ConfirmUt, () =>
            {
                // Remove before invoking the callback: a re-entrant
                // SnapshotCommands() from inside onResponse must not see
                // an already-confirmed command as still in flight.
                lock (_commandsGate)
                {
                    _pendingCommands.Remove(pending.RequestId);
                }
                pending.OnResponse(CommandResponseFor(
                    pending.RequestId,
                    pending.Result,
                    pending.Node,
                    pending.Vantage,
                    pending.ExecuteUt,
                    pending.ConfirmUt));
            });
        }

        /// <summary>
        /// C#-ONLY addition (no TS reference), for the M5b quicksave
        /// UT-rewind fix: call this when the caller's own tick UT goes
        /// backward (an F9 quickload) rather than merely pausing or
        /// time-warping. See <c>Gonogo.KSP.GonogoBodiesServer.CourierLoop</c>
        /// (paired 1:1 with <c>Sitrep.Host.IntegrationTests.ReplayBodiesServer.CourierLoop</c>)
        /// for the call site that detects the backward tick and invokes this
        /// before recording at the new UT.
        ///
        /// Drops every in-flight command (<see cref="_pendingCommands"/>)
        /// and resets <see cref="_clock"/> to <paramref name="ut"/> via
        /// <see cref="IClock.Reset"/> -- which also drops every scheduled
        /// stream delivery, since <see cref="Record"/> and
        /// <see cref="SubscribeStream"/> both schedule deliveries on that
        /// same Clock's pending-callback list. Both are abandoned
        /// pre-quickload-timeline state that must never fire. What a load's
        /// save held goes back afterwards, through <see cref="RestoreCommands"/>.
        ///
        /// Deliberately does not touch <see cref="_subscribers"/>: the WS
        /// clients are still connected and still want their stream: only the
        /// in-flight deliveries scheduled against the old timeline are
        /// abandoned, not the subscriptions themselves. The caller is
        /// expected to immediately follow this with a normal
        /// <see cref="Record"/> at the new UT so the stream resumes there
        /// for every surviving subscriber.
        ///
        /// Also resets every node's <see cref="Archive"/> (see
        /// <see cref="Archive.ResetTimeline"/>): dropping this method's own
        /// pending callbacks is not enough on its own: the archive's
        /// per-(topic, vantage) cursor is a separate piece of state that
        /// survives a bare <see cref="IClock.Reset"/>, and its monotonic
        /// "never rewinds" clamp (valid only within one timeline) would
        /// otherwise keep pinning every post-reset read to the abandoned
        /// timeline's peak, serving stale data (or, once no sample above
        /// that pinned peak survives a prune, freezing outright) forever.
        /// This is what makes a rewind fully clean rather than merely
        /// stopping the wedge.
        ///
        /// Also prunes <see cref="_stickyKeyframes"/> the same way (a sticky
        /// keyframe recorded on the abandoned timeline, at a UT ahead of the
        /// rewind target, must never leak to a late subscriber's catch-up
        /// post-rewind: the same forever-erased guarantee
        /// <see cref="Archive.ResetTimeline"/> gives ordinary archived
        /// samples).
        /// </summary>
        /// <returns>What had been recorded by <paramref name="ut"/> and was sent only after it, taken back out of the archives for the caller to owe again.</returns>
        public IReadOnlyList<UndoneArrival> ResetTimeline(double ut)
        {
            // Bump FIRST: every sample recorded from here on (the caller's
            // own immediately-following Record on the new timeline) must
            // carry the NEW epoch, and BroadcastTimelineReset-style
            // announcements built from CurrentEpoch right after this call
            // returns must already see it too.
            _epoch++;
            _lastResetUt = ut;
            _subjectChangedUt.Clear();
            lock (_commandsGate)
            {
                _pendingCommands.Clear();
            }
            // The clock drops every scheduled callback below, so nothing that was
            // owed on the abandoned timeline will ever be asked for. Left in place
            // it would hold retention at a scene no longer reachable, for the rest
            // of the run.
            _owedScenes.Clear();
            _deliveries.Clear();
            _awaitingHandOver.Clear();
            _shortenings.Clear();
            _deliveriesFired = 0;
            _newestDelivered.Clear();
            // UT has moved backwards, so a schedule set on the abandoned timeline
            // would sit in the future and suppress pruning for the rest of the run.
            _nextPruneUt = double.NegativeInfinity;
            var undone = new List<UndoneArrival>();
            foreach (var entry in _archives)
            {
                undone.AddRange(entry.Value.ResetTimeline(ut).Select(u => new UndoneArrival(entry.Key, u.Topic, u.Vantage, u.Sample, u.Journey)));
            }
            foreach (var stickyByTopic in _stickyKeyframes.Values)
            {
                foreach (var topic in new List<string>(stickyByTopic.Keys))
                {
                    if (stickyByTopic[topic].ValidAt > ut)
                    {
                        stickyByTopic.Remove(topic);
                    }
                }
            }
            // A gap is a statement about one abandoned timeline's record; the
            // sample it was pinned to is gone with the rewind, so nothing could
            // ever match it again. Dropped whole rather than pruned by UT, the
            // same treatment the reveal buffer gets in ChannelEngine.ProcessTick.
            _gapOpeningSample.Clear();
            /*
             * A route lost on the abandoned timeline is still lost, but the instant
             * it was lost at is later than anything the new timeline will record
             * for a while. Left as it is, the route's return would send nothing of
             * what was recorded in between.
             */
            foreach (var pair in _routeless.Keys.ToList())
            {
                if (_routeless[pair] > ut)
                {
                    _routeless[pair] = ut;
                }
            }
            // Its scheduled deliveries go with the clock below, so nothing is in flight.
            _addressed.Clear();
            // Same reasoning one layer over: a break is a statement about the
            // abandoned timeline, and left in place it would go on dooming light
            // sent before it on a timeline where the relay is still alive. See
            // INetwork.ForgetDrops.
            _network.ForgetDrops();
            foreach (var subscriber in _subscribers.Values.SelectMany(byTopic => byTopic.Values).SelectMany(subs => subs))
            {
                subscriber.Read.RewindTo(ut);
            }
            _clock.Reset(ut);
            return undone;
        }

        /// <summary>
        /// Record that the link between <paramref name="vantage"/> and
        /// <paramref name="node"/> has been down since <paramref name="sinceUt"/>.
        /// Idempotent (a later call overwrites the recorded since-UT).
        ///
        /// <para>C#-ONLY, no TS reference. <c>Sitrep.Host.ChannelEngine</c> calls
        /// <see cref="MarkSubjectLinkDown"/> instead; reach for this one directly
        /// only where a single (node, vantage) pair is genuinely the subject,
        /// which nothing in production is yet. Where this and a subject mark
        /// are both set, this one's since-UT wins; <see cref="MarkLinkUp"/> does
        /// not lift a subject mark.</para>
        /// </summary>
        public void MarkLinkDown(string node, string vantage, double sinceUt)
        {
            if (!_linkDownSince.TryGetValue(node, out var byVantage))
            {
                byVantage = new Dictionary<string, double>();
                _linkDownSince[node] = byVantage;
            }
            byVantage[vantage] = sinceUt;
        }

        /// <summary>Companion of <see cref="MarkLinkDown"/>: marks the link between <paramref name="vantage"/> and <paramref name="node"/> as currently up (a no-op if it wasn't marked down).</summary>
        public void MarkLinkUp(string node, string vantage)
        {
            if (_linkDownSince.TryGetValue(node, out var byVantage))
            {
                byVantage.Remove(vantage);
            }
        }

        /// <summary>
        /// Mark <paramref name="node"/>'s link down since <paramref name="sinceUt"/>
        /// for every vantage, including one that has not subscribed yet: the
        /// whole-subject twin of <see cref="MarkLinkDown"/>. Idempotent (a later
        /// call overwrites the recorded since-UT).
        ///
        /// <para>A blackout is a fact about the subject, not about one observer's
        /// choice of vantage, and the caller that knows about it
        /// (<c>Sitrep.Host.ChannelEngine</c>'s reveal gate) is keyed by node with
        /// no vantage in hand. So the mark is held against the node rather than
        /// copied onto whichever vantages subscribe at the time. A vantage that
        /// first subscribes mid-outage is served its catch-up synchronously
        /// inside <see cref="SubscribeStream"/>, before anything could mark it
        /// individually, so a mark copied onto the vantages subscribed at mark
        /// time would miss it and send its pre-outage sample out
        /// <see cref="Staleness.Fresh"/>.</para>
        ///
        /// <para>A per-vantage mark from <see cref="MarkLinkDown"/> is consulted
        /// first by <see cref="ResolveStaleness"/>, so the axis stays available to
        /// a future relay where one vantage can hear a craft another cannot.</para>
        /// </summary>
        public void MarkSubjectLinkDown(string node, double sinceUt)
        {
            _subjectLinkDownSince[node] = sinceUt;
        }

        /// <summary>Companion of <see cref="MarkSubjectLinkDown"/>: every vantage's link to <paramref name="node"/> is up again, lifting per-vantage marks on it too.</summary>
        public void MarkSubjectLinkUp(string node)
        {
            _subjectLinkDownSince.Remove(node);
            _linkDownSince.Remove(node);
        }

        /// <summary>
        /// Deliver a span of samples the subject recorded while out of contact,
        /// as one dump transmitted from <paramref name="dumpedAtUt"/>: the
        /// reacquisition instant, in the subject's own UT.
        ///
        /// <para>Each subscriber's copy is scheduled at
        /// <c>dumpedAtUt + DelayTo(vantage, node)</c>, so the dump arrives at the
        /// signal delay of the reacquisition geometry rather than the geometry at
        /// loss of signal. That is the whole point of routing it through here:
        /// the two differ by however far the craft moved during the outage, and
        /// the recording did not travel until the link came back.</para>
        ///
        /// <para>Every delivered sample keeps its own <c>ValidAt</c> (the instant
        /// it describes) and is stamped <see cref="Staleness.Recorded"/> with
        /// <c>DeliveredAt</c> = its real arrival. Both matter to a client:
        /// <c>DeliveredAt</c> drives the heartbeat tracker and the
        /// <c>ViewClock</c>'s UT-to-wall anchor, and a dump stamped with
        /// <c>validAt + delay</c> would walk both of those backwards.</para>
        ///
        /// <para>The samples are archived at arrival, inside the scheduled
        /// callback, never at schedule time. Archiving on the way in would let a
        /// vantage that subscribes during the flight time read a blackout sample
        /// through <see cref="Archive.ReadAtVantage"/> before the dump carrying it
        /// has landed, which is a reveal leak of exactly the kind the reveal gate
        /// exists to prevent.</para>
        ///
        /// <para>Forwards each captured sample rather than re-reading the archive
        /// at fire time, the <see cref="Delivery.ReliableOrdered"/> discipline and
        /// for a stronger version of the same reason: a state re-read at one scene
        /// would coalesce the whole dump to its newest sample, which is precisely
        /// the outage window being deleted again one layer down.</para>
        ///
        /// <para><paramref name="gapSinceUt"/> rides the first sample of the dump
        /// (see <see cref="Meta.GapSinceUt"/>): non-null when the recording
        /// overran its storage bound and its oldest span is missing.</para>
        ///
        /// <para><paramref name="readAboardBy"/> names, for each sample, the
        /// vantage that read it live as it was taken, or null where none did. A
        /// subscriber there that has it already is not sent the sample again, and
        /// one that subscribed since and was never handed it is.</para>
        /// </summary>
        public void ReplayRecorded(
            string node,
            string topic,
            IReadOnlyList<ArchiveSample> samples,
            double dumpedAtUt,
            double? gapSinceUt = null,
            string? takenBy = null,
            IReadOnlyList<string?>? readAboardBy = null)
        {
            if (samples.Count == 0)
            {
                return;
            }
            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subs))
            {
                return;
            }
            samples = WithSampleIds(node, samples);

            // The reacquisition geometry, pinned once for the whole dump. Each
            // archived copy is stamped with its own WAIT plus that light-time
            // (see DelayStamp.Plus), so a vantage subscribing afterwards reads
            // these as having arrived when the dump landed rather than back
            // inside the outage they describe.
            var dumpStamp = _network.StampFor(node);

            var archived = false;
            foreach (var subscriber in new List<Subscriber>(subs))
            {
                var fireUt = dumpedAtUt + dumpStamp.For(subscriber.Vantage);
                if (double.IsPositiveInfinity(fireUt))
                {
                    continue;
                }
                _clock.Schedule(fireUt, () =>
                {
                    // The whole dump left the node at dumpedAtUt, so one break
                    // catches all of it or none of it (INetwork.DropPath). A
                    // dump that never arrived does not become readable history
                    // either, so this refuses the archiving as well as the
                    // delivery.
                    if (_network.Lost(node, dumpedAtUt))
                    {
                        return;
                    }
                    if (!archived)
                    {
                        // Archived once, at the first arrival: the dump becomes
                        // readable history the moment any vantage has it, and
                        // re-archiving per subscriber would duplicate every
                        // sample in the node's archive.
                        archived = true;
                        var archive = ArchiveFor(node);
                        for (var i = 0; i < samples.Count; i++)
                        {
                            var sample = samples[i];
                            archive.Record(
                                topic,
                                sample.Value,
                                sample.ValidAt,
                                sample.Epoch,
                                dumpStamp.Plus(dumpedAtUt - sample.ValidAt, takenBy, readAboardBy?[i]),
                                sample.SampleId);
                        }
                    }
                    if (!subs.Contains(subscriber))
                    {
                        return;
                    }
                    foreach (var (i, gap) in subscriber.Lacks(samples, readAboardBy, gapSinceUt, dumpedAtUt))
                    {
                        subscriber.OnData(StreamDataFor(node, topic, subscriber.Vantage, samples[i], fireUt, Staleness.Recorded, gap));
                    }
                });
            }
        }

        /// <summary>Whether the archive of <paramref name="node"/> still holds what <paramref name="topic"/> said of <paramref name="validAtUt"/>.</summary>
        public bool Holds(string node, string topic, double validAtUt) =>
            ArchiveFor(node).Samples(topic).Any(sample => sample.ValidAt == validAtUt);

        /// <summary>The instant of the newest sample of <paramref name="topic"/> the archive of <paramref name="node"/> holds from before <paramref name="ut"/>, or null when it holds none.</summary>
        public double? LastHeldBefore(string node, string topic, double ut)
        {
            if (!_archives.TryGetValue(node, out var archive))
            {
                return null;
            }
            double? last = null;
            foreach (var sample in archive.Samples(topic))
            {
                if (sample.ValidAt < ut && !(sample.ValidAt <= last))
                {
                    last = sample.ValidAt;
                }
            }
            return last;
        }

        /// <summary>Whether <paramref name="vantage"/> has been handed the held sample <paramref name="sampleId"/> (see <see cref="Archive.HasReached"/>).</summary>
        public bool HasReached(string node, string topic, long sampleId, double validAtUt, string vantage) =>
            _archives.TryGetValue(node, out var archive) && archive.HasReached(topic, sampleId, validAtUt, vantage);

        /// <summary>
        /// Deliver a span of samples that reached command centre
        /// <paramref name="vantage"/> by travelling the network, to the subscribers
        /// at that centre and to nobody else, stamped
        /// <see cref="Staleness.Recorded"/> with <paramref name="arrivedAtUt"/> as
        /// the instant each arrived.
        ///
        /// <para>The signal delay and any waiting at a relay are already in
        /// <paramref name="arrivedAtUt"/>, so no ledger delay is added here. The
        /// samples are archived once, at arrival, under a stamp that says when this
        /// centre received them and no other has: the archive is one per craft and
        /// every centre reads it, so a sample that reached home an hour before it
        /// reaches a distant centre must not be served to that centre first (see
        /// <see cref="DelayStamp.IsDeliveryIndexed"/>).</para>
        ///
        /// <para><paramref name="journeys"/> gives the hops that brought each
        /// sample here. A <see cref="ResetTimeline"/> hands a sample that carries it
        /// back to the caller, and leaves one that does not to arrive as it did.</para>
        ///
        /// <para><paramref name="readAboardBy"/> names, for each sample, the vantage that
        /// read it live as it was taken, or null. Where that is
        /// <paramref name="vantage"/>, a subscriber is sent only what it has not read,
        /// and the archive already says when the sample reached it.</para>
        ///
        /// <para>C#-ONLY, like <see cref="ReplayRecorded"/>'s per-vantage stamps.</para>
        /// </summary>
        public void ReplayRecordedTo(
            string node,
            string topic,
            string vantage,
            IReadOnlyList<ArchiveSample> samples,
            double arrivedAtUt,
            double? gapSinceUt = null,
            string? takenBy = null,
            IReadOnlyList<IReadOnlyList<SpanHop>>? journeys = null,
            IReadOnlyList<string?>? readAboardBy = null)
        {
            if (samples.Count == 0)
            {
                return;
            }
            samples = WithSampleIds(node, samples);
            var subscribers = new List<Subscriber>();
            if (_subscribers.TryGetValue(node, out var byTopic) && byTopic.TryGetValue(topic, out var subs))
            {
                foreach (var subscriber in subs)
                {
                    if (string.Equals(subscriber.Vantage, vantage, StringComparison.Ordinal))
                    {
                        subscribers.Add(subscriber);
                    }
                }
            }

            _clock.Schedule(arrivedAtUt, () =>
            {
                var archive = ArchiveFor(node);
                for (var i = 0; i < samples.Count; i++)
                {
                    if (readAboardBy?[i] == vantage)
                    {
                        continue;
                    }
                    var sample = samples[i];
                    var stamp = DelayStamp.DeliveredTo(vantage, arrivedAtUt - sample.ValidAt, takenBy, journeys?[i], readAboardBy?[i]);
                    archive.Record(topic, sample.Value, sample.ValidAt, sample.Epoch, stamp, sample.SampleId);
                }
                _recordsSincePrune += samples.Count;
                foreach (var subscriber in subscribers)
                {
                    if (!_subscribers.TryGetValue(node, out var live) || !live.TryGetValue(topic, out var current) || !current.Contains(subscriber))
                    {
                        continue;
                    }
                    archive.NoteRead(topic, vantage, samples[samples.Count - 1].ValidAt);
                    foreach (var (i, gap) in subscriber.Lacks(samples, readAboardBy, gapSinceUt, arrivedAtUt))
                    {
                        subscriber.OnData(StreamDataFor(node, topic, subscriber.Vantage, samples[i], arrivedAtUt, Staleness.Recorded, gap));
                    }
                }
            });
        }

        /// <summary>
        /// Record a SCET-stamped sample and schedule its delayed delivery to
        /// every current subscriber.
        ///
        /// <para><paramref name="delivery"/> selects the scheduled-delivery
        /// lane (a C#-ONLY addition, no TS reference, same class of
        /// extension as <see cref="ResetTimeline"/>/<see cref="Archive.Snapshot"/>).
        /// <see cref="Delivery.LossyLatest"/> (the default, and every existing
        /// call site incl. the golden-fixture conformance tests) keeps the
        /// exact historical behaviour: each scheduled delivery RE-READS the
        /// archive at fire time via <see cref="Deliver"/>/<see cref="Archive.ReadAtInstant"/>,
        /// resolving to the latest sample with <c>ValidAt &lt;= scene</c>,
        /// correct coalescing for a state topic (the scene is this sample's own
        /// ValidAt, from the delay stamped into the closure here, so several
        /// samples sharing a ValidAt still collapse to the latest). <see cref="Delivery.ReliableOrdered"/>
        /// instead forwards the exact sample captured at schedule time,
        /// exactly once, in record order: the right semantics for a
        /// cursor-relative ordered diff stream (the kOS terminal), where two
        /// frames sharing a <c>ValidAt</c> must both be delivered rather than
        /// the earlier one being coalesced away by the state re-read. Delay,
        /// scheduling (<c>fireUt = validAt + delay</c>), and the rewind/
        /// quickload drop semantics are identical across both lanes, only
        /// what the scheduled callback delivers differs.</para>
        ///
        /// <para><paramref name="isKeyframe"/>: a C#-ONLY addition, no TS
        /// reference (same class as <paramref name="delivery"/> above),
        /// flags this sample as a self-contained sticky catch-up baseline for
        /// <paramref name="topic"/> (see <see cref="_stickyKeyframes"/> and
        /// <see cref="ChannelDeclaration.IsKeyframe"/>). Defaults to
        /// <c>false</c>: every existing call site is unaffected, and the
        /// sticky cache stays permanently empty for any topic no caller ever
        /// opts in for, leaving <see cref="SubscribeStream"/>'s catch-up on
        /// its original plain-archive-read path.</para>
        /// </summary>
        public void Record(
            string node,
            string topic,
            object? value,
            double validAtUt,
            Delivery delivery = Delivery.LossyLatest,
            bool isKeyframe = false,
            double? gapSinceUt = null,
            DelayStamp? sentUnder = null,
            long? sampleId = null,
            string? gapReadAt = null)
        {
            // The delay ledger as it stands right now, pinned to this sample and
            // to every delivery scheduled from it. This is the only instant at
            // which the route the sample rides is knowable: read later, from a
            // catch-up or an in-flight reschedule, the ledger answers for a
            // route the sample never took. A caller that knows the route better
            // than the ledger does now (a craft that has just gone, whose rows
            // went with it) hands over the stamp it was last measured under.
            var stamp = sentUnder ?? _network.StampFor(node);

            var recordedId = ArchiveFor(node).Record(topic, value, validAtUt, _epoch, stamp, sampleId);
            NoteGapOpeningSample(node, topic, validAtUt, gapSinceUt, gapReadAt);

            // Bound the archives as time moves, so a long session does not make
            // every later subscribe walk the whole session to find the few samples
            // still in flight.
            if (validAtUt >= _nextPruneUt || ++_recordsSincePrune >= PruneEveryRecords)
            {
                PruneArchives();
                _nextPruneUt = validAtUt + PruneIntervalUt;
                _recordsSincePrune = 0;
            }

            if (isKeyframe)
            {
                if (!_stickyKeyframes.TryGetValue(node, out var stickyByTopic))
                {
                    stickyByTopic = new Dictionary<string, ArchiveSample>();
                    _stickyKeyframes[node] = stickyByTopic;
                }
                stickyByTopic[topic] = new ArchiveSample(value, validAtUt, _epoch, stamp, recordedId);
            }

            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subs))
            {
                return;
            }

            // Capture the epoch this sample was recorded under, for the
            // ReliableOrdered forward path (see below): mirrors what
            // Archive.Record itself stamps.
            var epoch = _epoch;

            // Snapshot the current subscriber set: later subscribes/unsubscribes
            // must not affect delivery of this already-recorded sample.
            foreach (var subscriber in new List<Subscriber>(subs))
            {
                // The delay this sample is SENT under. Captured once here and
                // carried into the delivery closure: it is a property of this
                // sample's journey, not a question to re-ask the ledger when it
                // lands (see Deliver()).
                var delay = stamp.For(subscriber.Vantage);
                if (double.IsPositiveInfinity(delay))
                {
                    // No route from this node to that vantage when the sample
                    // left, so it never arrives there.
                    continue;
                }
                // Capture this delivery's own fire-UT now: under a single large
                // AdvanceTo() jump, several deliveries can drain in the same
                // batch, and each must read/report its own arrival time rather
                // than whatever clock.Now() happens to be when it fires (see
                // Deliver()).
                var fireUt = validAtUt + delay;
                if (delivery == Delivery.ReliableOrdered)
                {
                    // Ordered-diff lane: forward THIS specific sample, once, in
                    // record order: not a fire-time archive re-read (which
                    // would coalesce same-ValidAt frames to the latest). The
                    // captured value/validAt/epoch are pinned in the closure so
                    // the delivery is independent of any later Record on the
                    // same topic. A rewind still drops this scheduled callback
                    // wholesale (ManualClock.Reset), exactly as the re-read lane
                    // would have returned nothing for an abandoned sample.
                    var forwarded = new ArchiveSample(value, validAtUt, epoch, stamp, recordedId);
                    // Owed until it lands, so a prune keeps the archive's copy
                    // of a sample a delayed vantage has not yet received.
                    NoteOwedScene(node, topic, validAtUt);
                    ScheduleDelivery(fireUt, fireAt =>
                    {
                        ClearOwedScene(node, topic, validAtUt);
                        if (!subs.Contains(subscriber))
                        {
                            return;
                        }
                        DeliverSample(node, topic, subscriber, forwarded, fireAt);
                    }, node, topic);
                }
                else
                {
                    NoteOwedScene(node, topic, validAtUt);
                    ScheduleDelivery(fireUt, fireAt =>
                    {
                        ClearOwedScene(node, topic, validAtUt);
                        if (!subs.Contains(subscriber))
                        {
                            // Unsubscribed before the delivery fired.
                            return;
                        }
                        if (stamp.IncludesWait && SupersededOnArrival(node, topic, validAtUt, subscriber.Vantage, fireAt))
                        {
                            DeliverSample(node, topic, subscriber, new ArchiveSample(value, validAtUt, epoch, stamp, recordedId), fireAt, Staleness.Recorded);
                            return;
                        }
                        Deliver(node, topic, subscriber, fireAt, delay, sampleInstant: validAtUt);
                    }, node, topic);
                }
            }
        }

        /// <summary>
        /// Record a reading that is stated some time after the instant it is of, on
        /// a <see cref="Delivery.LossyLatest"/> topic.
        ///
        /// <para>A vantage the reading is still crossing to gets it when it is due,
        /// as from <see cref="Record"/>. A vantage it was due at already gets it now:
        /// that is the arrival it is stamped with, and it is
        /// <see cref="Staleness.Recorded"/> when a later reading is there before it,
        /// so a client never takes the instant it was due for the game's present.</para>
        /// </summary>
        public void RecordStatedLater(string node, string topic, object? value, double validAtUt, DelayStamp sentUnder)
        {
            var sampleId = ArchiveFor(node).Record(topic, value, validAtUt, _epoch, sentUnder);
            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subs))
            {
                return;
            }
            var sample = new ArchiveSample(value, validAtUt, _epoch, sentUnder, sampleId);
            var now = _clock.Now();
            foreach (var subscriber in new List<Subscriber>(subs))
            {
                var delay = sentUnder.For(subscriber.Vantage);
                if (double.IsPositiveInfinity(delay))
                {
                    continue;
                }
                var dueUt = validAtUt + delay;
                var overdue = dueUt < now;
                NoteOwedScene(node, topic, validAtUt);
                ScheduleDelivery(overdue ? now : dueUt, fireAt =>
                {
                    ClearOwedScene(node, topic, validAtUt);
                    if (!subs.Contains(subscriber))
                    {
                        return;
                    }
                    if ((overdue || sentUnder.IncludesWait) && SupersededOnArrival(node, topic, validAtUt, subscriber.Vantage, fireAt))
                    {
                        DeliverSample(node, topic, subscriber, sample, fireAt, Staleness.Recorded);
                        return;
                    }
                    Deliver(node, topic, subscriber, fireAt, delay, sampleInstant: validAtUt);
                }, node, topic);
            }
        }

        /// <summary>
        /// Record a sample addressed to <paramref name="audience"/> alone, timed
        /// from <paramref name="fromNode"/> rather than from the node it is
        /// subscribed under.
        ///
        /// <para>The shape of something one party says to others: it crosses from
        /// where it was said to each listener at that pair's signal delay, and a
        /// vantage outside the audience is never delivered it on any path. Each
        /// sample is forwarded once, in record order, as the
        /// <see cref="Delivery.ReliableOrdered"/> lane does. A subscriber that
        /// arrives while a sample is still crossing to it gets that sample when
        /// it lands; one that arrives afterwards does not, because a
        /// transmission is not state and there is no latest value to catch up
        /// on.</para>
        /// </summary>
        public void RecordAddressed(
            string node,
            string topic,
            object? value,
            double validAtUt,
            string fromNode,
            IEnumerable<string> audience) =>
            RecordAddressed(node, topic, value, validAtUt, _network.StampFor(fromNode), audience);

        /// <summary>
        /// As <see cref="RecordAddressed(string, string, object?, double, string, IEnumerable{string})"/>,
        /// for a sample whose journey to each listener the caller already knows:
        /// it arrives at each vantage <paramref name="stamp"/> says, after
        /// <paramref name="validAtUt"/>, rather than at the ledger's signal delay
        /// from a node.
        ///
        /// <para>For something that is not said across a distance at the moment
        /// it is recorded. A command centre's own reckoning is no distance from
        /// that centre, and a report that has already crossed the network
        /// arrives when it landed, however long ago it was true.</para>
        /// </summary>
        public void RecordAddressed(
            string node,
            string topic,
            object? value,
            double validAtUt,
            DelayStamp stamp,
            IEnumerable<string> audience)
        {
            var addressed = new AddressedSample
            {
                Sample = new ArchiveSample(value, validAtUt, _epoch, stamp, ArchiveFor(node).ClaimSampleId()),
                Audience = new HashSet<string>(audience, StringComparer.Ordinal),
            };
            addressed.LastFireUt = validAtUt;
            foreach (var vantage in addressed.Audience)
            {
                addressed.LastFireUt = Math.Max(addressed.LastFireUt, validAtUt + stamp.For(vantage));
            }

            var inFlight = AddressedFor(node, topic);
            inFlight.RemoveAll(held => held.LastFireUt < _clock.Now());
            inFlight.Add(addressed);

            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subs))
            {
                return;
            }
            foreach (var subscriber in new List<Subscriber>(subs))
            {
                ScheduleAddressed(node, topic, subs, subscriber, addressed);
            }
        }

        private List<AddressedSample> AddressedFor(string node, string topic)
        {
            if (!_addressed.TryGetValue(node, out var byTopic))
            {
                byTopic = new Dictionary<string, List<AddressedSample>>();
                _addressed[node] = byTopic;
            }
            if (!byTopic.TryGetValue(topic, out var list))
            {
                list = new List<AddressedSample>();
                byTopic[topic] = list;
            }
            return list;
        }

        private void ScheduleAddressed(
            string node,
            string topic,
            HashSet<Subscriber> subs,
            Subscriber subscriber,
            AddressedSample addressed)
        {
            if (!addressed.Audience.Contains(subscriber.Vantage))
            {
                return;
            }
            var fireUt = addressed.Sample.ValidAt + addressed.Sample.Stamp!.For(subscriber.Vantage);
            ScheduleDelivery(fireUt, fireAt =>
            {
                if (!subs.Contains(subscriber))
                {
                    return;
                }
                subscriber.OnData(StreamDataFor(node, topic, subscriber, addressed.Sample, fireAt, isCatchUp: false));
            });
        }

        /// <summary>
        /// Subscribe a Vantage to a (node, topic) stream. Immediately
        /// delivers a catch-up of the latest already-arrived value (if any),
        /// schedules delivery of every sample still in flight to this
        /// vantage (recorded before the subscribe but not yet arrived), then
        /// returns an unsubscribe function.
        /// </summary>
        /// <param name="reader">Who is reading, for one that subscribes again and keeps what it was sent before; null for one that starts with nothing.</param>
        public Action SubscribeStream(string node, string topic, string vantage, Action<StreamData> onData, StreamReader? reader = null)
        {
            var subscriber = new Subscriber { Vantage = vantage, OnData = onData, Read = (reader ?? new StreamReader()).At(topic, vantage) };

            if (!_subscribers.TryGetValue(node, out var byTopic))
            {
                byTopic = new Dictionary<string, HashSet<Subscriber>>();
                _subscribers[node] = byTopic;
            }
            if (!byTopic.TryGetValue(topic, out var subs))
            {
                subs = new HashSet<Subscriber>();
                byTopic[topic] = subs;
            }
            subs.Add(subscriber);

            // The live ledger is the FALLBACK only, for a sample that carries no
            // record-time stamp of its own (Archive-level recording, which is
            // the golden-fixture conformance path). Everything recorded through
            // this Courier answers from its own stamp instead.
            var liveDelay = _network.DelayTo(vantage, node);
            var now = _clock.Now();
            subscriber.Read.Listen(now);
            var archived = ArchiveFor(node).Samples(topic);

            // Catch-up: deliver whatever has already "arrived" at this
            // vantage. isCatchUp:true is the ONLY delivery site that may
            // stamp Staleness other than Fresh (see ResolveStaleness), a
            // late/reconnecting subscriber served an archived sample from
            // before a gap, per the M2 design's server-stampable half of
            // the staleness model.
            //
            // Sticky-keyframe override (C#-ONLY, no TS reference: see
            // _stickyKeyframes' doc comment): if this topic has an opted-in
            // sticky keyframe, catch-up on THAT specifically rather than
            // Archive's plain "latest recorded sample" read. For a
            // cursor-relative diff stream, the two can diverge, the latest
            // recorded sample may be an ordinary incremental diff (recorded
            // after the last keyframe, while some earlier subscriber was
            // watching), which has no baseline for a brand-new subscriber to
            // apply it to. The sticky cache is only ever populated with
            // already-Record()ed (i.e. already past whatever reveal gate the
            // caller runs) samples, so this is never a "reveal early" leak,
            // see Record's isKeyframe parameter.
            if (_stickyKeyframes.TryGetValue(node, out var stickyByTopic) && stickyByTopic.TryGetValue(topic, out var sticky))
            {
                subscriber.NoteHanded(sticky);
                subscriber.OnData(StreamDataFor(node, topic, subscriber, sticky, now, isCatchUp: true));
            }
            else
            {
                /*
                 * Which sample has genuinely reached this vantage by now, asked
                 * of each sample's own record-time stamp rather than of the
                 * ledger. "now minus whatever the delay currently is" is only
                 * the same question while the route has held still: after a
                 * reroute onto a SHORTER path it resolves to a sample whose
                 * light cannot have arrived yet, which is a future leak, and
                 * after a reroute onto a LONGER one it resolves behind samples
                 * the vantage already holds.
                 *
                 * Among those the one made last is what the vantage holds, see
                 * LastMadeOfWhatHasArrived. The two checks below ask the same
                 * question of what the archive no longer keeps: when anything
                 * made after that sample has also reached this vantage, the
                 * sample is not its latest and nothing is handed over.
                 */
                var arrived = LastMadeOfWhatHasArrived(node, topic, archived, vantage, liveDelay, now);

                /*
                 * After a reset into a stretch this vantage's history no longer
                 * covers, the newest sample left is not what was current then. It
                 * says nothing about now, so the subscriber is handed nothing until
                 * the topic next speaks.
                 */
                if (arrived != null && ArchiveFor(node).IsMissingSince(topic, arrived.Value.ValidAt, vantage, now))
                {
                    arrived = null;
                }

                /*
                 * With nobody reading here, a nearer vantage's prune drops what was
                 * still crossing to this one. Once any of that would have arrived, the
                 * newest sample left is out of date, so nothing is handed over until a
                 * reading still kept arrives.
                 */
                if (arrived != null
                    && ArchiveFor(node).HasLostWhatReached(
                        topic, arrived.Value.ValidAt, vantage,
                        (firstUt, lastUt, stamp) =>
                            ArrivalOf(firstUt, firstUt + (stamp?.For(vantage) ?? liveDelay)) <= now
                            && !(LostInFlight(node, topic, firstUt, vantage) && LostInFlight(node, topic, lastUt, vantage))))
                {
                    arrived = null;
                }

                if (arrived != null)
                {
                    // Delivered through the stamped lane, whose scene is exactly
                    // this sample's own ValidAt, so it also moves the vantage's
                    // retention cursor the way the ledger read used to.
                    subscriber.NoteHanded(arrived.Value);
                    Deliver(
                        node,
                        topic,
                        subscriber,
                        now,
                        DelayOf(arrived.Value, vantage, liveDelay),
                        isCatchUp: true,
                        sampleInstant: arrived.Value.ValidAt);
                }
            }

            // Also schedule delivery for every sample recorded before this
            // subscribe that is still in flight (validAt + delay > now).
            // Without this, a subscriber joining mid-transit gets neither the
            // catch-up (which only returns already-arrived samples) nor a
            // record-time schedule (Record() only schedules for subscribers
            // present at the time it ran): a permanent miss. "Arrived"
            // (<= now, handled by the catch-up above) and "in flight" (> now,
            // handled here) are disjoint, so this never double-delivers.
            ScheduleInFlight(node, topic, subs, subscriber, archived, liveDelay, now);

            if (_addressed.TryGetValue(node, out var addressedByTopic)
                && addressedByTopic.TryGetValue(topic, out var inFlight))
            {
                foreach (var addressed in inFlight)
                {
                    // Arrived before this subscriber was listening: missed, as on a radio.
                    if (addressed.Sample.ValidAt + addressed.Sample.Stamp!.For(vantage) <= now)
                    {
                        continue;
                    }
                    ScheduleAddressed(node, topic, subs, subscriber, addressed);
                }
            }

            return () =>
            {
                if (subs.Remove(subscriber))
                {
                    subscriber.Read.StopListening(_clock.Now());
                }
            };
        }

        /// <summary>
        /// Schedules delivery to <paramref name="subscriber"/> of every sample in
        /// <paramref name="archived"/> that has not reached its vantage by
        /// <paramref name="now"/>, each at its own record-time delay.
        /// </summary>
        private void ScheduleInFlight(
            string node,
            string topic,
            HashSet<Subscriber> subs,
            Subscriber subscriber,
            IReadOnlyList<ArchiveSample> archived,
            double liveDelay,
            double now,
            int? beforeEpoch = null,
            double maxValidAt = double.PositiveInfinity)
        {
            var vantage = subscriber.Vantage;
            foreach (var sample in archived)
            {
                if (sample.ValidAt > maxValidAt)
                {
                    continue;
                }
                // A sample of the new timeline is already scheduled by its own record, and would arrive twice.
                if (beforeEpoch != null && sample.Epoch >= beforeEpoch.Value)
                {
                    continue;
                }
                var sampleDelay = DelayOf(sample, vantage, liveDelay);
                var stampedFireUt = sample.ValidAt + sampleDelay;
                if (double.IsPositiveInfinity(stampedFireUt))
                {
                    continue;
                }
                // A delay shortened since this was sent owes it sooner than its stamp says.
                var fireUt = ArrivalOf(sample.ValidAt, stampedFireUt);
                if (fireUt <= now)
                {
                    continue;
                }
                var owedScene = sample.ValidAt;
                NoteOwedScene(node, topic, owedScene);
                ScheduleDelivery(fireUt, fireAt =>
                {
                    ClearOwedScene(node, topic, owedScene);
                    if (!subs.Contains(subscriber))
                    {
                        return;
                    }
                    Deliver(node, topic, subscriber, fireAt, sampleDelay, sampleInstant: owedScene);
                }, node, topic);
            }
        }

        /// <summary>
        /// The delay <paramref name="sample"/>'s own journey to
        /// <paramref name="vantage"/> was sent under: its record-time stamp, or
        /// <paramref name="liveDelaySeconds"/> when it carries none.
        ///
        /// <para>An unstamped sample only reaches here from a direct
        /// <see cref="Archive.Record"/> (the golden-fixture conformance replays
        /// of the TS reference, which has no stamp concept), and falling back to
        /// the live ledger is exactly what this whole path did before stamps
        /// existed.</para>
        /// </summary>
        private static double DelayOf(ArchiveSample sample, string vantage, double liveDelaySeconds) =>
            sample.Stamp != null ? sample.Stamp.For(vantage) : liveDelaySeconds;

        /// <summary>
        /// Deliver to <paramref name="subscriber"/> as of
        /// <paramref name="fireUt"/>: the UT this delivery was scheduled to
        /// fire at (or <c>clock.Now()</c> for a synchronous catch-up).
        /// Callers must pass the delivery's own scheduled fire-UT rather than
        /// re-reading <c>clock.Now()</c>: <see cref="ManualClock.AdvanceTo"/>
        /// sets <c>Now</c> to the target UT before draining callbacks, so
        /// several deliveries firing within one AdvanceTo() call would
        /// otherwise all read the same <c>Now()</c> and compute the same
        /// scene, delivering the latest sample repeatedly and silently
        /// dropping earlier ones.
        ///
        /// <para><paramref name="stampedDelaySeconds"/> is the delay this
        /// delivery was scheduled under, captured at
        /// <see cref="Record"/>/<see cref="SubscribeStream"/> time and carried
        /// here in the closure. A scheduled delivery must pass it. The archive
        /// then resolves at <c>fireUt - stamp</c>, which is exactly the
        /// sample's own ValidAt, so what lands is what was sent, whatever the
        /// route has done since.</para>
        ///
        /// <para><c>null</c> means "there is no journey to stamp", and nothing
        /// in <see cref="Courier"/> passes it any more: the subscribe-time
        /// catch-up used to, back when it asked the ledger "what is now minus
        /// the CURRENT delay". It now picks the sample with the newest arrival
        /// off the per-sample stamps and passes <c>now - that sample's ValidAt</c>,
        /// so it lands on this same stamped lane. The parameter stays nullable
        /// for the ledger-and-cursor read itself, which is what
        /// <see cref="Archive.ReadAtVantage"/> still answers for
        /// <see cref="DelayedStateReader"/>.</para>
        ///
        /// <para>Until this stamp existed the delay was re-read from the ledger
        /// here, which assumed it was unchanged between scheduling and firing.
        /// A relay going offline while the craft reroutes breaks that
        /// assumption without ever disconnecting the craft, so the reveal gate
        /// never sees it: the tail already in flight was re-resolved against
        /// the new route's signal delay and came out skipped (shorter route) or
        /// replayed as duplicate frames with the tail lost (longer route). See
        /// <see cref="Archive.ReadAtInstant"/>.</para>
        ///
        /// <para>A sample caught by a break (<see cref="INetwork.DropPath"/>) is
        /// declined here rather than cancelled at the clock. This lane re-reads
        /// the archive at fire time anyway, so the delivery that cannot happen
        /// simply does not, which needs no cancellation plumbing and no second
        /// index of scheduled callbacks. The read runs first and is allowed to
        /// move the vantage cursor: a sample that never arrived must not be
        /// served later as a catch-up either.</para>
        /// </summary>
        private void Deliver(
            string node,
            string topic,
            Subscriber subscriber,
            double fireUt,
            double? stampedDelaySeconds,
            bool isCatchUp = false,
            double? sampleInstant = null)
        {
            var archive = ArchiveFor(node);
            var sample = stampedDelaySeconds != null
                ? archive.ReadAtInstant(
                    topic,
                    subscriber.Vantage,
                    sampleInstant ?? (fireUt - stampedDelaySeconds.Value),
                    // A delivery brought forward reads as arrived at the time it was first promised for, since the archive counts a sample as arrived by its stamp.
                    sampleInstant != null ? Math.Max(fireUt, sampleInstant.Value + stampedDelaySeconds.Value) : fireUt)
                : archive.ReadAtVantage(
                    topic, subscriber.Vantage, _network.DelayTo(subscriber.Vantage, node), fireUt);
            if (sample == null || LostInFlight(node, topic, sample.Value.ValidAt, subscriber.Vantage))
            {
                return;
            }
            // A catch-up is always served: the subscriber has been told nothing yet.
            if (NewestWins != null
                && NewestWins(topic)
                && !NoteNewestDelivered(node, topic, subscriber.Vantage, sample.Value.ValidAt)
                && !isCatchUp)
            {
                return;
            }
            subscriber.OnData(StreamDataFor(node, topic, subscriber, sample.Value, fireUt, isCatchUp));
        }

        /// <summary>
        /// Record that <paramref name="validAt"/> is about to be delivered to
        /// <paramref name="vantage"/>, and say whether it may be: false when a
        /// newer sample has already been.
        /// </summary>
        private bool NoteNewestDelivered(string node, string topic, string vantage, double validAt)
        {
            if (!_newestDelivered.TryGetValue(node, out var byTopic))
            {
                byTopic = new Dictionary<string, Dictionary<string, double>>();
                _newestDelivered[node] = byTopic;
            }
            if (!byTopic.TryGetValue(topic, out var byVantage))
            {
                byVantage = new Dictionary<string, double>();
                byTopic[topic] = byVantage;
            }
            if (byVantage.TryGetValue(vantage, out var newest) && validAt < newest)
            {
                return false;
            }
            byVantage[vantage] = validAt;
            return true;
        }

        /// <summary>
        /// Deliver the specific <paramref name="forwarded"/> sample captured
        /// when this delivery was scheduled, the <see cref="Delivery.ReliableOrdered"/>
        /// lane (see <see cref="Record"/>). Unlike <see cref="Deliver"/> this
        /// does not re-read the archive at fire time, so a burst of frames
        /// sharing a <c>ValidAt</c> each forwards its own value in record order
        /// instead of every scheduled read resolving the coalesced latest.
        /// Never a catch-up (the synchronous catch-up + in-flight reschedule in
        /// <see cref="SubscribeStream"/> deliberately stay on the re-read lane,
        /// a late joiner is reseeded, not replayed the whole diff history). Also
        /// carries a sample that waited before it was sent and was superseded on
        /// arrival, as <see cref="Staleness.Recorded"/>.
        ///
        /// <para>Declines a sample caught by a break the same way
        /// <see cref="Deliver"/> does (<see cref="INetwork.DropPath"/>). This
        /// lane pins its value in the closure rather than re-reading, so the
        /// check is the only thing standing between a doomed frame and an
        /// ordered diff stream that would apply it.</para>
        /// </summary>
        private void DeliverSample(string node, string topic, Subscriber subscriber, ArchiveSample forwarded, double fireUt, Staleness staleness = Staleness.Fresh)
        {
            if (LostInFlight(node, topic, forwarded.ValidAt, subscriber.Vantage))
            {
                return;
            }
            // Nothing is re-read here, but the vantage has now been told about
            // this scene, and retention prunes to what each vantage has been told.
            ArchiveFor(node).NoteRead(topic, subscriber.Vantage, forwarded.ValidAt);
            subscriber.OnData(StreamDataFor(node, topic, subscriber.Vantage, forwarded, fireUt, staleness, GapFor(node, topic, forwarded.ValidAt, subscriber)));
        }

        /// <summary>
        /// Whether a later reading of <paramref name="topic"/> than the one at
        /// <paramref name="validAtUt"/> has reached <paramref name="vantage"/> by
        /// <paramref name="nowUt"/>. Samples that waited before they were sent land
        /// together, and all but the newest are then history rather than the
        /// Topic's current reading.
        /// </summary>
        private bool SupersededOnArrival(string node, string topic, double validAtUt, string vantage, double nowUt)
        {
            // A wait is a difference of two instants, so arrivals meant for one instant can differ by its rounding.
            const double Rounding = 1e-6;
            var superseded = false;
            ArchiveFor(node).LookBack(topic, sample =>
            {
                if (sample.ValidAt <= validAtUt)
                {
                    return false;
                }
                superseded = sample.Stamp != null && sample.ValidAt + sample.Stamp.For(vantage) <= nowUt + Rounding;
                return !superseded;
            });
            return superseded;
        }

        private StreamData StreamDataFor(string node, string topic, Subscriber subscriber, ArchiveSample sample, double deliveredAt, bool isCatchUp)
        {
            var staleness = isCatchUp && CrossesBlackout?.Invoke(topic) != true
                ? ResolveStaleness(node, subscriber.Vantage, sample)
                : Staleness.Fresh;
            return StreamDataFor(node, topic, subscriber.Vantage, sample, deliveredAt, staleness, GapFor(node, topic, sample.ValidAt, subscriber));
        }

        /// <summary>
        /// Record that the sample at <paramref name="validAtUt"/> opens a known
        /// break in <paramref name="topic"/>'s record: see <see cref="_gapOpeningSample"/>.
        /// A <c>null</c> <paramref name="gapSinceUt"/> (every ordinary call site) records nothing.
        /// </summary>
        /// <param name="readAt">The seat of the craft the break is about, where a page that read its craft live has no break, or null.</param>
        private void NoteGapOpeningSample(string node, string topic, double validAtUt, double? gapSinceUt, string? readAt)
        {
            if (gapSinceUt == null)
            {
                return;
            }
            if (!_gapOpeningSample.TryGetValue(node, out var byTopic))
            {
                byTopic = new Dictionary<string, List<(double, double, string?)>>();
                _gapOpeningSample[node] = byTopic;
            }
            if (!byTopic.TryGetValue(topic, out var opened))
            {
                opened = new List<(double, double, string?)>();
                byTopic[topic] = opened;
            }
            opened.Add((validAtUt, gapSinceUt.Value, readAt));
            if (opened.Count > GapsKeptPerTopic)
            {
                opened.RemoveAt(0);
            }
        }

        /// <summary>
        /// <see cref="Meta.GapSinceUt"/> for the sample at <paramref name="validAtUt"/>
        /// as delivered to <paramref name="subscriber"/>, or null when it tells
        /// that subscriber of no break. A break is told on the first sample the
        /// subscriber is delivered at or after the one that opened it, running
        /// back to the earliest such break not yet told. A first delivery tells
        /// only a break opened by that very sample: the subscriber holds nothing
        /// older for a hole to run back into.
        /// </summary>
        private double? GapFor(string node, string topic, double validAtUt, Subscriber subscriber)
        {
            var toldThrough = subscriber.GapToldThrough;
            if (toldThrough != null && validAtUt <= toldThrough.Value)
            {
                return null;
            }
            subscriber.GapToldThrough = validAtUt;

            if (!_gapOpeningSample.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var opened))
            {
                return null;
            }
            double? gap = null;
            foreach (var entry in opened)
            {
                var untold = toldThrough == null
                    ? entry.ValidAt == validAtUt
                    : entry.ValidAt > toldThrough.Value && entry.ValidAt <= validAtUt;
                // A page at the seat of the craft the break is about read straight through it.
                if (untold && entry.ReadAt == subscriber.Vantage && subscriber.Read.Throughout(entry.GapSinceUt, validAtUt))
                {
                    continue;
                }
                if (untold && (gap == null || entry.GapSinceUt < gap))
                {
                    gap = entry.GapSinceUt;
                }
            }
            return gap;
        }

        /// <summary>
        /// As the <c>isCatchUp</c> overload, with the wire
        /// <see cref="Staleness"/> and <see cref="Meta.GapSinceUt"/> supplied by
        /// the caller rather than derived: the replay lane
        /// (<see cref="ReplayRecorded"/>) knows both outright, and neither is
        /// reachable from the catch-up/fresh choice the other overload makes.
        /// </summary>
        private StreamData StreamDataFor(
            string node,
            string topic,
            string vantage,
            ArchiveSample sample,
            double deliveredAt,
            Staleness staleness,
            double? gapSinceUt)
        {
            return new StreamData
            {
                Topic = topic,
                Payload = sample.Value,
                /*
                 * The epoch is the timeline now current, never the one the sample was
                 * recorded in. A reset drops everything after the instant gone back
                 * to, so whatever the archive still holds is true on the new timeline,
                 * and a client refuses a reading stamped with an older one.
                 */
                Meta = MakeMeta(node, vantage, sample.ValidAt, deliveredAt, _epoch, staleness, gapSinceUt, QualityOf(sample.Value), sample.SampleId),
            };
        }

        /// <summary>
        /// The quality a payload states for its own subject (its <c>meta.quality</c>),
        /// carried onto the envelope, because the envelope is the one a client reads.
        /// Null for a payload that states none.
        /// </summary>
        internal static Quality? QualityOf(object? payload)
        {
            if (payload is IDictionary<string, object?> fields
                && fields.TryGetValue("meta", out var meta)
                && meta is IDictionary<string, object?> metaFields
                && metaFields.TryGetValue("quality", out var quality))
            {
                switch (quality)
                {
                    case Quality typed:
                        return typed;
                    case int raw when Enum.IsDefined(typeof(Quality), raw):
                        return (Quality)raw;
                }
            }
            return null;
        }

        /// <summary>
        /// Resolves the wire <see cref="Staleness"/> for a CATCH-UP delivery
        /// only (see <see cref="Deliver"/>'s <c>isCatchUp</c> parameter and
        /// <see cref="SubscribeStream"/>'s doc comment): every other
        /// delivery stays <see cref="Staleness.Fresh"/> unconditionally.
        /// Consults <see cref="MarkLinkDown"/>/<see cref="MarkLinkUp"/>'s
        /// per-(node, vantage) state first, then
        /// <see cref="MarkSubjectLinkDown"/>'s per-node state, which the blackout
        /// authority in <c>Sitrep.Host.ChannelEngine.SetSubjectConnected</c>
        /// drives: no link
        /// marked down -> Fresh (the served sample
        /// is, by construction of <see cref="Archive.ReadAtVantage"/>, always
        /// the freshest available as of this vantage's scene, an old
        /// <c>validAt</c> on a change-gated channel is fresh, never inferred
        /// stale from age alone, per the design doc §4.1). A link marked
        /// down -&gt; the served sample predates or coincides with the known
        /// blackout start (<c>ValidAt &lt;= sinceUt</c>): <see cref="Staleness.LastBeforeBlackout"/>,
        /// honestly "the last thing that got out before the blackout".
        /// The defensive fallback (link down but the served sample's
        /// <c>ValidAt</c> is somehow after the known blackout start, should
        /// not happen if the link genuinely dropped every delivery, but
        /// costs nothing to guard) is <see cref="Staleness.Held"/>. A vantage aboard
        /// the node reads it over no link, so what it is served is always Fresh.
        /// </summary>
        private Staleness ResolveStaleness(string node, string vantage, ArchiveSample sample)
        {
            if (_aboard != null && _aboard(node, vantage))
            {
                return Staleness.Fresh;
            }
            if ((_linkDownSince.TryGetValue(node, out var byVantage) && byVantage.TryGetValue(vantage, out var sinceUt))
                || _subjectLinkDownSince.TryGetValue(node, out sinceUt))
            {
                return sample.ValidAt <= sinceUt ? Staleness.LastBeforeBlackout : Staleness.Held;
            }
            return Staleness.Fresh;
        }

        private CommandResponse CommandResponseFor(
            string requestId,
            object? result,
            string node,
            string vantage,
            double validAt,
            double deliveredAt)
        {
            return new CommandResponse
            {
                RequestId = requestId,
                Result = result,
                // Commands never touch the Archive, so there's no per-sample
                // epoch to read -- stamp the Courier's own current epoch
                // (accurate: a command can only mature/confirm on whatever
                // timeline is live at that moment) and always Fresh (a
                // command response is never a catch-up replay).
                Meta = MakeMeta(node, vantage, validAt, deliveredAt, _epoch, Staleness.Fresh),
            };
        }

        private Meta MakeMeta(
            string node,
            string vantage,
            double validAt,
            double deliveredAt,
            int epoch,
            Staleness staleness,
            double? gapSinceUt = null,
            Quality? quality = null,
            long? sampleId = null)
        {
            return new Meta
            {
                GapSinceUt = gapSinceUt,
                Source = node,
                ValidAt = validAt,
                Seq = NextSeq(),
                DeliveredAt = deliveredAt,
                Vantage = vantage,
                Quality = quality,
                Active = true,
                Staleness = staleness,
                TimelineEpoch = epoch,
                SampleId = sampleId,
            };
        }

        private long NextSeq()
        {
            _seq += 1;
            return _seq;
        }

        /// <summary>
        /// Hands out the id a reading about to be recorded on <paramref name="node"/> takes,
        /// for one that reaches different vantages in different ways: recorded under one id
        /// each time, it is one sample in the archive, as a reading sent to all of them at once is.
        /// </summary>
        public long ClaimSampleId(string node) => ArchiveFor(node).ClaimSampleId();

        /// <summary>The same samples, each under the id it came with or one from <paramref name="node"/>'s archive, which they are archived under when they arrive.</summary>
        private IReadOnlyList<ArchiveSample> WithSampleIds(string node, IReadOnlyList<ArchiveSample> samples)
        {
            var archive = ArchiveFor(node);
            var stamped = new ArchiveSample[samples.Count];
            for (var i = 0; i < samples.Count; i++)
            {
                var sample = samples[i];
                stamped[i] = new ArchiveSample(sample.Value, sample.ValidAt, sample.Epoch, sample.Stamp, sample.SampleId != 0 ? sample.SampleId : archive.ClaimSampleId());
            }
            return stamped;
        }

        /// <summary>
        /// How often, in UT seconds, archives are pruned back to what their
        /// vantages can still reach.
        ///
        /// <para>Driven off recording rather than a timer because that is the call
        /// that grows the thing being bounded, and throttled because a prune walks
        /// each topic from its oldest sample: doing it per record would put an O(n)
        /// scan on the hot path to save an O(1) append.</para>
        ///
        /// <para>A minute of UT is chosen against the cost it removes rather than
        /// against tidiness. <see cref="SubscribeStream"/> walks a topic's whole
        /// history on every subscribe, so what matters is that the history is short
        /// by the time somebody subscribes, not that it is short at every instant.</para>
        /// </summary>
        private const double PruneIntervalUt = 60;

        /// <summary>How far behind now a kept save's history may reach, so a save nobody loads does not pin the archive for the whole session.</summary>
        private const double HistoryKeptUt = 900;

        private IReadOnlyList<double> _savedUts = Array.Empty<double>();

        /// <summary>
        /// Told once by each <see cref="ReissueRetainedAfterReset"/> that sent nothing
        /// to at least one subscribed topic and vantage, with what it skipped.
        /// A reset that drops the whole history leaves nothing any vantage could
        /// have heard, so a pair skipped for that alone is not counted.
        /// </summary>
        public Action<ReissueSkips>? ReissueSkipped { get; set; }

        /// <summary>The topic and vantage pairs one <see cref="ReissueRetainedAfterReset"/> sent nothing to.</summary>
        public sealed class ReissueSkips
        {
            /// <summary>How many pairs <see cref="Examples"/> names at most.</summary>
            public const int ExampleLimit = 3;

            private readonly HashSet<string> _told = new HashSet<string>(StringComparer.Ordinal);
            private readonly HashSet<string> _topics = new HashSet<string>(StringComparer.Ordinal);
            private readonly HashSet<string> _vantages = new HashSet<string>(StringComparer.Ordinal);
            private readonly Dictionary<string, int> _byReason = new Dictionary<string, int>(StringComparer.Ordinal);
            private readonly List<string> _examples = new List<string>();

            /// <summary>Distinct topic, vantage and reason triples skipped.</summary>
            public int Pairs => _told.Count;

            /// <summary>Distinct topics among them.</summary>
            public int Topics => _topics.Count;

            /// <summary>Distinct vantages among them. A topic skipped for every vantage at once counts as the vantage "all".</summary>
            public int Vantages => _vantages.Count;

            /// <summary>How many pairs were skipped for each reason.</summary>
            public IReadOnlyDictionary<string, int> ByReason => _byReason;

            /// <summary>The first <see cref="ExampleLimit"/> pairs, each as "topic to vantage".</summary>
            public IReadOnlyList<string> Examples => _examples;

            internal void Add(string topic, string vantage, string why)
            {
                if (!_told.Add(topic + "\0" + vantage + "\0" + why))
                {
                    return;
                }
                _topics.Add(topic);
                _vantages.Add(vantage);
                _byReason.TryGetValue(why, out var count);
                _byReason[why] = count + 1;
                if (_examples.Count < ExampleLimit)
                {
                    _examples.Add(topic + " to " + vantage);
                }
            }

            /// <summary>One line saying how many pairs were skipped, why, and the first few of them.</summary>
            public string Describe()
            {
                var reasons = new List<string>();
                foreach (var entry in _byReason)
                {
                    reasons.Add(entry.Value.ToString(System.Globalization.CultureInfo.InvariantCulture) + " " + entry.Key);
                }
                return Pairs.ToString(System.Globalization.CultureInfo.InvariantCulture) + " topic and vantage pairs across "
                    + Topics.ToString(System.Globalization.CultureInfo.InvariantCulture) + " topics and "
                    + Vantages.ToString(System.Globalization.CultureInfo.InvariantCulture) + " vantages (" + string.Join("; ", reasons)
                    + "), first " + string.Join(", ", _examples);
            }
        }

        /// <summary>
        /// Keeps every topic's history from the sample current at <paramref name="ut"/>
        /// onward, for a quickload to that instant to rebuild from. Callable from any
        /// thread; negative infinity releases it. The reach is capped at
        /// <see cref="HistoryKeptUt"/> behind the clock.
        /// </summary>
        public void RetainHistoryFrom(double ut) =>
            RetainHistoryFor(double.IsNegativeInfinity(ut) ? Array.Empty<double>() : new[] { ut });

        /// <summary>
        /// As <see cref="RetainHistoryFrom"/>, for a quickload to any of
        /// <paramref name="savedUts"/>: what reached everybody is kept from the oldest of
        /// them on, and what reached only some vantages where one of them needs it.
        /// None releases it. The list is read later, so the caller must not change it.
        /// </summary>
        public void RetainHistoryFor(IReadOnlyList<double> savedUts) => Volatile.Write(ref _savedUts, savedUts);

        /// <summary>The saves no further behind the clock than the history is kept.</summary>
        private IReadOnlyList<double> SavesWithinReach()
        {
            var within = new List<double>();
            foreach (var ut in Volatile.Read(ref _savedUts))
            {
                if (ut >= _clock.Now() - HistoryKeptUt)
                {
                    within.Add(ut);
                }
            }
            return within;
        }

        /*
         * What a vantage had heard at the save was recorded a delay earlier, so the
         * floor reaches back by the longest delay any subscriber of the node has now.
         */
        private double HistoryFloorFor(string node)
        {
            var savedUts = Volatile.Read(ref _savedUts);
            if (savedUts.Count == 0)
            {
                return double.NegativeInfinity;
            }
            var floor = double.PositiveInfinity;
            foreach (var ut in savedUts)
            {
                floor = Math.Min(floor, ut);
            }
            var longest = 0.0;
            if (_subscribers.TryGetValue(node, out var byTopic))
            {
                foreach (var subs in byTopic.Values)
                {
                    foreach (var subscriber in subs)
                    {
                        var delay = _network.DelayTo(subscriber.Vantage, node);
                        if (!double.IsNaN(delay) && !double.IsInfinity(delay) && delay > longest)
                        {
                            longest = delay;
                        }
                    }
                }
            }
            return Math.Max(floor - longest, _clock.Now() - HistoryKeptUt);
        }

        private double _nextPruneUt = double.NegativeInfinity;

        /// <summary>
        /// How many records at most go by between prunes, whatever the clock
        /// says. In the VAB and SPH the game's clock stands still, so every sample
        /// there is recorded at one instant and a prune driven by UT alone would
        /// run once and never again.
        /// </summary>
        private const int PruneEveryRecords = 256;

        private int _recordsSincePrune;

        /// <summary>
        /// Per (node, topic), the scene instant of every scheduled-but-unfired
        /// stamped delivery, as a multiset. The smallest key is the oldest sample
        /// this Courier still owes somebody on that topic, and retention is held at
        /// or below it (see <see cref="Archive.PruneToVantageCursors"/>).
        ///
        /// <para>A vantage cursor stopped bounding this on its own once a delivery
        /// began carrying its own record-time delay: a route that shortens mid-flight
        /// lets post-change samples overtake the tail still crossing the old path, so
        /// the cursor ratchets past a scene that is still owed. Pruning to it alone
        /// would then drop the sample the tail delivery is about to ask for, and the
        /// read would fall back to the retained birth sample: a very stale frame
        /// rather than the one that was sent.</para>
        ///
        /// <para>Keyed per topic rather than as one floor for the whole Courier,
        /// because retention already is: one distant fleet subject owing a
        /// twenty-minute-old sample would otherwise hold every other topic's history
        /// back with it.</para>
        /// </summary>
        private readonly Dictionary<string, Dictionary<string, SortedDictionary<double, int>>> _owedScenes =
            new Dictionary<string, Dictionary<string, SortedDictionary<double, int>>>();

        private void NoteOwedScene(string node, string topic, double sceneUt)
        {
            if (!_owedScenes.TryGetValue(node, out var byTopic))
            {
                byTopic = new Dictionary<string, SortedDictionary<double, int>>();
                _owedScenes[node] = byTopic;
            }
            if (!byTopic.TryGetValue(topic, out var scenes))
            {
                scenes = new SortedDictionary<double, int>();
                byTopic[topic] = scenes;
            }
            scenes[sceneUt] = scenes.TryGetValue(sceneUt, out var held) ? held + 1 : 1;
        }

        private void ClearOwedScene(string node, string topic, double sceneUt)
        {
            if (!_owedScenes.TryGetValue(node, out var byTopic)
                || !byTopic.TryGetValue(topic, out var scenes)
                || !scenes.TryGetValue(sceneUt, out var held))
            {
                return;
            }
            if (held <= 1)
            {
                scenes.Remove(sceneUt);
                if (scenes.Count == 0)
                {
                    byTopic.Remove(topic);
                    if (byTopic.Count == 0)
                    {
                        _owedScenes.Remove(node);
                    }
                }
            }
            else
            {
                scenes[sceneUt] = held - 1;
            }
        }

        /// <summary>
        /// The oldest scene still owed on each of <paramref name="node"/>'s topics,
        /// or null when nothing is owed on that node at all.
        /// </summary>
        private Dictionary<string, double>? OwedFloorsFor(string node)
        {
            if (!_owedScenes.TryGetValue(node, out var byTopic) || byTopic.Count == 0)
            {
                return null;
            }

            var floors = new Dictionary<string, double>();
            foreach (var entry in byTopic)
            {
                foreach (var scene in entry.Value.Keys)
                {
                    floors[entry.Key] = scene;
                    break;
                }
            }
            return floors;
        }

        private bool Subscribed(string node, string topic, string vantage)
        {
            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subs))
            {
                return false;
            }
            foreach (var subscriber in subs)
            {
                if (string.Equals(subscriber.Vantage, vantage, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        private readonly Dictionary<string, double> _subjectChangedUt = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>
        /// <paramref name="node"/> stands for a different subject from
        /// <paramref name="ut"/> on, so no sample recorded before it is sent again
        /// by <see cref="ReissueUnheard"/> as though it were the new one's.
        /// </summary>
        public void MarkSubjectChanged(string node, double ut) => _subjectChangedUt[node] = ut;

        /// <summary>
        /// Sends <paramref name="vantage"/> the newest sample of every topic on
        /// <paramref name="node"/> that it subscribes to and never received because
        /// no route reached it when the sample was recorded. A sample recorded with an
        /// infinite delay for that vantage is skipped at delivery and at catch-up, so
        /// a fact that changed once during the silence would otherwise stay unseen
        /// until it changed again. It arrives after the delay now in force, or at
        /// once when that has already passed. Only a sample recorded at or after
        /// <paramref name="sinceUt"/> is sent, so a vantage that began listening later is
        /// not sent what left before it did. A sample recorded for other vantages
        /// alone is passed over.
        /// </summary>
        public void ReissueUnheard(string node, string vantage, double sinceUt = double.NegativeInfinity)
        {
            if (!_subscribers.TryGetValue(node, out var byTopic))
            {
                return;
            }
            if (_subjectChangedUt.TryGetValue(node, out var changedUt))
            {
                sinceUt = Math.Max(sinceUt, changedUt);
            }
            var live = _network.DelayTo(vantage, node);
            if (double.IsNaN(live) || double.IsInfinity(live))
            {
                return;
            }
            var now = _clock.Now();
            foreach (var entry in byTopic.ToList())
            {
                var topic = entry.Key;
                var subs = entry.Value;
                var mine = subs.Where(s => s.Vantage == vantage).ToList();
                var archived = ArchiveFor(node).Samples(topic);
                if (mine.Count == 0)
                {
                    continue;
                }
                var last = archived.Count - 1;
                while (last >= 0 && archived[last].Stamp is { IsDeliveryIndexed: true } others
                    && double.IsPositiveInfinity(others.For(vantage)))
                {
                    last--;
                }
                if (last < 0)
                {
                    continue;
                }
                var newest = archived[last];
                if (newest.ValidAt < sinceUt
                    || newest.Stamp == null
                    || !double.IsPositiveInfinity(newest.Stamp.For(vantage)))
                {
                    continue;
                }
                var fireUt = Math.Max(now, newest.ValidAt + live);
                var reissued = new ArchiveSample(newest.Value, newest.ValidAt, newest.Epoch, _network.StampFor(node), newest.SampleId);
                foreach (var subscriber in mine)
                {
                    _clock.Schedule(fireUt, () =>
                    {
                        if (subs.Contains(subscriber))
                        {
                            DeliverSample(node, topic, subscriber, reissued, fireUt);
                        }
                    });
                }
            }
        }

        /// <summary>
        /// The sample of <paramref name="topic"/> made last among those that have
        /// reached <paramref name="vantage"/> by <paramref name="now"/>, each by
        /// its own record-time delay, or null when none has. Of two made at one
        /// instant the later arrival is taken.
        /// </summary>
        private ArchiveSample? LastMadeOfWhatHasArrived(
            string node, string topic, IReadOnlyList<ArchiveSample> archived, string vantage, double liveDelay, double now)
        {
            /*
             * Arrival order is not the order the samples were made in. A
             * shortened route lets a later sample overtake the tail still
             * crossing the old path, and the tail is older when it lands. The
             * recording of a blackout is handed over at its own pace and can
             * still be arriving after a withdrawal made later has landed. In
             * both the late arrival says nothing of what the topic holds now.
             *
             * A sample a break caught never came down the wire at all, so it
             * is no candidate (INetwork.DropPath). The scheduled lane gets the
             * same refusal inside Deliver.
             */
            ArchiveSample? last = null;
            var lastAt = double.NegativeInfinity;
            foreach (var sample in archived)
            {
                if (LostInFlight(node, topic, sample.ValidAt, vantage))
                {
                    continue;
                }
                var at = ArrivalOf(sample.ValidAt, sample.ValidAt + DelayOf(sample, vantage, liveDelay));
                if (at > now)
                {
                    continue;
                }
                if (last == null || sample.ValidAt > last.Value.ValidAt || (sample.ValidAt == last.Value.ValidAt && at >= lastAt))
                {
                    last = sample;
                    lastAt = at;
                }
            }
            return last;
        }

        /// <summary>
        /// Sends every subscriber the newest sample it already holds for each topic,
        /// stamped with the current epoch. Called after <see cref="ResetTimeline"/>,
        /// once the world the reset describes can be read: a client marks every topic
        /// cold when the epoch rises, and a topic that publishes only on change has
        /// nothing new to send, so without this its subscribers stay blank until the
        /// value next moves. What survived the reset is true on the timeline now
        /// current, so it goes out again under that epoch. A topic with a sticky keyframe sends that instead of
        /// the newest sample, as a late subscriber's catch-up does.
        /// <paramref name="reissues"/> names the topics worth sending again; an event
        /// stream is left out, since a client would take the last event as a new one.
        /// <paramref name="onlyWithDelay"/> names the topics sent again only to a vantage
        /// whose delay is above zero.
        /// </summary>
        public void ReissueRetainedAfterReset(Func<string, bool>? reissues = null, Func<string, bool>? onlyWithDelay = null)
        {
            var now = _clock.Now();
            var skips = ReissueSkipped == null ? null : new ReissueSkips();
            var wholeHistoryDropped = double.IsNegativeInfinity(_lastResetUt);
            void Skipped(string topic, string vantage, string why) => skips?.Add(topic, vantage, why);
            foreach (var nodeEntry in _subscribers.ToList())
            {
                var node = nodeEntry.Key;
                foreach (var topicEntry in nodeEntry.Value.ToList())
                {
                    var topic = topicEntry.Key;
                    var subs = topicEntry.Value;
                    if (subs.Count == 0 || (reissues != null && !reissues(topic)))
                    {
                        continue;
                    }
                    var archived = ArchiveFor(node).Samples(topic);
                    foreach (var subscriber in subs.ToList())
                    {
                        ArchiveSample? held = null;
                        var toldSinceReset = false;
                        if (_stickyKeyframes.TryGetValue(node, out var stickyByTopic) && stickyByTopic.TryGetValue(topic, out var sticky))
                        {
                            held = sticky;
                        }
                        else
                        {
                            held = LastMadeOfWhatHasArrived(node, topic, archived, subscriber.Vantage, _network.DelayTo(subscriber.Vantage, node), now);
                            toldSinceReset = held != null && held.Value.Epoch >= _epoch;
                        }
                        // A reading of the new timeline has already reached this vantage, which is newer than anything a reset kept.
                        if (toldSinceReset)
                        {
                            continue;
                        }
                        // A topic read from the loaded world has nothing older to say to a vantage the load reaches at once.
                        if (onlyWithDelay != null && onlyWithDelay(topic) && !(_network.DelayTo(subscriber.Vantage, node) > 0))
                        {
                            var delay = _network.DelayTo(subscriber.Vantage, node);
                            // A vantage the load reaches at once is the designed case; only an unknown or negative delay is news.
                            if (delay != 0)
                            {
                                Skipped(topic, subscriber.Vantage, "no usable delay to that vantage (" + delay.ToString(System.Globalization.CultureInfo.InvariantCulture) + ")");
                            }
                            continue;
                        }
                        if (held == null && !wholeHistoryDropped)
                        {
                            Skipped(topic, subscriber.Vantage, "no reading had reached that vantage by the reset");
                        }
                        if (held != null && ArchiveFor(node).IsMissingSince(topic, held.Value.ValidAt, subscriber.Vantage, now))
                        {
                            Skipped(topic, subscriber.Vantage, "history missing at the reset UT " + _lastResetUt.ToString("F2", System.Globalization.CultureInfo.InvariantCulture));
                            held = null;
                        }
                        if (held != null)
                        {
                            subscriber.OnData(StreamDataFor(node, topic, subscriber, held.Value, now, isCatchUp: false));
                        }
                        ScheduleInFlight(node, topic, subs, subscriber, archived, _network.DelayTo(subscriber.Vantage, node), now, _epoch, _lastResetUt);
                    }
                }
            }
            if (skips != null && skips.Pairs > 0)
            {
                ReissueSkipped?.Invoke(skips);
            }
        }

        /*
         * The (node, vantage) pairs a sweep found with no route, so the sweep that finds
         * the route back knows to send what was missed. Courier-thread-only.
         */
        private readonly Dictionary<(string Node, string Vantage), double> _routeless = new Dictionary<(string, string), double>();
        private readonly HashSet<(string Node, string Vantage)> _routeSeen = new HashSet<(string, string)>();
        private readonly List<(string Node, string Vantage)> _routeGone = new List<(string, string)>();
        private readonly List<(string Node, string Vantage, double SinceUt)> _routeReturned = new List<(string, string, double)>();

        /// <summary>
        /// Sends every subscribed vantage whose route to a node has returned since the last
        /// call the newest sample of each topic it missed while it had none (see
        /// <see cref="ReissueUnheard"/>). Run once per tick after the delay ledger is
        /// written, so every vantage and node is covered, not only one.
        /// </summary>
        /// <param name="tickUt">
        /// The time of the tick making the call. The clock can stand ahead of it, and what
        /// that tick then records was still missed, so a route found gone counts as gone
        /// from the earlier of the two.
        /// </param>
        public void ReissueWhereRoutesReturned(double tickUt = double.PositiveInfinity)
        {
            _routeSeen.Clear();
            _routeReturned.Clear();
            foreach (var byNode in _subscribers)
            {
                foreach (var subs in byNode.Value.Values)
                {
                    foreach (var subscriber in subs)
                    {
                        var pair = (byNode.Key, subscriber.Vantage);
                        if (!_routeSeen.Add(pair))
                        {
                            continue;
                        }
                        if (double.IsPositiveInfinity(_network.DelayTo(subscriber.Vantage, byNode.Key)))
                        {
                            if (!_routeless.ContainsKey(pair))
                            {
                                _routeless[pair] = Math.Min(_clock.Now(), tickUt);
                            }
                            continue;
                        }
                        if (_routeless.TryGetValue(pair, out var since))
                        {
                            _routeless.Remove(pair);
                            _routeReturned.Add((pair.Item1, pair.Item2, since));
                        }
                    }
                }
            }
            if (_routeless.Count > 0)
            {
                _routeGone.Clear();
                foreach (var pair in _routeless.Keys)
                {
                    if (!_routeSeen.Contains(pair))
                    {
                        _routeGone.Add(pair);
                    }
                }
                foreach (var pair in _routeGone)
                {
                    _routeless.Remove(pair);
                }
            }
            foreach (var pair in _routeReturned)
            {
                ReissueUnheard(pair.Node, pair.Vantage, pair.SinceUt);
            }
        }

        /// <summary>
        /// Lets go of everything held for <paramref name="node"/>: its archive, its
        /// subscribers and what was owed them. For a node nothing will record on
        /// again and nothing still in flight is owed to.
        /// </summary>
        public void ForgetNode(string node)
        {
            _archives.Remove(node);
            _subscribers.Remove(node);
            _newestDelivered.Remove(node);
            _linkDownSince.Remove(node);
            _subjectLinkDownSince.Remove(node);
            _gapOpeningSample.Remove(node);
            _stickyKeyframes.Remove(node);
            _addressed.Remove(node);
            _owedScenes.Remove(node);
        }

        /// <summary>
        /// One census line's worth of what the Courier holds: archived samples,
        /// topics and cursors over every node, the node and topic holding the most
        /// samples, scheduled deliveries, sticky keyframes and addressed samples.
        /// Courier-thread only, like everything it reads.
        /// </summary>
        internal string CensusDescribe()
        {
            long samples = 0;
            var topics = 0;
            var cursors = 0;
            string? largest = null;
            var largestCount = -1;
            foreach (var entry in _archives)
            {
                var counts = entry.Value.CensusCounts();
                samples += counts.Samples;
                topics += counts.Topics;
                cursors += counts.Cursors;
                var top = entry.Value.CensusLargestTopic();
                if (top != null && top.Value.Samples > largestCount)
                {
                    largestCount = top.Value.Samples;
                    largest = entry.Key + "/" + top.Value.Topic;
                }
            }
            var sticky = 0;
            foreach (var byTopic in _stickyKeyframes.Values)
            {
                sticky += byTopic.Count;
            }
            var addressed = 0;
            foreach (var byTopic in _addressed.Values)
            {
                foreach (var list in byTopic.Values)
                {
                    addressed += list.Count;
                }
            }
            return "archive.nodes=" + _archives.Count
                + " archive.topics=" + topics
                + " archive.samples=" + samples
                + " archive.cursors=" + cursors
                + " archive.largest=" + (largest ?? "none") + ":" + Math.Max(largestCount, 0)
                + " courier.deliveries=" + _deliveries.Count
                + " courier.sticky=" + sticky
                + " courier.addressed=" + addressed
                + " courier.pendingCommands=" + _pendingCommands.Count;
        }

        /// <summary>
        /// Hands <paramref name="onData"/> every sample of <paramref name="topic"/>
        /// on <paramref name="node"/> made after <paramref name="afterValidAt"/> and
        /// before <paramref name="beforeValidAt"/> that has already reached
        /// <paramref name="vantage"/>, each by its own record-time stamp, oldest
        /// first, as <see cref="Staleness.Recorded"/> delivered now. For a reader
        /// that was not listening while they arrived and wants the span it missed;
        /// a sample still crossing is left to the ordinary scheduled delivery, and
        /// one a break caught is never handed over.
        ///
        /// <para>C#-ONLY, like <see cref="ReplayRecordedTo"/>.</para>
        /// </summary>
        public int ReplayArrived(
            string node,
            string topic,
            string vantage,
            double afterValidAt,
            double beforeValidAt,
            Action<StreamData> onData)
        {
            if (!_archives.TryGetValue(node, out var archive))
            {
                return 0;
            }
            var liveDelay = _network.DelayTo(vantage, node);
            var now = _clock.Now();
            var handed = 0;
            // A reading read aboard and released since is archived twice, each copy saying when it reached whom.
            var ids = new HashSet<long>();
            var reader = _subscribers.TryGetValue(node, out var byTopic) && byTopic.TryGetValue(topic, out var subs)
                ? subs.FirstOrDefault(subscriber => subscriber.OnData == onData)
                : null;
            foreach (var sample in archive.Samples(topic))
            {
                if (sample.ValidAt <= afterValidAt || sample.ValidAt >= beforeValidAt)
                {
                    continue;
                }
                if (LostInFlight(node, topic, sample.ValidAt, vantage))
                {
                    continue;
                }
                if (ArrivalOf(sample.ValidAt, sample.ValidAt + DelayOf(sample, vantage, liveDelay)) > now)
                {
                    continue;
                }
                reader?.NoteHanded(sample);
                if (!ids.Add(sample.SampleId))
                {
                    continue;
                }
                onData(StreamDataFor(node, topic, vantage, sample, now, Staleness.Recorded, null));
                handed++;
            }
            return handed;
        }

        /// <summary>
        /// The signal delay in seconds that the newest sample of
        /// <paramref name="topics"/> on <paramref name="node"/> to have reached
        /// <paramref name="vantage"/> by now came by, or null when none has.
        /// Reads only, and moves nobody's place in the stream.
        /// </summary>
        /// <param name="sinceUt">The instant a sample must have been made at or after, or NaN for no bound.</param>
        /// <param name="moreCrossing">Whether a later sample is still on its way there.</param>
        public double? SecondsNewestArrivedBy(string node, IEnumerable<string> topics, string vantage, double sinceUt, out bool moreCrossing)
        {
            moreCrossing = false;
            if (!_archives.TryGetValue(node, out var archive))
            {
                return null;
            }
            var now = _clock.Now();
            var newest = double.NegativeInfinity;
            double? seconds = null;
            var crossing = double.NegativeInfinity;
            foreach (var topic in topics)
            {
                archive.LookBack(topic, sample =>
                {
                    if (sample.ValidAt < sinceUt || sample.ValidAt <= newest)
                    {
                        return false;
                    }
                    if (sample.ValidAt > now || sample.Stamp == null || sample.Stamp.IncludesWait || sample.Stamp.IsDeliveryIndexed)
                    {
                        return true;
                    }
                    var delay = sample.Stamp.For(vantage);
                    if (double.IsNaN(delay) || double.IsInfinity(delay) || LostInFlight(node, topic, sample.ValidAt, vantage))
                    {
                        return true;
                    }
                    if (ArrivalOf(sample.ValidAt, sample.ValidAt + delay) > now)
                    {
                        crossing = Math.Max(crossing, sample.ValidAt);
                        return true;
                    }
                    if (archive.IsMissingSince(topic, sample.ValidAt, vantage, now))
                    {
                        return false;
                    }
                    newest = sample.ValidAt;
                    seconds = delay;
                    return false;
                });
            }
            moreCrossing = crossing > newest;
            return seconds;
        }

        /// <summary>Whether anything recorded for <paramref name="topic"/> on <paramref name="node"/> is still on its way to somebody, under the delay it was sent with.</summary>
        public bool IsCrossing(string node, string topic) =>
            _archives.TryGetValue(node, out var archive) && archive.IsCrossing(topic, _clock.Now());

        /// <summary>
        /// Drops what <paramref name="topic"/> on <paramref name="node"/> holds that no reader
        /// at or after <paramref name="cutoffUt"/> can reach, for a topic nobody reads. What
        /// is still crossing under the delay it was sent with is kept whatever the cutoff.
        /// </summary>
        public void TrimTopic(string node, string topic, double cutoffUt)
        {
            if (_archives.TryGetValue(node, out var archive))
            {
                archive.TrimTopic(topic, cutoffUt, _clock.Now());
            }
        }

        /// <summary>Whether any vantage reads <paramref name="topic"/> on <paramref name="node"/>, so that the archive's own prune bounds it.</summary>
        public bool IsRead(string node, string topic) => _archives.TryGetValue(node, out var archive) && archive.IsRead(topic);

        /// <summary>Whether anyone at <paramref name="vantage"/> is subscribed to <paramref name="topic"/> on <paramref name="node"/>, so that a sample released there goes to a screen.</summary>
        internal bool HasSubscriberAt(string node, string topic, string vantage) => AnyAt(node, topic, vantage, _ => true);

        /// <summary>Whether any subscriber at <paramref name="vantage"/>, which read the sample live as it was taken, was not there to read it.</summary>
        internal bool IsLackedAboard(string node, string topic, string vantage, long sampleId, double validAtUt) =>
            AnyAt(node, topic, vantage, subscriber => !subscriber.Read.Has(sampleId, validAtUt));

        private bool AnyAt(string node, string topic, string vantage, Func<Subscriber, bool> which)
        {
            if (!_subscribers.TryGetValue(node, out var byTopic) || !byTopic.TryGetValue(topic, out var subscribers))
            {
                return false;
            }
            foreach (var subscriber in subscribers)
            {
                if (string.Equals(subscriber.Vantage, vantage, StringComparison.Ordinal) && which(subscriber))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Spaces out what <paramref name="topic"/> on <paramref name="node"/> holds from
        /// before <paramref name="beforeUt"/> to one reading each <paramref name="spacingUt"/>.
        /// What is still crossing is kept whole.
        /// </summary>
        public void ThinTopic(string node, string topic, double beforeUt, double spacingUt)
        {
            if (_archives.TryGetValue(node, out var archive))
            {
                archive.ThinTopic(topic, beforeUt, spacingUt, _clock.Now());
            }
        }

        /// <summary>
        /// Lets go of what is recorded for <paramref name="topic"/> on
        /// <paramref name="node"/>, including the keyframe a late subscriber is
        /// seeded from, so the next subscriber is handed nothing until the topic
        /// is recorded again.
        /// </summary>
        public void ForgetTopic(string node, string topic)
        {
            if (_archives.TryGetValue(node, out var archive))
            {
                archive.ForgetTopic(topic);
            }
            if (_stickyKeyframes.TryGetValue(node, out var sticky))
            {
                sticky.Remove(topic);
            }
        }

        /// <summary>
        /// Bound every archive to what its vantages can still read. Safe to call at
        /// any time: it only ever drops samples that no current vantage can reach,
        /// and a read that would have wanted one answers null rather than falling
        /// forward onto a newer sample.
        /// </summary>
        private void PruneArchives()
        {
            var savedUts = SavesWithinReach();
            foreach (var entry in _archives)
            {
                var node = entry.Key;
                var keepFrom = KeepFrom;
                entry.Value.PruneToVantageCursors(
                    OwedFloorsFor(node),
                    (topic, vantage) => Subscribed(node, topic, vantage),
                    HistoryFloorFor(node),
                    keepFrom == null ? null : topic => keepFrom(node, topic) ?? double.MaxValue,
                    savedUts,
                    _clock.Now(),
                    IsEvent);
            }
        }

        /// <summary>
        /// What <paramref name="vantage"/> currently knows about
        /// <paramref name="topic"/> on <paramref name="node"/>, as something a
        /// propagation can be seeded from.
        ///
        /// <para>Here rather than on the archive because the delay is the Courier's:
        /// the archive can read at a vantage given a delay, and only this knows what
        /// that delay is. Splitting the two across a caller is how a read ends up
        /// using a delay nobody checked.</para>
        /// </summary>
        public DelayedObservation ObserveAtVantage(
            string node,
            string topic,
            string vantage,
            double nowUt,
            Func<object?, StateAboutBody?> toState)
        {
            if (!_archives.TryGetValue(node, out var archive))
            {
                return DelayedObservation.Refused(
                    DelayedStateRefusal.NothingArrived,
                    "Nothing has been recorded for '" + node + "' at all, so this vantage has "
                        + "certainly not been told about '" + topic + "'.");
            }
            return DelayedStateReader.Read(
                archive, topic, vantage, _network.DelayTo(vantage, node), nowUt, toState);
        }

        /// <summary>
        /// The payload <paramref name="vantage"/> has been told about
        /// <paramref name="topic"/> on <paramref name="node"/>, exactly as it
        /// was recorded, or null if nothing has reached it.
        ///
        /// <para>Here rather than on the archive for the same reason
        /// <see cref="ObserveAtVantage"/> is: the delay is the Courier's, and a
        /// caller that looked the archive up itself would be picking its own.
        /// The difference from that method is only that nothing is converted, so
        /// a reader interested in an arbitrary field of an arbitrary Topic can
        /// ask. The instant the value was true is deliberately not returned:
        /// this answers "what does it currently say there", which is the whole
        /// of what a threshold armed at a vantage compares.</para>
        ///
        /// <para><b>This moves that vantage's cursor, and retention prunes to
        /// the oldest cursor on a topic</b> (see
        /// <see cref="Archive.PruneToVantageCursors"/>). Deliberate, and the
        /// alternative is worse: <see cref="Archive.ReadAtInstant"/> moves the
        /// cursor too, and a cursor-free read would have to recompute the scene
        /// outside the freeze-on-recession clamp, which is exactly the split
        /// <see cref="ObserveAtVantage"/>'s comment warns about. What bounds it
        /// is that a caller reading every tick drags its cursor along with
        /// <c>nowUt</c>, so the window retained tracks the delay rather than the
        /// session; and that a vantage some client is already streaming at
        /// shares the very same (topic, vantage) cursor, so reading there pins
        /// nothing new at all. A cursor that neither a subscriber nor a read has
        /// held since the last prune is dropped at the next one, so a caller
        /// that stops reading stops pinning.</para>
        /// </summary>
        public object? ReadRawAtVantage(string node, string topic, string vantage, double nowUt, DelayStamp? under = null)
        {
            if (!_archives.TryGetValue(node, out var archive))
            {
                return null;
            }
            // A caller that sends this topic under rows of its own reads it back
            // under the same ones, or the read and the delivery would disagree.
            var delay = under != null ? under.For(vantage) : _network.DelayTo(vantage, node);
            var sample = archive.ReadAtVantage(topic, vantage, delay, nowUt);
            return sample?.Value;
        }

        /// <summary>
        /// The newest sample of <paramref name="topic"/> on <paramref name="node"/>
        /// at <paramref name="nowUt"/> with no delay, read under a cursor of its
        /// own so it never moves a command centre's.
        /// </summary>
        public object? ReadRawTrueNow(string node, string topic, double nowUt) =>
            _archives.TryGetValue(node, out var archive)
                ? archive.ReadAtVantage(topic, TrueNowCursor, 0, nowUt)?.Value
                : null;

        private const string TrueNowCursor = "\u0000true-now";

        private Archive ArchiveFor(string node)
        {
            if (!_archives.TryGetValue(node, out var archive))
            {
                archive = new Archive();
                _archives[node] = archive;
            }
            return archive;
        }

        /// <summary>
        /// Whether <paramref name="node"/>'s archive currently has any
        /// surviving tail sample (value or tombstone) for
        /// <paramref name="topic"/>: see <see cref="Archive.HasAnyTail"/>.
        /// Deliberately reads <see cref="_archives"/> directly (rather than
        /// through <see cref="ArchiveFor"/>) so querying a node/topic that
        /// has never recorded anything doesn't side-effect an empty
        /// <see cref="Archive"/> into existence. Exposed here because
        /// <c>ChannelEngine</c> only ever holds a <see cref="Courier"/>
        /// reference, never an <see cref="Archive"/> directly (one archive
        /// per node, private to this class).
        /// </summary>
        public bool HasAnyArchiveTail(string node, string topic)
        {
            return _archives.TryGetValue(node, out var archive) && archive.HasAnyTail(topic);
        }

        /// <summary>How many dispatched commands have not yet confirmed.</summary>
        public int PendingCommandCount
        {
            get
            {
                lock (_commandsGate)
                {
                    return _pendingCommands.Count;
                }
            }
        }

        /// <summary>Whether <paramref name="requestId"/> is dispatched and not yet confirmed.</summary>
        public bool Carries(string requestId)
        {
            lock (_commandsGate)
            {
                return _pendingCommands.ContainsKey(requestId);
            }
        }

        /// <summary>
        /// Every dispatched, not-yet-confirmed command, for saving with the game:
        /// what it is, where it goes, its execute and confirm UTs, and whether it
        /// has run, with the result it ran with when it has. Callable from any
        /// thread.
        ///
        /// <para>Telemetry is not here: the <see cref="Archive"/> and the stream
        /// subscriptions are runtime state a reconnecting client asks for
        /// again.</para>
        /// </summary>
        public CommandQueueState SnapshotCommands()
        {
            var state = new CommandQueueState();
            lock (_commandsGate)
            {
                foreach (var pending in _pendingCommands.Values)
                {
                    state.Commands.Add(new PendingCommandState
                    {
                        RequestId = pending.RequestId,
                        Node = pending.Node,
                        Command = pending.Command,
                        Args = pending.Args,
                        Vantage = pending.Vantage,
                        ExecuteUt = pending.ExecuteUt,
                        ConfirmUt = pending.ConfirmUt,
                        Correlation = pending.Correlation,
                        Label = pending.Label,
                        Topic = pending.Topic,
                        Craft = pending.Craft,
                        Ran = pending.Ran,
                        Result = pending.Result,
                        LightFactor = pending.LightFactor,
                    });
                }
            }
            return state;
        }

        /// <summary>
        /// Puts back every command <paramref name="state"/> holds, each confirming
        /// at its original UTs. Call it after <see cref="ResetTimeline"/> when a
        /// load starts a new timeline.
        ///
        /// <para>A command that had not run when the save was written runs at its
        /// ExecuteUt, at once when that is already behind the clock. One that had
        /// run is never run again, since the saved world already holds what it
        /// did: only its confirmation is still owed, and it carries the result it
        /// ran with.</para>
        ///
        /// <para>The callback a dispatch was given cannot cross a save, so
        /// <paramref name="answerTo"/> builds one for each restored command from
        /// what was saved of it, its <see cref="PendingCommandState.Correlation"/>
        /// included.</para>
        /// </summary>
        public void RestoreCommands(CommandQueueState state, Func<PendingCommandState, Action<CommandResponse>> answerTo)
        {
            foreach (var saved in state.Commands)
            {
                var pending = new PendingCommand
                {
                    RequestId = saved.RequestId,
                    Node = saved.Node,
                    Command = saved.Command,
                    Args = saved.Args,
                    Vantage = saved.Vantage,
                    ExecuteUt = saved.ExecuteUt,
                    ConfirmUt = saved.ConfirmUt,
                    Correlation = saved.Correlation,
                    Label = saved.Label,
                    Topic = saved.Topic,
                    Craft = saved.Craft,
                    Ran = saved.Ran,
                    Result = saved.Result,
                    LightFactor = saved.LightFactor,
                    OnResponse = answerTo(saved),
                };
                lock (_commandsGate)
                {
                    pending.Sent = ++_sent;
                    _pendingCommands[pending.RequestId] = pending;
                }
                ScheduleCommand(pending);
            }
        }

        // A stream delivery put on the clock, with the handle that lets a shorter delay bring it forward.
        private sealed class ScheduledDelivery
        {
            public long Seq;
            public double FireUt;
            public Action<double>? Fire;
            public Action? Cancel;
            public bool Fired;
        }

        private readonly List<ScheduledDelivery> _deliveries = new List<ScheduledDelivery>();

        // Each time a delay shortened: the instant it took effect and what was left to travel afterwards, as a share. Oldest first, bounded.
        private readonly List<(double EffectiveUt, double RemainingFactor)> _shortenings = new List<(double, double)>();
        private const int ShorteningsKept = 256;

        /*
         * When a reading sent at validAt, stamped to arrive at stampedArrivalUt,
         * arrives now that the delay has shortened since. Each shortening
         * after the send that the reading was still crossing scales what was
         * left of its journey, in the order they happened, which is what
         * BringForwardDeliveries did to a reading already on the clock. A
         * subscriber that joins afterwards would otherwise be owed it at the
         * old time.
         */
        private double ArrivalOf(double validAt, double stampedArrivalUt)
        {
            var arrival = stampedArrivalUt;
            foreach (var (effectiveUt, remainingFactor) in _shortenings)
            {
                if (effectiveUt > validAt && arrival > effectiveUt)
                {
                    arrival = effectiveUt + ((arrival - effectiveUt) * remainingFactor);
                }
            }
            return arrival;
        }

        /// <summary>When a reading made at <paramref name="validAt"/> and sent <paramref name="delaySeconds"/> away arrives, allowing for any shortening of the delay since.</summary>
        public double ArrivalUt(double validAt, double delaySeconds) => ArrivalOf(validAt, validAt + delaySeconds);

        private long _deliverySeq;
        private int _deliveriesFired;

        private void ScheduleDelivery(double fireUt, Action<double> fire, string? node = null, string? topic = null)
        {
            var delivery = new ScheduledDelivery { Seq = ++_deliverySeq, FireUt = fireUt, Fire = fire };
            _deliveries.Add(delivery);
            if (node != null && topic != null && _sentAtOnce != null && _sentAtOnce(topic))
            {
                if (!_awaitingHandOver.TryGetValue((node, topic), out var waiting))
                {
                    waiting = new List<ScheduledDelivery>();
                    _awaitingHandOver[(node, topic)] = waiting;
                }
                waiting.Add(delivery);
            }
            PutOnClock(delivery);
        }

        private void PutOnClock(ScheduledDelivery delivery)
        {
            delivery.Cancel = _clock.Schedule(delivery.FireUt, () => Fire(delivery));
        }

        private void Fire(ScheduledDelivery delivery)
        {
            delivery.Fired = true;
            if (++_deliveriesFired > 512 && _deliveriesFired * 2 > _deliveries.Count)
            {
                _deliveries.RemoveAll(d => d.Fired);
                _deliveriesFired = 0;
            }
            // A fired delivery stays listed until the next sweep, so it lets go of its closure, and the sample that carries, now.
            var fire = delivery.Fire;
            delivery.Fire = null;
            delivery.Cancel = null;
            fire?.Invoke(delivery.FireUt);
        }

        /// <summary>
        /// C#-ONLY addition (no TS reference). Brings forward every stream
        /// delivery still on its way, the readings a delay holds back: what is left
        /// of each is multiplied by <paramref name="remainingFactor"/>, so 0
        /// delivers them all at once and 0.5 halves what is left. They keep the
        /// order they were recorded in, and each is delivered as the sample it was,
        /// not as the newest one. A factor of 1 or more changes nothing.
        ///
        /// <para>Only readings already handed to the Courier with a path are here.
        /// A reading withheld because its craft had no path was never put on the
        /// clock, and stays withheld.</para>
        /// </summary>
        public void BringForwardDeliveries(double remainingFactor, double nowUt)
        {
            if (double.IsNaN(remainingFactor) || remainingFactor >= 1.0)
            {
                return;
            }

            var factor = Math.Max(0.0, remainingFactor);
            _shortenings.Add((nowUt, factor));
            if (_shortenings.Count > ShorteningsKept)
            {
                _shortenings.RemoveAt(0);
            }
            _deliveries.RemoveAll(d => d.Fired);
            _deliveriesFired = 0;
            foreach (var delivery in _deliveries.OrderBy(d => d.Seq).ToList())
            {
                if (delivery.FireUt <= nowUt)
                {
                    continue;
                }

                delivery.Cancel?.Invoke();
                delivery.FireUt = nowUt + ((delivery.FireUt - nowUt) * factor);
                PutOnClock(delivery);
            }
        }

        // What is left of each leg still to travel, multiplied by factor: both legs of a command that has not run, the reply of one that has.
        private static (double Execute, double Confirm) ScaledLegs(PendingCommand pending, double now, double factor)
        {
            if (!pending.Ran && pending.ExecuteUt > now)
            {
                var execute = now + ((pending.ExecuteUt - now) * factor);
                return (execute, execute + ((pending.ConfirmUt - pending.ExecuteUt) * factor));
            }

            if (pending.ConfirmUt > now)
            {
                return (pending.ExecuteUt, now + ((pending.ConfirmUt - now) * factor));
            }

            return (pending.ExecuteUt, pending.ConfirmUt);
        }

        /// <summary>
        /// C#-ONLY addition (no TS reference). Brings forward every command on its
        /// way: what is still to travel on each leg is multiplied by
        /// <paramref name="remainingFactor"/>, so a factor of 0 delivers
        /// everything at once and 0.5 halves what is left. Order is the order the
        /// commands were sent in, and each one's execute and confirm keep that
        /// order at any factor. A factor of 1 or more changes nothing, so a delay
        /// that grows leaves what is already sent as it was.
        ///
        /// <para><paramref name="nowUt"/> is the instant the change takes effect,
        /// which can be ahead of the clock until the tick advances it. A command
        /// that has run is not run again: only its confirmation moves. Returns each
        /// moved command's new UTs so the caller can correct what it published
        /// about them.</para>
        /// </summary>
        public IReadOnlyList<(string RequestId, double ExecuteUt, double ConfirmUt)> BringForward(double remainingFactor, double nowUt)
        {
            var plan = PlanBringForward(remainingFactor, nowUt);
            foreach (var item in plan.OrderBy(p => p.Order))
            {
                item.Apply();
            }

            return plan.Where(p => p.Moved).Select(p => (p.RequestId, p.ExecuteUt, p.ConfirmUt)).ToList();
        }

        /// <summary>
        /// What <see cref="BringForward"/> would do, as one step per command on its
        /// way carrying the order it was sent in. Nothing is moved until a step is
        /// applied, so a caller that also holds other commands on their way can
        /// apply the steps of both in one send order.
        /// </summary>
        public IReadOnlyList<Retiming> PlanBringForward(double remainingFactor, double nowUt)
        {
            var plan = new List<Retiming>();
            if (double.IsNaN(remainingFactor) || remainingFactor >= 1.0)
            {
                return plan;
            }

            var factor = Math.Max(0.0, remainingFactor);
            List<PendingCommand> inOrder;
            lock (_commandsGate)
            {
                inOrder = _pendingCommands.Values.OrderBy(p => p.Sent).ToList();
            }

            foreach (var pending in inOrder)
            {
                var (execute, confirm) = ScaledLegs(pending, nowUt, factor);

                var moved = execute != pending.ExecuteUt || confirm != pending.ConfirmUt;
                var target = pending;
                plan.Add(new Retiming(pending.Sent, pending.RequestId, execute, confirm, moved, () =>
                {
                    target.ExecuteUt = execute;
                    target.ConfirmUt = confirm;
                    target.LightFactor *= factor;
                    target.CancelExecute?.Invoke();
                    target.CancelConfirm?.Invoke();
                    target.CancelExecute = null;
                    target.CancelConfirm = null;
                    ScheduleCommand(target);
                }));
            }

            return plan;
        }
    }

    /// <summary>
    /// One step of bringing what is on its way forward: the order the item was
    /// sent in, its new times, and the action that puts it on the clock again.
    /// </summary>
    public readonly struct Retiming
    {
        public Retiming(long order, string requestId, double executeUt, double confirmUt, bool moved, Action apply)
        {
            Order = order;
            RequestId = requestId;
            ExecuteUt = executeUt;
            ConfirmUt = confirmUt;
            Moved = moved;
            Apply = apply;
        }

        /// <summary>Where the item stands in the order everything was sent in.</summary>
        public long Order { get; }

        public string RequestId { get; }

        public double ExecuteUt { get; }

        public double ConfirmUt { get; }

        /// <summary>Whether its times differ from what it had.</summary>
        public bool Moved { get; }

        public Action Apply { get; }
    }

    /// <summary>
    /// A <see cref="Courier"/>'s in-flight command queue, as
    /// <see cref="Courier.SnapshotCommands"/> captures it. Plain BCL types only:
    /// <c>Sitrep.Core</c> has no serializer, so writing it into a save is the
    /// host's business.
    /// </summary>
    public sealed class CommandQueueState
    {
        public List<PendingCommandState> Commands { get; set; } = new List<PendingCommandState>();
    }

    /// <summary>One in-flight command within a <see cref="CommandQueueState"/>.</summary>
    public sealed class PendingCommandState
    {
        public string RequestId { get; set; } = string.Empty;

        public string Node { get; set; } = string.Empty;

        public string Command { get; set; } = string.Empty;

        public object? Args { get; set; }

        public string Vantage { get; set; } = string.Empty;

        public double ExecuteUt { get; set; }

        public double ConfirmUt { get; set; }

        /// <summary>What the dispatcher handed <see cref="Courier.DispatchCommand"/> to find its answer's way back, opaque to the Courier.</summary>
        public string Correlation { get; set; } = string.Empty;

        /// <summary>The caller-supplied label the command was dispatched with, empty when none.</summary>
        public string Label { get; set; } = string.Empty;

        /// <summary>The part or terminal route the command was addressed to, empty when none.</summary>
        public string Topic { get; set; } = string.Empty;

        /// <summary>The craft the dispatcher said it was for, null when it named none.</summary>
        public string? Craft { get; set; }

        /// <summary>Whether its handler has run.</summary>
        public bool Ran { get; set; }

        /// <summary>What its handler returned, when it has run.</summary>
        public object? Result { get; set; }

        /// <summary>The light factor its times were worked out under, or null in a save that did not say.</summary>
        public double? LightFactor { get; set; }
    }
}
