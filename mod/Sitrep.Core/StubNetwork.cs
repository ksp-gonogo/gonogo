using System;
using System.Collections.Generic;
using Sitrep.Core.StoreAndForward;

namespace Sitrep.Core
{
    /// <summary>
    /// An immutable snapshot of every one-way delay that applied to one node at
    /// one instant: the vantage-independent base, plus whatever explicit
    /// per-(vantage, node) rows overrode it.
    ///
    /// <para>C#-ONLY, no TS reference, the same class of addition as
    /// <see cref="INetwork.SetNodeDelay"/>. It exists so a recorded sample can
    /// carry the delay its own journey was sent under. The ledger answers
    /// "what is the delay NOW, per node", which is the right question at
    /// record time and the wrong one when a backlog is replayed later: nothing
    /// else answered "what was it when this sample left".</para>
    ///
    /// <para>A stamp is per node and per vantage, not one number per sample. A
    /// scalar cannot express the two-vantage case the golden fixtures already
    /// pin (KSC at 2 s and DSN at 5 s off the same node), so a late subscriber
    /// on one of them would be replayed the other one's signal delay.</para>
    ///
    /// <para>Immutable, so it is shared by reference across every sample
    /// recorded while the ledger held still (see
    /// <see cref="INetwork.StampFor"/>'s caching contract). The per-sample cost
    /// is therefore one reference, not a copy of the map.</para>
    /// </summary>
    public sealed class DelayStamp
    {
        /*
         * The per-vantage rows are two parallel arrays scanned linearly, not a
         * Dictionary. A stamp is RETAINED for as long as the oldest sample
         * holding it, so its own footprint is part of what an archived sample
         * costs: measured on a one-row stamp (the shape every node has, from
         * the meta vantage), a Dictionary is 312 B against 160 B for the
         * arrays. The scan is over the vantages with an EXPLICIT row on one
         * node, the meta vantage plus one per command centre, which is single
         * digits and where a linear scan beats a hash anyway.
         */
        private readonly double _baseSeconds;
        private readonly string[]? _vantages;
        private readonly double[]? _seconds;

        /*
         * Who the command centres were when the stamp was taken, and who they
         * are now. A centre that is one now and was not one then was not
         * listening when this light left, so it has no row and must not read
         * the base, which is the home centre's light-time. Both are references
         * shared by every stamp the network takes while its centres hold still.
         */
        private readonly HashSet<string>? _centresThen;
        private readonly CentreRoll? _centresNow;

        public DelayStamp(double baseSeconds, IReadOnlyDictionary<string, double>? byVantage = null)
            : this(baseSeconds, byVantage, null, null)
        {
        }

        /// <summary>A stamp that knows which command centres existed when it was taken, so one born since is never served by it.</summary>
        internal DelayStamp(
            double baseSeconds, IReadOnlyDictionary<string, double>? byVantage, HashSet<string>? centresThen, CentreRoll? centresNow)
        {
            _centresThen = centresThen;
            _centresNow = centresNow;
            _baseSeconds = baseSeconds;
            if (byVantage == null || byVantage.Count == 0)
            {
                return;
            }

            _vantages = new string[byVantage.Count];
            _seconds = new double[byVantage.Count];
            var at = 0;
            foreach (var pair in byVantage)
            {
                _vantages[at] = pair.Key;
                _seconds[at] = pair.Value;
                at++;
            }
        }

        /// <summary>The delay for a vantage with no explicit row of its own.</summary>
        public double BaseSeconds => _baseSeconds;

        /// <summary>
        /// Whether this stamp says when one vantage received the sample, which no
        /// other vantage has yet. An archive that holds such a sample serves it
        /// only to a vantage whose arrival has passed, since the archive is one per
        /// craft and is read by every command centre.
        /// </summary>
        public bool IsDeliveryIndexed { get; private set; }

        /// <summary>
        /// Whether this stamp holds a wait before the sample was sent as well as
        /// its signal delay (see <see cref="Plus"/>), so it dates an arrival and
        /// is not a distance.
        /// </summary>
        public bool IncludesWait { get; private set; }

        /// <summary>
        /// The craft that took the sample, for one that was held aboard before it was
        /// sent, or null. A topic of whichever craft is active names no craft of its
        /// own, so this is what says whose reading it is once another craft is active.
        /// </summary>
        public string? TakenBy { get; private set; }

        /// <summary>The vantage that read the sample live as it was taken, for one that was also held aboard, or null.</summary>
        public string? ReadAboardBy { get; private set; }

        /// <summary>
        /// How long after the instant it describes the sample was sent, for one that
        /// waited first (<see cref="IncludesWait"/>); zero for any other.
        /// </summary>
        public double SentSeconds { get; private set; }

        // On a delivery-indexed stamp, the hops that brought the sample to each vantage, in the order of _vantages. Null where nobody said.
        private IReadOnlyList<SpanHop>?[]? _journeys;

        /// <summary>A stamp for a sample that reached <paramref name="vantage"/> <paramref name="arrivalSeconds"/> after the instant it describes and has reached no other.</summary>
        /// <param name="vantage">The vantage it reached.</param>
        /// <param name="arrivalSeconds">When it arrived, in seconds after the instant it describes.</param>
        /// <param name="takenBy">The craft that took the sample, or null.</param>
        /// <param name="journey">The hops that brought it there, or null where they are not known.</param>
        /// <param name="readAboardBy">The vantage that read the sample live as it was taken, or null.</param>
        public static DelayStamp DeliveredTo(
            string vantage, double arrivalSeconds, string? takenBy = null, IReadOnlyList<SpanHop>? journey = null, string? readAboardBy = null) =>
            new DelayStamp(double.PositiveInfinity, new Dictionary<string, double> { [vantage] = arrivalSeconds })
            {
                IsDeliveryIndexed = true, TakenBy = takenBy, ReadAboardBy = readAboardBy, _journeys = journey == null ? null : new[] { journey },
            };

        /// <summary>The hops that brought the sample to the vantage of row <paramref name="index"/>, or null where they are not known.</summary>
        internal IReadOnlyList<SpanHop>? JourneyAt(int index) => _journeys?[index];

        private IReadOnlyList<SpanHop>? JourneyTo(string vantage)
        {
            var at = _vantages == null ? -1 : Array.IndexOf(_vantages, vantage);
            return at < 0 ? null : JourneyAt(at);
        }

        /// <summary>A delivery-indexed stamp of <paramref name="rows"/>, each with the hops <paramref name="journeyTo"/> gives for it.</summary>
        private DelayStamp WithDeliveries(Dictionary<string, double> rows, Func<string, IReadOnlyList<SpanHop>?> journeyTo)
        {
            var stamp = new DelayStamp(_baseSeconds, rows, _centresThen, _centresNow)
            {
                IsDeliveryIndexed = IsDeliveryIndexed, IncludesWait = IncludesWait, TakenBy = TakenBy, ReadAboardBy = ReadAboardBy, SentSeconds = SentSeconds,
            };
            var journeys = Array.ConvertAll(stamp._vantages!, vantage => journeyTo(vantage));
            stamp._journeys = Array.TrueForAll(journeys, journey => journey == null) ? null : journeys;
            return stamp;
        }

        /// <summary>
        /// This stamp for a sample that has now reached <paramref name="vantage"/> as well,
        /// <paramref name="arrivalSeconds"/> after the instant it describes. A vantage
        /// that already had it keeps its first arrival.
        /// </summary>
        public DelayStamp AlsoDeliveredTo(string vantage, double arrivalSeconds, IReadOnlyList<SpanHop>? journey = null)
        {
            var rows = ByVantage() ?? new Dictionary<string, double>();
            if (rows.TryGetValue(vantage, out var earlier) && earlier <= arrivalSeconds)
            {
                return this;
            }
            rows[vantage] = arrivalSeconds;
            return WithDeliveries(rows, other => other == vantage ? journey : JourneyTo(other));
        }

        /// <summary>
        /// This stamp without the rows <paramref name="gone"/> picks by their index, or
        /// null when that leaves none.
        /// </summary>
        internal DelayStamp? Without(Func<int, bool> gone)
        {
            var rows = new Dictionary<string, double>();
            for (var i = 0; i < RowCount; i++)
            {
                if (!gone(i))
                {
                    rows[_vantages![i]] = _seconds![i];
                }
            }
            return rows.Count == RowCount ? this : rows.Count == 0 ? null : WithDeliveries(rows, JourneyTo);
        }

        /// <summary>How many vantages have a row of their own, each read with <see cref="RowAt"/>.</summary>
        internal int RowCount => _vantages?.Length ?? 0;

        internal (string Vantage, double Seconds) RowAt(int index) => (_vantages![index], _seconds![index]);

        /// <summary>
        /// The explicit per-vantage rows as a fresh map, or <c>null</c> when
        /// there were none. For <see cref="Archive.Snapshot"/>, which has to
        /// write the stamp out as plain BCL data rather than as a reference.
        /// </summary>
        public Dictionary<string, double>? ByVantage()
        {
            if (_vantages == null || _seconds == null)
            {
                return null;
            }

            var rows = new Dictionary<string, double>(_vantages.Length);
            for (var i = 0; i < _vantages.Length; i++)
            {
                rows[_vantages[i]] = _seconds[i];
            }
            return rows;
        }

        /// <summary>
        /// The one-way delay this node had to <paramref name="vantage"/> when
        /// the stamp was taken. Resolves the same two tiers, in the same order,
        /// as <see cref="INetwork.DelayTo"/>.
        /// </summary>
        public double For(string vantage)
        {
            if (_vantages != null && _seconds != null)
            {
                for (var i = 0; i < _vantages.Length; i++)
                {
                    if (string.Equals(_vantages[i], vantage, StringComparison.Ordinal))
                    {
                        return _seconds[i];
                    }
                }
            }
            if (_centresNow != null && _centresThen != null && !_centresThen.Contains(vantage) && _centresNow.IsCentre(vantage))
            {
                return double.PositiveInfinity;
            }
            return _baseSeconds;
        }

        /// <summary>This stamp with the delay to <paramref name="vantage"/> stated as <paramref name="seconds"/>.</summary>
        public DelayStamp With(string vantage, double seconds)
        {
            var rows = ByVantage() ?? new Dictionary<string, double>();
            rows[vantage] = seconds;
            return new DelayStamp(_baseSeconds, rows, _centresThen, _centresNow);
        }

        /// <summary>
        /// The longest finite delay this stamp holds, 0 when it holds none: how
        /// long after the instant it describes a sample can still be on its way
        /// to somebody.
        /// </summary>
        public double LongestSeconds()
        {
            var longest = IsJourneyTime(_baseSeconds) ? _baseSeconds : 0.0;
            if (_seconds != null)
            {
                foreach (var seconds in _seconds)
                {
                    if (IsJourneyTime(seconds) && seconds > longest)
                    {
                        longest = seconds;
                    }
                }
            }
            return longest;
        }

        private static bool IsJourneyTime(double seconds) =>
            !double.IsNaN(seconds) && !double.IsInfinity(seconds) && seconds >= 0.0;

        /// <summary>
        /// This stamp with <paramref name="extraSeconds"/> added to every tier:
        /// the journey time of a sample that waited before it was sent. A
        /// blackout recording is the case (see <see cref="Courier.ReplayRecorded"/>):
        /// it describes an instant long before it travelled, so the interval
        /// from its ValidAt to its arrival is the wait plus the signal delay, and
        /// a stamp carrying only the signal delay would date its arrival to the
        /// middle of the outage.
        /// </summary>
        /// <param name="extraSeconds">How long the sample waited before it was sent.</param>
        /// <param name="takenBy">The craft that took the sample, or null.</param>
        /// <param name="readAboardBy">The vantage that read the sample live as it was taken, or null.</param>
        public DelayStamp Plus(double extraSeconds, string? takenBy = null, string? readAboardBy = null)
        {
            var rows = ByVantage();
            if (rows == null)
            {
                return new DelayStamp(_baseSeconds + extraSeconds, null, _centresThen, _centresNow) { IncludesWait = true, TakenBy = takenBy, ReadAboardBy = readAboardBy, SentSeconds = extraSeconds };
            }

            var shifted = new Dictionary<string, double>(rows.Count);
            foreach (var pair in rows)
            {
                shifted[pair.Key] = pair.Value + extraSeconds;
            }
            return new DelayStamp(_baseSeconds + extraSeconds, shifted, _centresThen, _centresNow) { IncludesWait = true, TakenBy = takenBy, ReadAboardBy = readAboardBy, SentSeconds = extraSeconds };
        }

        /// <summary>
        /// This stamp for a sample handed over <paramref name="seconds"/> after the
        /// instant it describes: a vantage whose delay is shorter than that receives
        /// it as it is handed over, and every other one at its own delay.
        /// </summary>
        /// <param name="seconds">How long after the instant it describes the sample is handed over.</param>
        /// <param name="except">A vantage that already has the sample and is not sent it again, or null.</param>
        /// <param name="takenBy">The craft that took the sample, or null.</param>
        public DelayStamp NoSoonerThan(double seconds, string? except = null, string? takenBy = null)
        {
            var rows = ByVantage();
            var waited = _baseSeconds < seconds;
            if (rows != null)
            {
                foreach (var vantage in new List<string>(rows.Keys))
                {
                    if (rows[vantage] < seconds)
                    {
                        rows[vantage] = seconds;
                        waited = true;
                    }
                }
            }
            if (!waited && except == null)
            {
                return this;
            }
            if (except != null)
            {
                rows ??= new Dictionary<string, double>(1);
                rows[except] = double.PositiveInfinity;
            }
            return new DelayStamp(Math.Max(_baseSeconds, seconds), rows, _centresThen, _centresNow) { IncludesWait = waited, TakenBy = takenBy, SentSeconds = waited ? seconds : 0.0 };
        }
    }

    /// <summary>
    /// The command centres as they stand now, for the stamps taken under a
    /// network to ask of. One instance per network, read by every stamp it has
    /// ever taken.
    /// </summary>
    internal sealed class CentreRoll
    {
        private HashSet<string> _now = new HashSet<string>(StringComparer.Ordinal);

        public HashSet<string> Now => _now;

        public bool IsCentre(string vantage) => _now.Contains(vantage);

        public void Set(HashSet<string> centres) => _now = centres;
    }

    /// <summary>
    /// One break in the route carrying a node's signal: when it opened, where
    /// along the route it sat, and when (if ever) it closed again.
    ///
    /// <para>C#-ONLY, no TS reference. See <see cref="INetwork.DropPath"/> for
    /// why a break cannot be expressed as a delay value.</para>
    /// </summary>
    public readonly struct PathDrop
    {
        public PathDrop(double atUt, double lightSecondsOut, double restoredAtUt)
        {
            AtUt = atUt;
            LightSecondsOut = lightSecondsOut;
            RestoredAtUt = restoredAtUt;
        }

        /// <summary>The UT the route broke.</summary>
        public double AtUt { get; }

        /// <summary>How far out from the node the break sat, in light-seconds along the route.</summary>
        public double LightSecondsOut { get; }

        /// <summary>The UT the route was whole again, or <see cref="double.PositiveInfinity"/> for a break that never closes.</summary>
        public double RestoredAtUt { get; }

        /// <summary>
        /// The UT the node finds out and re-targets.
        ///
        /// <para>Word of the break travels back to the node over the route the
        /// break sits on, so it arrives one one-way signal delay from the node to
        /// the break point, which is exactly <see cref="LightSecondsOut"/>. That
        /// is the earliest instant the node can route around this break, and a
        /// model that let it re-target at <see cref="AtUt"/> would have it
        /// acting on a fact no signal had yet carried to it.</para>
        /// </summary>
        public double LearnedAtUt => AtUt + LightSecondsOut;

        /// <summary>
        /// Whether the node is still feeding the route this break sits on at
        /// <paramref name="sentAtUt"/>: the break has opened and word of it has
        /// not reached the node, so it goes on transmitting into a route that
        /// stops carrying part-way along.
        /// </summary>
        public bool Blinded(double sentAtUt) =>
            sentAtUt >= AtUt && sentAtUt < LearnedAtUt;

        /// <summary>
        /// Whether light that left the node at <paramref name="sentAtUt"/> ran
        /// into this break.
        ///
        /// <para>Two conditions, and each one is doing work. The light must have
        /// left before the node re-targeted, which is free for anything sent
        /// before the break and is <see cref="LearnedAtUt"/>'s question for
        /// anything sent after it: a node goes on feeding the dead route for as
        /// long as it takes word of the break to reach it, and everything it
        /// sends in that window runs into the same break the tail did. And the
        /// light must reach the break point while the break is open, which is
        /// the whole of the per-hop question and is why the position is carried
        /// at all: light already past that point is a wavefront on the far leg,
        /// and an occultation that clears before the wavefront gets there never
        /// touched it.</para>
        ///
        /// <para>Light arriving at the break point at exactly
        /// <see cref="AtUt"/> is treated as having crossed, matching
        /// <c>ChordOcclusion</c>'s convention that zero clearance is a clear
        /// path. The choice is arbitrary at a measure-zero boundary; what
        /// matters is that only one convention exists.</para>
        /// </summary>
        public bool Caught(double sentAtUt)
        {
            if (sentAtUt >= LearnedAtUt)
            {
                return false;
            }
            var reachesBreakAt = sentAtUt + LightSecondsOut;
            return reachesBreakAt > AtUt && reachesBreakAt < RestoredAtUt;
        }
    }

    /// <summary>
    /// Network is the seam the Courier queries for point-to-point delay and
    /// reachability between a Vantage (observer, e.g. "KSC") and a node (e.g.
    /// a vessel id). Point-to-point only (D2): a scalar delay + a boolean
    /// reachability per (vantage, node) pair. No contact-plan / routing /
    /// moving relays: that's M3b.
    /// </summary>
    public interface INetwork
    {
        /// <summary>One-way signal delay seconds from <paramref name="vantage"/> to <paramref name="node"/>.</summary>
        double DelayTo(string vantage, string node);

        /// <summary>
        /// The ordered hops of the one-way signal from <paramref name="vantage"/>
        /// to <paramref name="node"/>. <see cref="DelayTo"/> is exactly
        /// <c>JourneyTo(vantage, node).TotalSeconds</c>, so every existing
        /// caller of the scalar keeps working unchanged.
        /// </summary>
        Journey JourneyTo(string vantage, string node);

        /// <summary>Whether <paramref name="node"/> is currently reachable from <paramref name="vantage"/>.</summary>
        bool Reachable(string vantage, string node);

        /// <summary>
        /// C#-ONLY. Snapshot every delay that applies to <paramref name="node"/>
        /// right now, so a sample recorded at this instant can carry the delay
        /// its own journey rides (see <see cref="DelayStamp"/>).
        ///
        /// <para>Implementations must satisfy
        /// <c>StampFor(node).For(vantage) == DelayTo(vantage, node)</c> for
        /// every vantage at the instant the stamp is taken, and should return
        /// the same instance for repeated calls while nothing has changed: the
        /// Courier stamps every recorded sample, so a fresh allocation per
        /// record would put the cost on the hottest path there is.</para>
        /// </summary>
        DelayStamp StampFor(string node);

        /// <summary>
        /// Sets the fallback one-way delay for any (vantage, node) pair without
        /// an explicit override. The host drives the whole-network signal delay
        /// through this.
        /// </summary>
        void SetDefaultDelay(double seconds);

        /// <summary>
        /// Sets the one-way delay for a node, applied for that node from any
        /// vantage without a per-(vantage, node) override. The per-vessel
        /// downlink primitive: each vessel node carries its own routed
        /// signal delay for the single KSC observer.
        /// </summary>
        void SetNodeDelay(string node, double seconds);

        /// <summary>
        /// Sets the ordered hops of a node's journey, the journey-carrying
        /// sibling of <see cref="SetNodeDelay"/>: applies to that node from
        /// any vantage without a per-(vantage, node) <see cref="SetDelay"/>
        /// override, same as <see cref="SetNodeDelay"/>, except
        /// <see cref="JourneyTo"/> hands the hops back verbatim (scaled like
        /// every other tier) instead of the single hop a scalar write would
        /// produce. Also updates the node's scalar default to
        /// <paramref name="journey"/>'s <see cref="Journey.TotalSeconds"/>,
        /// so <see cref="DelayTo"/> and <see cref="StampFor"/> agree with
        /// whichever of the two setters wrote this node last.
        ///
        /// <para>A later <see cref="SetNodeDelay"/> call for the same node
        /// drops the journey: a bare scalar write means there is no hop
        /// breakdown for this delay any more, and the node falls back to the
        /// ordinary single-hop journey every other node already gets.</para>
        /// </summary>
        void SetNodeJourney(string node, Journey journey);

        /// <summary>
        /// Lets go of every delay, journey, reachability row and path break held for
        /// <paramref name="node"/>, a node that no longer exists. A later read of it
        /// falls back to the defaults, as for a node never seen.
        /// </summary>
        void ForgetNode(string node);

        /// <summary>
        /// Sets the one-way delay for an explicit (vantage, node) pair, the
        /// highest-precedence tier of <see cref="DelayTo"/>. Overrides the
        /// <see cref="SetNodeDelay"/> node-default for that specific observer.
        /// The per-(authority, subject) command primitive: a command
        /// centre's routed signal delay to a fleet subject, applied only when an
        /// operator selects that centre as its vantage.
        /// </summary>
        void SetDelay(string vantage, string node, double seconds);

        /// <summary>
        /// C#-ONLY. Removes an explicit (vantage, node) pair, so <see cref="DelayTo"/> for it
        /// resolves through the node default and then the global default again. A no-op for
        /// a pair that was never set.
        ///
        /// <para>For a row that stops being true rather than changing value: a centre that
        /// was the active craft and no longer is, or that has lost its route to it. Leaving
        /// the old row in place would keep quoting a delay nothing measured any more.</para>
        /// </summary>
        void ClearDelay(string vantage, string node);

        /// <summary>
        /// C#-ONLY. Record that the route carrying <paramref name="node"/>'s
        /// signal broke at <paramref name="atUt"/>,
        /// <paramref name="lightSecondsOut"/> of signal delay out from the node,
        /// and was whole again at <paramref name="restoredAtUt"/> (omit for a
        /// break that never closes: a destroyed relay).
        ///
        /// <para>The drop event, and it is an event rather than a value on
        /// purpose. Every other write on this ledger sets a delay, which can say
        /// "further away" and "nearer" and has no honest way to say gone. Forced
        /// through that channel, gone has to be smuggled as a zero, a null or an
        /// infinity, and an overloaded sentinel is what produced the
        /// <c>overdue</c>/<c>lost</c> confusion elsewhere in this system. So a
        /// break gets its own vocabulary, sitting beside the delay tiers rather
        /// than inside them.</para>
        ///
        /// <para>A destroyed vessel is the edge case of a reroute where the new
        /// path does not exist. A reroute is already expressible: the delay
        /// changes, the tail in flight keeps arriving on its own record-time
        /// <see cref="DelayStamp"/>, and the new route governs what is sent
        /// once the node has re-targeted onto it. What a reroute could never
        /// express is that the tail is not arriving at all, because the relay
        /// that would have retransmitted it is the relay that died. That is what
        /// this records.</para>
        ///
        /// <para>RE-TARGETING is not instant, and the position is what dates it.
        /// A node learns its route broke when word of the break reaches it, one
        /// one-way signal delay out and back over the same
        /// <paramref name="lightSecondsOut"/>, so it keeps feeding the dead
        /// route until <see cref="PathDrop.LearnedAtUt"/> and everything it
        /// sends in that window is retired alongside the tail. Only after that
        /// does the next transmission ride whatever route the ledger now holds,
        /// which may re-establish the stream at a different delay.</para>
        ///
        /// <para>A break opening while the node is still blind to an earlier one
        /// is discarded, because the node is not on the route it describes.</para>
        ///
        /// <para>The position is the part that could not be inferred. A delay
        /// stamp fixes when a sample arrives; where the break sat along the
        /// route is what decides whether it arrives, and it is the one quantity
        /// nothing else in the stack carries. Light already past the break point
        /// when the break opened is unaffected: it is a wavefront on the far
        /// leg and the break is behind it.</para>
        ///
        /// <para>Internal to the delay machinery. Nothing about a drop reaches
        /// the wire: a client sees only the silence it produces, which is the
        /// same silence it would see from a sample that had genuinely not
        /// arrived yet.</para>
        ///
        /// <para>Deliberately orthogonal to <see cref="Reachable"/> and to every
        /// delay tier. Reachability answers whether a new message can be sent;
        /// this answers what happens to the light already on the wire, and the
        /// two have different answers during exactly the window that matters.
        /// Recording a drop therefore changes no delay and invalidates no
        /// <see cref="StampFor"/> cache.</para>
        ///
        /// <para>Fed, by exactly one production caller:
        /// <c>ChannelEngine.ApplyPathBreak</c>, scoped to the active vessel's
        /// own node. What raises it is <c>PathBreakWatch</c>, which retains the
        /// ordered hop list (<c>CommsBackendBase.Path</c>) that
        /// <c>SignalDelay.Compute</c> sums into a single scalar, and keeps the
        /// per-hop cumulative signal delays that scalar discards: those are the
        /// break's position, which is the quantity this seam could not be given
        /// before. The per-vessel fleet delays and the command-centre matrix
        /// still raise nothing, because their routes carry no node ids to name a
        /// break on.</para>
        ///
        /// <para>Bounded by warp, and the bound is enforced in the watch rather
        /// than assumed here: at a rate where one physics tick spans more UT than
        /// the whole one-way signal delay there is no ordering between "sent",
        /// "crossed" and "broke" to be had, so it raises nothing and the honest
        /// behaviour is the old one, which is to deliver, because we do not know
        /// it did not cross.</para>
        /// </summary>
        void DropPath(
            string node,
            double atUt,
            double lightSecondsOut,
            double restoredAtUt = double.PositiveInfinity);

        /// <summary>
        /// C#-ONLY. Whether light that left <paramref name="node"/> at
        /// <paramref name="sentAtUt"/> ran into a break recorded by
        /// <see cref="DropPath"/>, and so can never arrive anywhere.
        ///
        /// <para>Asked at delivery time rather than stamped at record time, and
        /// that is the opposite of what <see cref="DelayStamp"/> exists to
        /// enforce, for a reason worth stating. A delay is a property of the
        /// journey and is fixed the instant the light leaves, so re-reading it
        /// later answers for a route the sample never took. Whether a break
        /// caught it is a fact about an instant during that journey, which the
        /// record could not have known. The stamp must be early and this must be
        /// late.</para>
        ///
        /// <para>Node-scalar, where a delay is per-vantage. A break sits on the
        /// node's route home, and while two vantages can legitimately be at
        /// different signal delays off one node, nothing here can yet express a
        /// break on one vantage's branch and not the other's. Say so rather than
        /// pretending: a branch-point break wants the per-vantage shape
        /// <see cref="DelayStamp"/> already has.</para>
        /// </summary>
        bool Lost(string node, double sentAtUt);

        /// <summary>
        /// C#-ONLY. Forget every recorded break, called by
        /// <see cref="Courier.ResetTimeline"/> on a quickload.
        ///
        /// <para>A drop is a statement about one timeline, unlike a delay tier,
        /// which the live capture overwrites every tick and which is therefore
        /// self-correcting across a rewind. Left in place, a break recorded in
        /// the abandoned future would go on dooming light sent before it on a
        /// timeline where the relay is still alive. Dropped whole rather than
        /// pruned by UT, the same treatment the Courier's gap bookkeeping
        /// gets.</para>
        /// </summary>
        void ForgetDrops();

        /// <summary>
        /// C#-ONLY. Names the command centres as they stand now. A stamp taken
        /// from here on serves each of them, and a stamp taken earlier serves
        /// none that was not a centre when it was taken: a centre is not sent
        /// what left before it existed.
        /// </summary>
        void SetCentres(IReadOnlyCollection<string> centres);
    }

    /// <summary>
    /// C# port of <c>mod/sitrep-server/src/stub-network.ts</c>. Semantics must
    /// stay byte-for-byte identical to the TS reference, conformance is
    /// asserted by <c>Sitrep.Core.Tests</c> against the shared golden fixtures
    /// in <c>mod/golden-fixtures/stub-network.json</c>, not by re-deriving
    /// semantics here. If you touch this file, regenerate the fixture from
    /// the TS side (`pnpm --filter @ksp-gonogo/sitrep-server gen:golden-fixtures`)
    /// and re-run `dotnet test` to confirm the two still agree.
    ///
    /// Scriptable point-to-point network model for tests and the reference
    /// delay engine. Every (vantage, node) pair defaults to a fixed delay and
    /// reachability (0 / true unless overridden via the constructor);
    /// individual pairs can be pinned to specific values with
    /// <see cref="SetDelay"/> / <see cref="SetReachable"/>. A default of
    /// <see cref="double.PositiveInfinity"/> is unknown, and
    /// <see cref="SetFallbackVantages"/> limits which vantages the node rows and
    /// the default answer, so a vantage with no row of its own reads unknown.
    ///
    /// Pairs are keyed with a nested <see cref="Dictionary{TKey,TValue}"/>
    /// (vantage -&gt; node -&gt; value) rather than naive string
    /// concatenation, so there's no collision between e.g. ("ab", "c") and
    /// ("a", "bc").
    ///
    /// A global <c>scale</c> (light-speed / delay-scale config) multiplies
    /// every <see cref="DelayTo"/> result: the per-pair value is the *base*
    /// delay, scaled on read. <c>scale = 1</c> (the default) is unscaled.
    /// <c>scale = 0</c> zeroes every pair's delay regardless of base (light
    /// is instant). <see cref="Reachable"/> is never scaled, it's a
    /// separate, binary axis.
    /// </summary>
    public sealed class StubNetwork : INetwork
    {
        private double _defaultDelay;
        private readonly bool _defaultReachable;
        private readonly Dictionary<string, Dictionary<string, double>> _delays =
            new Dictionary<string, Dictionary<string, double>>();
        private readonly Dictionary<string, double> _nodeDelays =
            new Dictionary<string, double>();
        private readonly Dictionary<string, Journey> _nodeJourneys =
            new Dictionary<string, Journey>();
        private readonly Dictionary<string, Dictionary<string, bool>> _reachability =
            new Dictionary<string, Dictionary<string, bool>>();
        private double _scale;

        /*
         * Stamp cache (C#-ONLY, see INetwork.StampFor). Every recorded sample
         * asks for a stamp, and the delay ledger changes at most once a tick
         * while a channel records many times within it, so a stamp is built
         * once per node per ledger change and handed out by reference after
         * that. _revision is bumped by every mutation rather than compared
         * value by value: a counter cannot miss a change, and a comparison
         * over the pair map would cost more than the allocation it saves.
         */
        private readonly Dictionary<string, DelayStamp> _stamps =
            new Dictionary<string, DelayStamp>();
        private int _revision;
        private int _stampedRevision = -1;

        private readonly Dictionary<string, double> _vantageDelays =
            new Dictionary<string, double>();
        private HashSet<string>? _fallbackVantages;

        /// <param name="delay">The whole-network default; <see cref="double.PositiveInfinity"/> makes it unknown. See <see cref="SetDefaultDelay"/>.</param>
        public StubNetwork(double? delay = null, bool? reachable = null, double scale = 1)
        {
            _defaultDelay = delay.HasValue && double.IsPositiveInfinity(delay.Value) ? delay.Value : delay ?? 0;
            _defaultReachable = reachable ?? true;
            _scale = Math.Max(0, scale);
        }

        public double DelayTo(string vantage, string node)
        {
            return JourneyTo(vantage, node).TotalSeconds;
        }

        public Journey JourneyTo(string vantage, string node)
        {
            /*
             * Resolution order: an explicit (vantage, node) pair, then the
             * vantage's own row (SetVantageDelay), then a node-level journey or
             * default (SetNodeJourney / SetNodeDelay), then the global default
             * (SetDefaultDelay). The last two answer only the vantages
             * SetFallbackVantages names, and any other vantage is unknown. A pair
             * or vantage row is scalar-only, so it is always a single hop with no
             * geometry or handles.
             */
            if (_delays.TryGetValue(vantage, out var byNode) && byNode.TryGetValue(node, out var pair))
            {
                return SingleHop(Scaled(pair));
            }
            if (_vantageDelays.TryGetValue(vantage, out var everywhere))
            {
                return SingleHop(Scaled(everywhere));
            }
            if (!SpeaksFor(vantage))
            {
                return SingleHop(double.PositiveInfinity);
            }
            if (_nodeJourneys.TryGetValue(node, out var journey))
            {
                return ScaleJourney(journey);
            }
            return SingleHop(Scaled(NodeOrDefaultDelay(node)));
        }

        private double NodeOrDefaultDelay(string node)
        {
            return _nodeDelays.TryGetValue(node, out var nodeDefault) ? nodeDefault : _defaultDelay;
        }

        /// <summary>"Never" stays never whatever the scale: zero times it is not a number.</summary>
        private double Scaled(double seconds) => double.IsPositiveInfinity(seconds) ? seconds : seconds * _scale;

        /// <summary>Whether the node rows and the whole-network default answer <paramref name="vantage"/>.</summary>
        private bool SpeaksFor(string vantage) => _fallbackVantages == null || _fallbackVantages.Contains(vantage);

        private static Journey SingleHop(double seconds) => new Journey(new[] { new Hop(seconds) });

        /// <summary>
        /// A stored node journey, at the current <see cref="_scale"/>. Hops
        /// carry a signal delay already computed at the config's own
        /// light-speed scale, so this is a second, independent multiplier on
        /// top of that (the same test-only knob every other tier already
        /// applies); production never sets it away from 1, where this hands
        /// the journey back untouched rather than rebuilding an identical
        /// copy.
        /// </summary>
        private Journey ScaleJourney(Journey journey)
        {
            if (_scale == 1.0)
            {
                return journey;
            }
            var hops = new Hop[journey.Hops.Count];
            for (var i = 0; i < hops.Length; i++)
            {
                var hop = journey.Hops[i];
                hops[i] = new Hop(hop.Seconds * _scale, hop.DistanceMeters, hop.TouchesHome, hop.FromHandle, hop.ToHandle);
            }
            return new Journey(hops);
        }

        public DelayStamp StampFor(string node)
        {
            if (_stampedRevision != _revision)
            {
                _stamps.Clear();
                _stampedRevision = _revision;
            }
            if (_stamps.TryGetValue(node, out var cached))
            {
                return cached;
            }

            /*
             * Same tiers, same order, same scaling as DelayTo. The vantage rows are
             * folded in beneath the pair rows, and while the fallback answers only
             * some vantages its figure is written as a row for each of them and the
             * base is unknown, so the stamp carries no rule of its own.
             */
            var baseDelay = Scaled(NodeOrDefaultDelay(node));
            Dictionary<string, double>? byVantage = null;
            foreach (var byNode in _delays)
            {
                if (!byNode.Value.TryGetValue(node, out var pinned))
                {
                    continue;
                }
                byVantage ??= new Dictionary<string, double>();
                byVantage[byNode.Key] = Scaled(pinned);
            }
            foreach (var everywhere in _vantageDelays)
            {
                byVantage ??= new Dictionary<string, double>();
                if (!byVantage.ContainsKey(everywhere.Key))
                {
                    byVantage[everywhere.Key] = Scaled(everywhere.Value);
                }
            }
            if (_fallbackVantages != null)
            {
                foreach (var vantage in _fallbackVantages)
                {
                    byVantage ??= new Dictionary<string, double>();
                    if (!byVantage.ContainsKey(vantage))
                    {
                        byVantage[vantage] = baseDelay;
                    }
                }
                baseDelay = double.PositiveInfinity;
            }

            if (_aboardOf?.Invoke(node) is { } aboard)
            {
                byVantage ??= new Dictionary<string, double>();
                byVantage[aboard] = 0.0;
            }

            var stamp = new DelayStamp(baseDelay, byVantage, _centres.Now, _centres);
            _stamps[node] = stamp;
            return stamp;
        }

        private readonly CentreRoll _centres = new CentreRoll();

        public void SetCentres(IReadOnlyCollection<string> centres)
        {
            var next = new HashSet<string>(centres ?? (IReadOnlyCollection<string>)Array.Empty<string>(), StringComparer.Ordinal);
            if (next.SetEquals(_centres.Now))
            {
                return;
            }
            // A new set, never the old one changed: the stamps already taken hold the old one as who was there then.
            _centres.Set(next);
            _revision++;
        }

        /// <summary>
        /// Set the global delay-scale multiplier applied to every
        /// <see cref="DelayTo"/> pair (0 = instant, 1 = unscaled, N = N times
        /// base delay). Negative values clamp to 0, a negative scale would
        /// schedule deliveries in the past.
        /// </summary>
        public void SetScale(double scale)
        {
            var clamped = Math.Max(0, scale);
            if (clamped == _scale)
            {
                return;
            }
            _scale = clamped;
            _revision++;
        }

        /// <summary>NaN / infinite / negative values clamp to 0: a negative delay would schedule deliveries in the past.</summary>
        private static double ClampSeconds(double seconds) =>
            double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0 ? 0 : seconds;

        /// <summary>
        /// Set the fallback one-way delay returned by <see cref="DelayTo"/> for
        /// any (vantage, node) pair that has no row of its own.
        /// <see cref="double.PositiveInfinity"/> makes the fallback unknown: such a
        /// pair is delivered nothing. NaN and negative values clamp to 0 (a
        /// negative delay would schedule deliveries in the past, matching
        /// <see cref="SetScale"/>'s clamp intent).
        /// </summary>
        public void SetDefaultDelay(double seconds)
        {
            var clamped = double.IsPositiveInfinity(seconds) ? seconds : ClampSeconds(seconds);
            if (clamped == _defaultDelay)
            {
                return;
            }
            _defaultDelay = clamped;
            _revision++;
        }

        /// <summary>
        /// Set the one-way delay for a node, applied to <see cref="DelayTo"/> for
        /// that node from any vantage that has no explicit per-(vantage, node)
        /// <see cref="SetDelay"/> override. This is the per-vessel downlink
        /// primitive: the fleet capture sets each vessel node's own
        /// routed signal delay, and every KSC-observer connection reads it. NaN /
        /// infinite / negative values clamp to 0 (matching
        /// <see cref="SetDefaultDelay"/>). Per-(vantage, node)
        /// <see cref="SetDelay"/> overrides on top of this node-default for
        /// multiple command authorities -- keep both.
        ///
        /// <para>Retires any <see cref="SetNodeJourney"/> held for this node:
        /// a plain scalar write has no hop breakdown to offer, so the node
        /// goes back to the ordinary single-hop journey every other node
        /// gets.</para>
        /// </summary>
        public void SetNodeDelay(string node, double seconds)
        {
            var clamped = ClampSeconds(seconds);
            var hadJourney = _nodeJourneys.Remove(node);
            if (!hadJourney && _nodeDelays.TryGetValue(node, out var held) && held == clamped)
            {
                return;
            }
            _nodeDelays[node] = clamped;
            _revision++;
        }

        public void ForgetNode(string node)
        {
            _nodeDelays.Remove(node);
            _nodeJourneys.Remove(node);
            _drops.Remove(node);
            _stamps.Remove(node);
            foreach (var byNode in _delays.Values)
            {
                byNode.Remove(node);
            }
            foreach (var byNode in _reachability.Values)
            {
                byNode.Remove(node);
            }
            _revision++;
        }

        public void SetNodeJourney(string node, Journey journey)
        {
            _nodeJourneys[node] = journey;
            _nodeDelays[node] = ClampSeconds(journey.TotalSeconds);
            _revision++;
        }

        /// <summary>
        /// Set one delay from <paramref name="vantage"/> to every node: the tier
        /// beneath the pair rows and above the node rows, for a vantage whose
        /// delay does not depend on what it observes.
        /// </summary>
        public void SetVantageDelay(string vantage, double seconds)
        {
            if (_vantageDelays.TryGetValue(vantage, out var held) && held == seconds)
            {
                return;
            }
            _vantageDelays[vantage] = seconds;
            _revision++;
        }

        private Func<string, string?>? _aboardOf;

        /// <summary>
        /// C#-ONLY. Names the vantage aboard a node, or null where a node has none.
        /// Every stamp of that node gives that vantage no delay, so what was taken
        /// before anyone stood there reaches them as soon as they do.
        /// </summary>
        public void SetAboard(Func<string, string?> aboardOf)
        {
            _aboardOf = aboardOf;
            _revision++;
        }

        /// <summary>
        /// Name the vantages the node rows and the whole-network default answer.
        /// Any other vantage with no pair or vantage row of its own reads
        /// <see cref="double.PositiveInfinity"/>, unknown. <c>null</c>, the
        /// default, lets them answer every vantage.
        /// </summary>
        public void SetFallbackVantages(IReadOnlyCollection<string>? vantages)
        {
            if (vantages == null)
            {
                if (_fallbackVantages == null)
                {
                    return;
                }
                _fallbackVantages = null;
                _revision++;
                return;
            }
            var next = new HashSet<string>(vantages, StringComparer.Ordinal);
            if (_fallbackVantages != null && next.SetEquals(_fallbackVantages))
            {
                return;
            }
            _fallbackVantages = next;
            _revision++;
        }

        /// <summary>
        /// C#-ONLY. Whether <see cref="DelayTo"/> answers this pair from a row
        /// written for the pair, for the vantage, or for the node where the node
        /// rows answer this vantage, rather than from the whole-network default.
        /// </summary>
        public bool HasDelayFor(string vantage, string node) =>
            (_delays.TryGetValue(vantage, out var byNode) && byNode.ContainsKey(node))
            || _vantageDelays.ContainsKey(vantage)
            || (SpeaksFor(vantage) && (_nodeDelays.ContainsKey(node) || _nodeJourneys.ContainsKey(node)));

        /// <summary>
        /// C#-ONLY. Whether a finite delay to <paramref name="node"/> is written
        /// for the node itself or for any vantage but
        /// <paramref name="ignoredVantage"/>.
        /// </summary>
        public bool HasFiniteDelayTo(string node, string ignoredVantage)
        {
            if (_nodeDelays.ContainsKey(node) || _nodeJourneys.ContainsKey(node))
            {
                return true;
            }
            foreach (var byNode in _delays)
            {
                if (byNode.Key != ignoredVantage
                    && byNode.Value.TryGetValue(node, out var seconds)
                    && !double.IsInfinity(seconds)
                    && !double.IsNaN(seconds))
                {
                    return true;
                }
            }
            return false;
        }

        public bool Reachable(string vantage, string node)
        {
            return _reachability.TryGetValue(vantage, out var byNode) && byNode.TryGetValue(node, out var value)
                ? value
                : _defaultReachable;
        }

        public void SetDelay(string vantage, string node, double seconds)
        {
            if (_delays.TryGetValue(vantage, out var byNode)
                && byNode.TryGetValue(node, out var held)
                && held == seconds)
            {
                return;
            }
            Set(_delays, vantage, node, seconds);
            _revision++;
        }

        public void ClearDelay(string vantage, string node)
        {
            if (_delays.TryGetValue(vantage, out var byNode) && byNode.Remove(node))
            {
                _revision++;
            }
        }

        public void SetReachable(string vantage, string node, bool ok)
        {
            Set(_reachability, vantage, node, ok);
        }

        /*
         * The recorded breaks, per node, ordered by the UT each opened at. See
         * INetwork.DropPath.
         *
         * A list rather than one entry because a route can break more than once
         * over a session, and an occultation every orbit is the ordinary case
         * rather than the exotic one. It is unbounded, which is a real cost
         * stated rather than hidden: three doubles per break, against a break
         * rate measured in orbits and a sample rate measured in seconds.
         * Pruning wants to know the oldest sample still in flight, which is the
         * Courier's _owedScenes and not the ledger's to see, so it is
         * deliberately not attempted from here.
         *
         * Lost is asked once per archived sample on every subscribe, so the
         * list is ordered and read through a window: a break only ever catches
         * light sent within its own light-seconds-out of the instant it opened,
         * so the candidates for one send time are the few breaks whose opening
         * lies within the node's widest such reach of it.
         *
         * No _revision bump on write: a break changes no delay, so every cached
         * DelayStamp stays valid (INetwork.DropPath).
         */
        private sealed class DropLedger
        {
            public readonly List<PathDrop> ByOpening = new List<PathDrop>();
            public double WidestReach;
        }

        private readonly Dictionary<string, DropLedger> _drops =
            new Dictionary<string, DropLedger>();

        /// <summary>The first index in <paramref name="byOpening"/> whose break opened at or after <paramref name="atUt"/>.</summary>
        private static int FirstOpenedAtOrAfter(List<PathDrop> byOpening, double atUt)
        {
            var lo = 0;
            var hi = byOpening.Count;
            while (lo < hi)
            {
                var mid = lo + (hi - lo) / 2;
                if (byOpening[mid].AtUt < atUt)
                {
                    lo = mid + 1;
                }
                else
                {
                    hi = mid;
                }
            }
            return lo;
        }

        /// <summary>
        /// Margin on the window edges, so a rounding difference between the
        /// window's arithmetic and <see cref="PathDrop.Caught"/>'s never drops a
        /// candidate: <c>Caught</c> itself is always the judge.
        /// </summary>
        private static double WindowMargin(double ut, double reach) =>
            1e-9 * (Math.Abs(ut) + reach) + 1e-6;

        public void DropPath(
            string node,
            double atUt,
            double lightSecondsOut,
            double restoredAtUt = double.PositiveInfinity)
        {
            // A NaN position would make every comparison in PathDrop.Caught
            // false, i.e. silently record a break that catches nothing. Clamped
            // to a break at the node itself, which catches nothing either but
            // says so, and matches the NaN clamps on every delay setter above.
            var outSeconds = double.IsNaN(lightSecondsOut) || lightSecondsOut < 0
                ? 0
                : lightSecondsOut;
            if (double.IsNaN(atUt))
            {
                return;
            }
            if (!_drops.TryGetValue(node, out var ledger))
            {
                ledger = new DropLedger();
                _drops[node] = ledger;
            }

            /*
             * A break opening while the node is still blinded by an earlier one
             * sits on a route the node is not feeding. It has not learned to
             * re-target yet, so it is still pushing signal down the route the
             * earlier break killed, and everything it sends until it learns is
             * retired by that break already.
             *
             * Kept off the books rather than recorded, because this one's own
             * blind window can run PAST the instant the node re-targets, and
             * light sent after that instant rides a route this break never sat
             * on. A wrongly-declared break deletes telemetry that physically
             * arrived, so the uncertainty resolves to delivering.
             */
            var held = ledger.ByOpening;
            var from = FirstOpenedAtOrAfter(held, atUt - ledger.WidestReach - WindowMargin(atUt, ledger.WidestReach));
            for (var i = from; i < held.Count; i++)
            {
                if (held[i].AtUt > atUt)
                {
                    break;
                }
                if (held[i].Blinded(atUt))
                {
                    return;
                }
            }

            var at = FirstOpenedAtOrAfter(held, atUt);
            while (at < held.Count && held[at].AtUt == atUt)
            {
                at++;
            }
            held.Insert(at, new PathDrop(atUt, outSeconds, restoredAtUt));
            if (outSeconds > ledger.WidestReach)
            {
                ledger.WidestReach = outSeconds;
            }
        }

        public bool Lost(string node, double sentAtUt)
        {
            if (!_drops.TryGetValue(node, out var ledger))
            {
                return false;
            }
            var held = ledger.ByOpening;
            var margin = WindowMargin(sentAtUt, ledger.WidestReach);
            var from = FirstOpenedAtOrAfter(held, sentAtUt - ledger.WidestReach - margin);
            var to = sentAtUt + ledger.WidestReach + margin;
            for (var i = from; i < held.Count && held[i].AtUt <= to; i++)
            {
                if (held[i].Caught(sentAtUt))
                {
                    return true;
                }
            }
            return false;
        }

        public void ForgetDrops()
        {
            _drops.Clear();
        }

        private static void Set<TValue>(
            Dictionary<string, Dictionary<string, TValue>> map,
            string vantage,
            string node,
            TValue value)
        {
            if (!map.TryGetValue(vantage, out var byNode))
            {
                byNode = new Dictionary<string, TValue>();
                map[vantage] = byNode;
            }
            byNode[node] = value;
        }
    }
}
