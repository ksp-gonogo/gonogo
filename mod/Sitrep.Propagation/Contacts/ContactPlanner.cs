using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Propagation.Visibility;

namespace Sitrep.Propagation.Contacts
{
    /// <summary>
    /// One place that can hold a link: a craft on its orbit, or a point fixed to
    /// a body's surface (a ground station, or a craft that is landed).
    /// </summary>
    public sealed class PlanNode
    {
        private PlanNode(
            string id,
            int bodyIndex,
            PropagationTarget? orbit,
            SecularOrbit? secular,
            RotatingGroundStation? surface,
            double? validUntilUt,
            object? remembered = null,
            double? groundRadiusMeters = null,
            double? pathFromUt = null)
        {
            Id = id;
            BodyIndex = bodyIndex;
            Orbit = orbit;
            Secular = secular;
            Surface = surface;
            ValidUntilUt = validUntilUt;
            Remembered = remembered;
            GroundRadiusMeters = groundRadiusMeters;
            PathFromUt = pathFromUt;
        }

        /// <summary>
        /// What a <see cref="PlanPositions"/> remembers this node's solved
        /// positions under, or null to solve them afresh for every plan. Two
        /// nodes carrying the same object are the same craft on the same orbit,
        /// whichever plan they are in.
        /// </summary>
        public object? Remembered { get; }

        /// <summary>This node, with its solved positions remembered under <paramref name="key"/>.</summary>
        public PlanNode RememberedAs(object key) =>
            new PlanNode(Id, BodyIndex, Orbit, Secular, Surface, ValidUntilUt, key, GroundRadiusMeters, PathFromUt);

        /// <summary>
        /// The radius of the sphere about its own body that the node's path cannot
        /// pass inside, in metres, or null for a path carried wherever it goes.
        /// </summary>
        public double? GroundRadiusMeters { get; }

        /// <summary>When the node's path was read, from which it is followed down to the ground; null for the start of the plan.</summary>
        public double? PathFromUt { get; }

        /// <summary>
        /// This craft, set down on its body where its path first meets the sphere
        /// of <paramref name="radiusMeters"/> after <paramref name="pathFromUt"/>,
        /// and at rest on the turning body from then on. A craft read already
        /// below that sphere is set down where its path first falls below the
        /// height it was read at. A craft fixed to a surface is unchanged.
        /// </summary>
        public PlanNode MeetingGround(double radiusMeters, double pathFromUt) =>
            Orbit == null
                ? this
                : new PlanNode(Id, BodyIndex, Orbit, Secular, Surface, ValidUntilUt, Remembered, radiusMeters, pathFromUt);

        /// <summary>The node's id, in the <c>commandCentre.roster</c> vocabulary (<c>"ground:&lt;name&gt;"</c>, <c>"vessel:&lt;guid&gt;"</c>).</summary>
        public string Id { get; }

        /// <summary>The body the node orbits, or stands on.</summary>
        public int BodyIndex { get; }

        /// <summary>The node's orbit, for a craft that is not fixed to a surface.</summary>
        public PropagationTarget? Orbit { get; }

        /// <summary>The drift the node's orbit is carried forward with, or null to carry it on its conic.</summary>
        public SecularOrbit? Secular { get; }

        /// <summary>The node's place on its body, for one fixed to the surface.</summary>
        public RotatingGroundStation? Surface { get; }

        /// <summary>How far ahead the node's position can be trusted, or null for the whole plan.</summary>
        public double? ValidUntilUt { get; }

        /// <summary>A craft on its orbit around <paramref name="orbit"/>'s parent body.</summary>
        public static PlanNode Orbiting(string id, PropagationTarget orbit, double? validUntilUt = null) =>
            new PlanNode(id, orbit.ParentBodyIndex, orbit, null, null, validUntilUt);

        /// <summary>
        /// A craft around <paramref name="orbit"/>'s parent body whose orbit drifts
        /// as <paramref name="secular"/> says. It is trusted no further than the
        /// sooner of <paramref name="validUntilUt"/> and the seed's own span.
        /// </summary>
        public static PlanNode Drifting(string id, PropagationTarget orbit, SecularOrbit secular, double? validUntilUt = null) =>
            new PlanNode(id, orbit.ParentBodyIndex, orbit, secular, null, Sooner(validUntilUt, secular.ValidUntilUt));

        /// <summary>A point fixed to the surface of body <paramref name="bodyIndex"/>.</summary>
        public static PlanNode OnSurface(string id, int bodyIndex, RotatingGroundStation surface) =>
            new PlanNode(id, bodyIndex, null, null, surface, null);

        private static double? Sooner(double? a, double? b) =>
            a == null ? b : b == null ? a : Math.Min(a.Value, b.Value);
    }

    /// <summary>Two nodes the plan predicts contact between, with what can block or limit their link.</summary>
    public sealed class PlanPair
    {
        public PlanPair(string a, string b, IReadOnlyList<OccludingBody> occluders, double? maxRangeMeters, IContactLinkModel? link = null, string? noReachReason = null, int? sharedBodyIndex = null)
        {
            SharedBodyIndex = sharedBodyIndex;
            A = a;
            B = b;
            Occluders = occluders ?? new OccludingBody[0];
            MaxRangeMeters = maxRangeMeters;
            Link = link;
            NoReachReason = noReachReason;
        }

        /// <summary>
        /// The nearest body both ends go round, on, or with: their planet for two craft of
        /// one planet and its moons, the star for craft of two planets. What moved while
        /// light crossed is measured about it. Null to measure it in the plan's frame.
        /// </summary>
        public int? SharedBodyIndex { get; }

        /// <summary>Why <see cref="MaxRangeMeters"/> is 0, as the comms model gave it, or null.</summary>
        public string? NoReachReason { get; }

        /// <summary>One end, by <see cref="PlanNode.Id"/>.</summary>
        public string A { get; }

        /// <summary>The other end, by <see cref="PlanNode.Id"/>.</summary>
        public string B { get; }

        /// <summary>The bodies that can come between the two ends, each with the radius the comms model blocks at.</summary>
        public IReadOnlyList<OccludingBody> Occluders { get; }

        /// <summary>How far the elected comms model carries this link: null for no limit, 0 for none at all.</summary>
        public double? MaxRangeMeters { get; }

        /// <summary>
        /// What the backend says about the link beyond line of sight: where its
        /// dishes point and how wide they see. When present it replaces
        /// <see cref="MaxRangeMeters"/>, whose range it already includes.
        /// </summary>
        public IContactLinkModel? Link { get; }
    }

    /// <summary>One predicted stretch of contact between a pair.</summary>
    public readonly struct ContactWindow
    {
        public ContactWindow(double? openUt, double? closeUt, string? fromDish = null, string? toDish = null)
        {
            OpenUt = openUt;
            CloseUt = closeUt;
            FromDish = fromDish;
            ToDish = toDish;
        }

        /// <summary>When contact begins, or null when it is already open at the start of the plan.</summary>
        public double? OpenUt { get; }

        /// <summary>When contact ends, or null when it is still open at the end of the pair's horizon.</summary>
        public double? CloseUt { get; }

        /// <summary>The dish on the pair's <c>A</c> end that carries this stretch of contact, when the link model names one.</summary>
        public string? FromDish { get; }

        /// <summary>The dish on the pair's <c>B</c> end that carries this stretch of contact, when the link model names one.</summary>
        public string? ToDish { get; }
    }

    /// <summary>
    /// A stretch of time in which one node could turn an idle dish to a peer and
    /// carry a message the peer can already receive: no contact on the dish's
    /// own aim, and the turned dish would close the link.
    /// </summary>
    public readonly struct RetargetWindow
    {
        public RetargetWindow(string nodeId, string dishId, string peerId, double openUt, double closeUt)
        {
            NodeId = nodeId;
            DishId = dishId;
            PeerId = peerId;
            OpenUt = openUt;
            CloseUt = closeUt;
        }

        /// <summary>The node that turns.</summary>
        public string NodeId { get; }

        /// <summary>The dish it would turn.</summary>
        public string DishId { get; }

        /// <summary>The node the dish would be turned to.</summary>
        public string PeerId { get; }

        public double OpenUt { get; }

        public double CloseUt { get; }
    }

    /// <summary>A pair's predicted windows over its horizon.</summary>
    public sealed class PairPlan
    {
        /// <summary>The speed of light, in metres per second.</summary>
        public const double SpeedOfLight = 299_792_458.0;

        private readonly double _fromUt;
        private readonly double _stepSeconds;
        private readonly double[] _separation;
        private readonly IContactPositions? _positions;
        private readonly Vector3d?[]? _placesOfA;
        private readonly Vector3d?[]? _placesOfB;
        private readonly Vector3d?[]? _placesOfShared;

        /// <param name="positions">Where the plan's nodes and bodies are, for placing a hop, or null for a pair planned without them.</param>
        /// <param name="separationMeters">
        /// The pair's separation at each grid point from <paramref name="fromUt"/>,
        /// <paramref name="stepSeconds"/> apart, which is what a signal delay is read
        /// from. Empty for a pair planned without it.
        /// </param>
        /// <param name="placesOfA">
        /// Where <paramref name="a"/> is at each of the same grid points, in metres in the
        /// plan's frame, or null for a pair planned without it. Shared with every other pair of the same node, so it may
        /// run past the pair's own grid; never written once the pair is made.
        /// </param>
        /// <param name="placesOfB">The same for <paramref name="b"/>.</param>
        /// <param name="placesOfShared">The same for the body the two ends share, or null where that is the body the plan's frame is centred on.</param>
        public PairPlan(
            string a,
            string b,
            double horizonUt,
            IReadOnlyList<ContactWindow> windows,
            double fromUt = 0.0,
            double stepSeconds = 0.0,
            double[]? separationMeters = null,
            IReadOnlyList<RetargetWindow>? retargetWindows = null,
            IContactPositions? positions = null,
            string? noReachReason = null,
            IReadOnlyList<ContactWindow>? notKnown = null,
            IReadOnlyList<RetargetWindow>? retargetNotKnown = null,
            Vector3d?[]? placesOfA = null,
            Vector3d?[]? placesOfB = null,
            Vector3d?[]? placesOfShared = null)
        {
            _placesOfA = placesOfA;
            _placesOfB = placesOfB;
            _placesOfShared = placesOfShared;
            RetargetNotKnown = retargetNotKnown ?? new RetargetWindow[0];
            _positions = positions;
            NotKnown = notKnown ?? new ContactWindow[0];
            NoReachReason = noReachReason;
            A = a;
            B = b;
            HorizonUt = horizonUt;
            Windows = windows;
            RetargetWindows = retargetWindows ?? new RetargetWindow[0];
            _fromUt = fromUt;
            _stepSeconds = stepSeconds;
            _separation = separationMeters ?? new double[0];
        }

        /// <summary>
        /// The pair's separation at <paramref name="ut"/>, in metres, interpolated
        /// between the grid points it was planned on, or null outside them.
        /// </summary>
        public double? SeparationAt(double ut)
        {
            if (_separation.Length == 0 || !(_stepSeconds > 0.0))
            {
                return null;
            }
            var position = (ut - _fromUt) / _stepSeconds;
            if (double.IsNaN(position) || position < 0.0 || position > _separation.Length - 1)
            {
                return null;
            }
            var below = (int)Math.Floor(position);
            if (below >= _separation.Length - 1)
            {
                return _separation[_separation.Length - 1];
            }
            var fraction = position - below;
            return _separation[below] + ((_separation[below + 1] - _separation[below]) * fraction);
        }

        /// <summary>
        /// How far light goes from one end, where it is at <paramref name="leaveUt"/>, to
        /// the other, where it is at <paramref name="landUt"/>, in metres, or null where
        /// <see cref="SeparationAt"/> of the landing is. Both are placed about the body the
        /// two ends share, so two craft of one planet are not parted by the planet's own
        /// way round its star. A pair planned without the places of its ends is measured
        /// between them at the landing.
        /// </summary>
        /// <param name="fromA">Whether <see cref="A"/> sends, rather than <see cref="B"/>.</param>
        public double? LightPath(bool fromA, double leaveUt, double landUt)
        {
            var apart = SeparationAt(landUt);
            var sender = fromA ? _placesOfA : _placesOfB;
            var receiver = fromA ? _placesOfB : _placesOfA;
            if (apart == null || sender == null || receiver == null || !(leaveUt >= _fromUt && leaveUt <= landUt))
            {
                return apart;
            }
            var leave = GridPoint(leaveUt, out var leaveFraction);
            var land = GridPoint(landUt, out var landFraction);
            if (!Placed(sender, leave) || !Placed(sender, land) || !Placed(receiver, land))
            {
                return apart;
            }
            var moved = PlaceAt(sender, land, landFraction);
            var left = PlaceAt(sender, leave, leaveFraction);
            if (_placesOfShared != null)
            {
                left += PlaceAt(_placesOfShared, land, landFraction) - PlaceAt(_placesOfShared, leave, leaveFraction);
            }
            var lands = PlaceAt(receiver, land, landFraction);
            /*
             * The separation is solved and the places are drawn straight between grid
             * points, so only what the sender's own movement adds is taken from the places.
             */
            return apart.Value + ((lands - left).Magnitude() - (lands - moved).Magnitude());
        }

        /// <summary>The grid point an instant inside the pair's grid follows, never the last one, and how far past it the instant is, as a share of a step.</summary>
        private int GridPoint(double ut, out double fraction)
        {
            var position = (ut - _fromUt) / _stepSeconds;
            var below = Math.Min((int)position, _separation.Length - 2);
            fraction = position - below;
            return below;
        }

        private static bool Placed(Vector3d?[] places, int point) => places[point].HasValue && places[point + 1].HasValue;

        private static Vector3d PlaceAt(Vector3d?[] places, int point, double fraction)
        {
            var from = places[point].GetValueOrDefault();
            return from + ((places[point + 1].GetValueOrDefault() - from) * fraction);
        }

        /// <summary>This plan with <paramref name="retargets"/> as its retarget windows.</summary>
        internal PairPlan WithRetargetWindows(IReadOnlyList<RetargetWindow> retargets, IReadOnlyList<RetargetWindow> retargetNotKnown) =>
            new PairPlan(A, B, HorizonUt, Windows, _fromUt, _stepSeconds, _separation, retargets, _positions, NoReachReason, NotKnown, retargetNotKnown, _placesOfA, _placesOfB, _placesOfShared);

        /// <summary>
        /// Where the two ends of a hop between this pair are at <paramref name="ut"/>,
        /// the end named <paramref name="from"/> first, or null for a pair planned
        /// without positions or a node the plan does not place.
        /// </summary>
        public ContactHopGeometry? GeometryAt(string from, double ut)
        {
            if (_positions == null)
            {
                return null;
            }
            var to = string.Equals(from, A, StringComparison.Ordinal) ? B : A;
            var fromAt = _positions.NodeAt(from, ut);
            var toAt = _positions.NodeAt(to, ut);
            return fromAt == null || toAt == null ? (ContactHopGeometry?)null : new ContactHopGeometry(fromAt.Value, toAt.Value, _positions);
        }

        /// <summary>Where every node and body is at any instant, as the plan was made, or null for a pair planned without positions.</summary>
        public IContactPositions? Positions => _positions;

        public string A { get; }

        public string B { get; }

        /// <summary>Why the pair has no reach, as its <see cref="PlanPair.NoReachReason"/> gave it, or null.</summary>
        public string? NoReachReason { get; }

        /// <summary>The last instant this pair is predicted for: the plan's horizon, or sooner where either end cannot be propagated that far.</summary>
        public double HorizonUt { get; }

        /// <summary>Every window of contact up to <see cref="HorizonUt"/>, in time order. Empty when the pair never has contact in that span.</summary>
        public IReadOnlyList<ContactWindow> Windows { get; }

        /// <summary>
        /// The stretches in which the pair's link model cannot say whether the
        /// two are in contact, in time order. No window covers any of them.
        /// Empty when every moment is known.
        /// </summary>
        public IReadOnlyList<ContactWindow> NotKnown { get; }

        /// <summary>
        /// The stretches in which either end could turn an idle dish to the other and
        /// carry a message, in time order. Empty without a retarget model.
        /// </summary>
        public IReadOnlyList<RetargetWindow> RetargetWindows { get; }

        /// <summary>
        /// The stretches in which the retarget model cannot say whether turning a dish
        /// would carry a message, as the same windows <see cref="RetargetWindows"/> uses.
        /// No retarget window covers any of them. Empty when every moment is known.
        /// </summary>
        public IReadOnlyList<RetargetWindow> RetargetNotKnown { get; }
    }

    /// <summary>The predicted contact windows for every pair asked about, and what it cost to work them out.</summary>
    public sealed class ContactPlan
    {
        public ContactPlan(double fromUt, double horizonUt, double stepSeconds, IReadOnlyList<PairPlan> pairs, long positionSolves, long marginEvaluations, IReadOnlyList<string>? defects = null)
        {
            Defects = defects ?? new string[0];
            FromUt = fromUt;
            HorizonUt = horizonUt;
            StepSeconds = stepSeconds;
            Pairs = pairs;
            PositionSolves = positionSolves;
            MarginEvaluations = marginEvaluations;
        }

        public double FromUt { get; }

        public double HorizonUt { get; }

        /// <summary>The sweep step: no window shorter than twice this is guaranteed to be found.</summary>
        public double StepSeconds { get; }

        public IReadOnlyList<PairPlan> Pairs { get; }

        /// <summary>
        /// Where every body is at any instant, and how the provider turns it, as the plan
        /// was made, or null for a plan with no pair or none planned with positions.
        /// </summary>
        public IContactPositions? Positions
        {
            get
            {
                foreach (var pair in Pairs)
                {
                    if (pair.Positions != null)
                    {
                        return pair.Positions;
                    }
                }

                return null;
            }
        }

        /// <summary>
        /// Each link model that threw or answered with something that is not a
        /// number, by its model and its pair. Its pair was planned on range alone.
        /// A defect in the model, for the host to report.
        /// </summary>
        public IReadOnlyList<string> Defects { get; }

        private Dictionary<string, List<(PairPlan Pair, string Other)>>? _adjacency;

        /// <summary>
        /// Every pair each node is an end of, with the node at its other end, built
        /// on first use and kept with this plan, so a node routing thousands of
        /// messages against one plan builds it once. Any thread.
        /// </summary>
        internal Dictionary<string, List<(PairPlan Pair, string Other)>> Adjacency
        {
            get
            {
                var built = System.Threading.Volatile.Read(ref _adjacency);
                if (built != null)
                {
                    return built;
                }
                built = BuildAdjacency();
                return System.Threading.Interlocked.CompareExchange(ref _adjacency, built, null) ?? built;
            }
        }

        private Dictionary<string, List<(PairPlan Pair, string Other)>> BuildAdjacency()
        {
            var adjacency = new Dictionary<string, List<(PairPlan, string)>>(StringComparer.Ordinal);
            void Add(string from, string to, PairPlan pair)
            {
                if (!adjacency.TryGetValue(from, out var list))
                {
                    list = new List<(PairPlan, string)>();
                    adjacency[from] = list;
                }
                list.Add((pair, to));
            }
            foreach (var pair in Pairs)
            {
                Add(pair.A, pair.B, pair);
                Add(pair.B, pair.A, pair);
            }
            return adjacency;
        }

        /// <summary>
        /// Where the two ends of a hop from <paramref name="from"/> to <paramref name="to"/>
        /// are at <paramref name="ut"/>, or null when the plan holds no positions for the pair.
        /// </summary>
        public ContactHopGeometry? HopGeometry(string from, string to, double ut)
        {
            foreach (var pair in Pairs)
            {
                var forward = string.Equals(pair.A, from, StringComparison.Ordinal) && string.Equals(pair.B, to, StringComparison.Ordinal);
                var reverse = string.Equals(pair.A, to, StringComparison.Ordinal) && string.Equals(pair.B, from, StringComparison.Ordinal);
                if (forward || reverse)
                {
                    return pair.GeometryAt(from, ut);
                }
            }
            return null;
        }

        /// <summary>
        /// Whether <paramref name="other"/> predicts the same contacts as this plan
        /// over the span both cover: every pair has the same windows, their edges
        /// within <paramref name="toleranceSeconds"/>. A later start, a later
        /// horizon or a window past the shorter horizon is not a difference, since
        /// each round plans from where it was asked and a held message was routed
        /// by what the plan said of the span they share.
        /// </summary>
        public bool SameContactsAs(ContactPlan other, double toleranceSeconds)
        {
            var lo = Math.Max(FromUt, other.FromUt);
            var windowsOf = new Dictionary<(string, string), PairPlan>();
            foreach (var pair in Pairs)
            {
                windowsOf[(pair.A, pair.B)] = pair;
            }
            var seen = new HashSet<(string, string)>();
            foreach (var pair in other.Pairs)
            {
                var key = (pair.A, pair.B);
                seen.Add(key);
                windowsOf.TryGetValue(key, out var mine);
                if (!SameWindows(mine, pair, lo, toleranceSeconds))
                {
                    return false;
                }
            }
            foreach (var pair in Pairs)
            {
                if (!seen.Contains((pair.A, pair.B)) && !SameWindows(pair, null, lo, toleranceSeconds))
                {
                    return false;
                }
            }
            return true;
        }

        private static bool SameWindows(PairPlan? a, PairPlan? b, double lo, double tolerance)
        {
            var hi = Math.Min(a?.HorizonUt ?? double.PositiveInfinity, b?.HorizonUt ?? double.PositiveInfinity);
            return SameSpans(Clip(a?.Windows, lo, hi), Clip(b?.Windows, lo, hi), tolerance)
                && SameSpans(Clip(a?.NotKnown, lo, hi), Clip(b?.NotKnown, lo, hi), tolerance);
        }

        private static bool SameSpans(List<(double Open, double Close)> left, List<(double Open, double Close)> right, double tolerance)
        {
            if (left.Count != right.Count)
            {
                return false;
            }
            for (var i = 0; i < left.Count; i++)
            {
                if (Math.Abs(left[i].Open - right[i].Open) > tolerance || Math.Abs(left[i].Close - right[i].Close) > tolerance)
                {
                    return false;
                }
            }
            return true;
        }

        private static List<(double Open, double Close)> Clip(IReadOnlyList<ContactWindow>? windows, double lo, double hi)
        {
            var clipped = new List<(double Open, double Close)>();
            if (windows == null || hi <= lo)
            {
                return clipped;
            }
            foreach (var window in windows)
            {
                var open = Math.Max(window.OpenUt ?? lo, lo);
                var close = Math.Min(window.CloseUt ?? hi, hi);
                if (close > open)
                {
                    clipped.Add((open, close));
                }
            }
            return clipped;
        }

        /// <summary>How many positions were solved through the propagator, the term that dominates the cost.</summary>
        public long PositionSolves { get; }

        /// <summary>How many pair margins were evaluated, on the grid and while refining crossings.</summary>
        public long MarginEvaluations { get; }
    }

    /// <summary>
    /// Predicts when each pair of nodes can talk, by sweeping a continuous
    /// margin (worst occluder, reach) over a shared time grid.
    ///
    /// <para>Positions on the grid are solved once per node and shared by every
    /// pair the node is in, because with many nodes the propagator, not the
    /// geometry, is the cost: a pair-at-a-time sweep would solve each node once
    /// per pair it belongs to. Only the bisection that refines a crossing solves
    /// off the grid.</para>
    ///
    /// <para>KSP-free and thread-free: every input is captured before the call,
    /// so it can run anywhere.</para>
    /// </summary>
    /// <summary>
    /// Solved positions kept from one plan to the next, so plans that share a
    /// node on the same orbit solve it once between them. Two command centres
    /// that have heard the same news of a craft plan it from the same positions.
    ///
    /// <para>It holds one grid: a frame, a step, and instants that are whole
    /// multiples of the step (see <see cref="ContactPlanner.OnGrid"/>). A plan
    /// on any other grid solves for itself and leaves this alone. Not safe to
    /// share between two plans running at once.</para>
    /// </summary>
    public sealed class PlanPositions
    {
        private readonly Dictionary<object, Dictionary<long, Vector3d>> _byKey = new Dictionary<object, Dictionary<long, Vector3d>>();
        private readonly Dictionary<int, object> _bodyKeys = new Dictionary<int, object>();

        public PlanPositions(int frameBodyIndex, double stepSeconds)
        {
            FrameBodyIndex = frameBodyIndex;
            StepSeconds = stepSeconds;
        }

        public int FrameBodyIndex { get; }

        public double StepSeconds { get; }

        /// <summary>How many positions are held.</summary>
        public long Count
        {
            get
            {
                long count = 0;
                foreach (var row in _byKey.Values)
                {
                    count += row.Count;
                }
                return count;
            }
        }

        /// <summary>Whether a plan in this frame, from <paramref name="fromUt"/> at <paramref name="stepSeconds"/>, lands on this grid.</summary>
        public bool Fits(int frameBodyIndex, double fromUt, double stepSeconds)
        {
            if (frameBodyIndex != FrameBodyIndex || stepSeconds != StepSeconds)
            {
                return false;
            }
            var index = Math.Round(fromUt / stepSeconds);
            return Math.Abs((index * stepSeconds) - fromUt) <= 1e-9 * Math.Max(1.0, Math.Abs(fromUt));
        }

        /// <summary>
        /// Forgets every node not in <paramref name="live"/>, and every instant
        /// before <paramref name="fromUt"/>. Bodies are always kept.
        /// </summary>
        public void Keep(ICollection<object> live, double fromUt)
        {
            var first = (long)Math.Floor(fromUt / StepSeconds);
            var bodies = new HashSet<object>(_bodyKeys.Values);
            foreach (var key in new List<object>(_byKey.Keys))
            {
                if (!bodies.Contains(key) && !live.Contains(key))
                {
                    _byKey.Remove(key);
                    continue;
                }
                var row = _byKey[key];
                foreach (var index in new List<long>(row.Keys))
                {
                    if (index < first)
                    {
                        row.Remove(index);
                    }
                }
            }
        }

        internal object BodyKey(int bodyIndex)
        {
            if (!_bodyKeys.TryGetValue(bodyIndex, out var key))
            {
                key = new object();
                _bodyKeys[bodyIndex] = key;
            }
            return key;
        }

        internal bool TryGet(object key, long index, out Vector3d position)
        {
            position = default;
            return _byKey.TryGetValue(key, out var row) && row.TryGetValue(index, out position);
        }

        internal void Put(object key, long index, Vector3d position)
        {
            if (!_byKey.TryGetValue(key, out var row))
            {
                row = new Dictionary<long, Vector3d>();
                _byKey[key] = row;
            }
            row[index] = position;
        }
    }

    public static class ContactPlanner
    {
        /// <summary>How far above its surface a point fixed to it is taken to see from, in metres, when it is tested for line of sight against another such point.</summary>
        public const double SurfaceMastMeters = 10.0;

        /// <summary>How far inside an occluder an end of a pair has to be, in metres, before it is taken to have sunk below it rather than to stand on it.</summary>
        public const double SunkToleranceMeters = 1e-3;

        /// <summary>How finely the instant a craft's path meets the ground is placed, in seconds.</summary>
        public const double LandingToleranceSeconds = 1e-3;

        /// <summary>The most samples spent following one craft's path down to the ground in one plan.</summary>
        public const int MaxLandingSamples = 20_000;

        /// <summary>Grid samples per shortest cycle among the nodes: enough to see a window a seventy-second of a cycle long.</summary>
        public const int StepsPerShortestCycle = 72;

        /// <summary>The grid's sample cap per plan; a longer horizon or a faster node widens the step instead.</summary>
        public const int MaxGridSamples = 20_000;

        /// <summary>The finest step worth sweeping at, in seconds.</summary>
        public const double MinStepSeconds = 1.0;

        /// <summary>
        /// The grid step for these nodes over <paramref name="horizonSeconds"/>:
        /// the shortest orbital or rotation cycle divided by
        /// <see cref="StepsPerShortestCycle"/>, no finer than
        /// <see cref="MinStepSeconds"/> and no finer than the sample cap allows.
        /// </summary>
        public static double StepFor(IReadOnlyList<PlanNode> nodes, IPropagationProvider propagator, double horizonSeconds)
        {
            double? shortest = null;
            foreach (var node in nodes)
            {
                double? cycle = node.Orbit != null
                    ? NoFasterThanTheGround(node, propagator.CharacteristicCycleSeconds(node.Orbit.Value))
                    : Math.Abs(node.Surface!.Value.RotationPeriodSeconds);
                if (cycle != null && cycle.Value > 0.0 && !double.IsInfinity(cycle.Value)
                    && (shortest == null || cycle.Value < shortest.Value))
                {
                    shortest = cycle.Value;
                }
            }

            var step = shortest == null ? horizonSeconds / MaxGridSamples : shortest.Value / StepsPerShortestCycle;
            step = Math.Max(step, MinStepSeconds);
            return Math.Max(step, horizonSeconds / MaxGridSamples);
        }

        /*
         * A craft whose path meets the ground is on a conic far smaller than its body, and
         * that conic's period is no measure of how fast it crosses anyone's sky: nothing
         * slower than orbital speed moves over its body faster than an orbit grazing the
         * ground sphere does. Its cycle is taken as no shorter than that orbit's, so a pod
         * on a parachute does not refine every pair's grid several times over for the seconds it has
         * left in the air.
         */
        private static double? NoFasterThanTheGround(PlanNode node, double? cycle)
        {
            if (cycle == null || !(node.GroundRadiusMeters is double radius) || !(radius > 0.0)
                || !(node.Orbit!.Value.Osculating is OrbitElements conic) || !(conic.Mu > 0.0))
            {
                return cycle;
            }
            var grazing = 2.0 * Math.PI * Math.Sqrt(radius * radius * radius / conic.Mu);
            return Math.Max(cycle.Value, grazing);
        }

        /// <summary>
        /// Predicts every pair's contact windows from <paramref name="fromUt"/>
        /// over <paramref name="horizonSeconds"/>, in a frame centred on body
        /// <paramref name="frameBodyIndex"/>. A pair naming an unknown node is
        /// skipped rather than guessed at.
        /// </summary>
        public static ContactPlan Plan(
            IReadOnlyList<PlanNode> nodes,
            IReadOnlyList<PlanPair> pairs,
            IPropagationProvider propagator,
            int frameBodyIndex,
            double fromUt,
            double horizonSeconds,
            double stepSeconds,
            double refinementToleranceSeconds,
            PlanPositions? remembered = null,
            IRetargetModel? retarget = null)
        {
            if (propagator == null) throw new ArgumentNullException(nameof(propagator));
            if (!(stepSeconds > 0.0) || double.IsInfinity(stepSeconds))
            {
                throw new ArgumentOutOfRangeException(nameof(stepSeconds), "The step must be finite and strictly positive; got " + stepSeconds);
            }

            var gridCount = (int)Math.Ceiling(horizonSeconds / stepSeconds);
            var horizonUt = fromUt + (gridCount * stepSeconds);
            var frame = PropagationFrame.CentredOn(frameBodyIndex);
            var cache = new PositionCache(
                Carried(nodes, propagator, frame, fromUt, horizonUt),
                propagator,
                frame,
                fromUt,
                stepSeconds,
                gridCount,
                remembered != null && remembered.Fits(frameBodyIndex, fromUt, stepSeconds) ? remembered : null);

            var kept = new LockedPositions(cache);
            var plans = new List<PairPlan>();
            var defects = new List<string>();
            var geometries = new Dictionary<PlanPair, PairGeometry>();
            foreach (var pair in pairs)
            {
                if (!cache.Has(pair.A) || !cache.Has(pair.B))
                {
                    continue;
                }

                var pairHorizonUt = Math.Min(horizonUt, Math.Min(cache.ValidUntil(pair.A), cache.ValidUntil(pair.B)));
                if (pairHorizonUt <= fromUt)
                {
                    plans.Add(new PairPlan(pair.A, pair.B, fromUt, new ContactWindow[0], noReachReason: pair.NoReachReason));
                    continue;
                }

                // Back off to the last grid point so every sweep sample lands on the cache.
                var lastIndex = (int)Math.Floor(((pairHorizonUt - fromUt) / stepSeconds) + 1e-9);
                var sweepEnd = lastIndex == 0 ? pairHorizonUt : fromUt + (lastIndex * stepSeconds);
                var geometry = new PairGeometry(cache, pair);
                var result = VisibilitySweep.Run(geometry, fromUt, sweepEnd, stepSeconds, refinementToleranceSeconds);
                // At least two samples, so a pair whose horizon falls inside the
                // first step still has a light time across it.
                var samples = Math.Max(lastIndex, 1);
                var separation = new double[samples + 1];
                for (var g = 0; g <= samples; g++)
                {
                    separation[g] = geometry.SeparationAt(fromUt + (g * stepSeconds));
                }
                var windows = WindowsOf(result);
                if (pair.Link is IAttributedContactLinkModel attributed)
                {
                    windows = Attributed(windows, attributed, cache, pair, fromUt, sweepEnd, stepSeconds);
                }
                var notKnown = pair.Link is IContactLinkKnowledge
                    || cache.IsUnplaced(pair.A, fromUt) || cache.IsUnplaced(pair.B, fromUt)
                    || cache.IsUnplaced(pair.A, sweepEnd) || cache.IsUnplaced(pair.B, sweepEnd)
                    ? WindowsOf(VisibilitySweep.Run(new UnknownGeometry(geometry), fromUt, sweepEnd, stepSeconds, refinementToleranceSeconds))
                    : new ContactWindow[0];
                if (geometry.Defect != null)
                {
                    defects.Add(geometry.Defect);
                }
                var shared = pair.SharedBodyIndex is int body && body != frameBodyIndex ? cache.PlacesOfBody(body, samples) : null;
                plans.Add(new PairPlan(
                    pair.A, pair.B, sweepEnd, windows, fromUt, stepSeconds, separation, null, kept, pair.NoReachReason, notKnown, null,
                    cache.PlacesOf(pair.A), cache.PlacesOf(pair.B), shared));
                geometries[pair] = geometry;
            }

            if (retarget != null)
            {
                plans = WithRetargets(plans, pairs, geometries, retarget, cache, fromUt, stepSeconds, refinementToleranceSeconds);
            }
            return new ContactPlan(fromUt, horizonUt, stepSeconds, plans, cache.Solves, cache.MarginEvaluations, defects);
        }

        /// <summary>
        /// <paramref name="ut"/> moved back onto the grid of step
        /// <paramref name="stepSeconds"/> that every plan sharing a
        /// <see cref="PlanPositions"/> starts on.
        /// </summary>
        public static double OnGrid(double ut, double stepSeconds) => Math.Floor(ut / stepSeconds) * stepSeconds;

        /// <summary>
        /// The nodes the propagator can carry across the plan. A craft it cannot
        /// (one escaping on a hyperbola, under a solver that only follows closed
        /// orbits) is left out, so its pairs go unpredicted rather than sinking
        /// every other pair's plan with it.
        /// </summary>
        private static List<PlanNode> Carried(
            IReadOnlyList<PlanNode> nodes, IPropagationProvider propagator, PropagationFrame frame, double fromUt, double horizonUt)
        {
            var carried = new List<PlanNode>(nodes.Count);
            foreach (var node in nodes)
            {
                // Accurate: a node the provider will not vouch for across the plan is left out.
                if (node.Orbit == null || propagator.CanPropagate(node.Orbit.Value, frame, fromUt, horizonUt))
                {
                    carried.Add(node);
                }
            }
            return carried;
        }

        private static IReadOnlyList<ContactWindow> WindowsOf(VisibilitySweepResult result)
        {
            var windows = new List<ContactWindow>();
            double? openedAt = null;
            var open = result.ClearAtStart;
            foreach (var change in result.Changes)
            {
                if (change.BecameClear == open)
                {
                    continue;
                }
                open = change.BecameClear;
                if (open)
                {
                    openedAt = change.Ut;
                    continue;
                }
                windows.Add(new ContactWindow(openedAt, change.Ut));
                openedAt = null;
            }
            if (open)
            {
                windows.Add(new ContactWindow(openedAt, null));
            }
            return windows;
        }

        /// <summary>
        /// <paramref name="windows"/> with the dishes the link model names at each
        /// stretch. A window is split where the dishes change, at the grid point
        /// that first sees the change, so one window is one pair of dishes.
        /// </summary>
        private static IReadOnlyList<ContactWindow> Attributed(
            IReadOnlyList<ContactWindow> windows, IAttributedContactLinkModel link, PositionCache cache, PlanPair pair,
            double fromUt, double endUt, double stepSeconds)
        {
            var result = new List<ContactWindow>();
            foreach (var window in windows)
            {
                var open = window.OpenUt ?? fromUt;
                var close = window.CloseUt ?? endUt;
                var segmentOpen = window.OpenUt;
                // Sampled at the middle of each step, since the edge itself is a bisection away
                // from the instant the dishes changed and may read the dishes of the other side.
                var current = DishesIn(link, cache, pair, Math.Min(open + (stepSeconds / 2.0), (open + close) / 2.0));
                var t = open + stepSeconds;
                while (t < close)
                {
                    var at = DishesIn(link, cache, pair, Math.Min(t + (stepSeconds / 2.0), (t + close) / 2.0));
                    if (!Same(at, current))
                    {
                        result.Add(new ContactWindow(segmentOpen, t, current.FromDish, current.ToDish));
                        segmentOpen = t;
                        current = at;
                    }
                    t += stepSeconds;
                }
                result.Add(new ContactWindow(segmentOpen, window.CloseUt, current.FromDish, current.ToDish));
            }
            return result;
        }

        private static bool Same(DishPair a, DishPair b) =>
            string.Equals(a.FromDish, b.FromDish, StringComparison.Ordinal) && string.Equals(a.ToDish, b.ToDish, StringComparison.Ordinal);

        private static DishPair DishesIn(IAttributedContactLinkModel link, PositionCache cache, PlanPair pair, double ut)
        {
            try
            {
                return link.DishesAt(ut, cache.NodeAt(pair.A, ut), cache.NodeAt(pair.B, ut), cache);
            }
            catch (Exception)
            {
                return default;
            }
        }

        /// <summary>
        /// Adds each pair's retarget windows: where either end could turn an idle
        /// dish to the other, the turned dish would close the link, and the other end
        /// could already receive. A dish is idle where no window of any pair names it.
        /// </summary>
        private static List<PairPlan> WithRetargets(
            List<PairPlan> plans, IReadOnlyList<PlanPair> pairs, Dictionary<PlanPair, PairGeometry> geometries,
            IRetargetModel retarget, PositionCache cache, double fromUt, double stepSeconds, double toleranceSeconds)
        {
            var busy = new Dictionary<string, List<(double Open, double Close)>>(StringComparer.Ordinal);
            foreach (var plan in plans)
            {
                foreach (var window in plan.Windows)
                {
                    foreach (var dish in new[] { window.FromDish, window.ToDish })
                    {
                        if (dish == null)
                        {
                            continue;
                        }
                        if (!busy.TryGetValue(dish, out var list))
                        {
                            list = new List<(double, double)>();
                            busy[dish] = list;
                        }
                        list.Add((window.OpenUt ?? fromUt, window.CloseUt ?? plan.HorizonUt));
                    }
                }
            }

            var result = new List<PairPlan>(plans.Count);
            foreach (var plan in plans)
            {
                var pair = pairs.FirstOrDefault(p => p.A == plan.A && p.B == plan.B);
                if (pair == null || !geometries.TryGetValue(pair, out var geometry))
                {
                    result.Add(plan);
                    continue;
                }
                var windows = new List<RetargetWindow>();
                var unknown = new List<RetargetWindow>();
                foreach (var (turning, peer) in new[] { (plan.A, plan.B), (plan.B, plan.A) })
                {
                    if (!retarget.AutoRetargetAllowed(turning))
                    {
                        continue;
                    }
                    foreach (var dish in retarget.DishesOf(turning))
                    {
                        var margin = new RetargetGeometry(geometry, retarget, cache, dish.DishId, turning, peer);
                        var sweep = VisibilitySweep.Run(margin, fromUt, plan.HorizonUt, stepSeconds, toleranceSeconds);
                        busy.TryGetValue(dish.DishId, out var idleFrom);
                        foreach (var open in WindowsOf(sweep))
                        {
                            foreach (var (o, c) in Subtract(open.OpenUt ?? fromUt, open.CloseUt ?? plan.HorizonUt, idleFrom))
                            {
                                windows.Add(new RetargetWindow(turning, dish.DishId, peer, o, c));
                            }
                        }
                        if (retarget is IRetargetKnowledge)
                        {
                            var guess = new RetargetUnknownGeometry(margin);
                            foreach (var open in WindowsOf(VisibilitySweep.Run(guess, fromUt, plan.HorizonUt, stepSeconds, toleranceSeconds)))
                            {
                                unknown.Add(new RetargetWindow(turning, dish.DishId, peer, open.OpenUt ?? fromUt, open.CloseUt ?? plan.HorizonUt));
                            }
                        }
                    }
                }
                windows.Sort((x, y) => x.OpenUt.CompareTo(y.OpenUt));
                unknown.Sort((x, y) => x.OpenUt.CompareTo(y.OpenUt));
                result.Add(plan.WithRetargetWindows(windows, unknown));
            }
            return result;
        }

        private static IEnumerable<(double Open, double Close)> Subtract(double open, double close, List<(double Open, double Close)>? busy)
        {
            var pieces = new List<(double Open, double Close)> { (open, close) };
            if (busy != null)
            {
                foreach (var (bo, bc) in busy)
                {
                    var next = new List<(double, double)>();
                    foreach (var (po, pc) in pieces)
                    {
                        if (bc <= po || bo >= pc)
                        {
                            next.Add((po, pc));
                            continue;
                        }
                        if (bo > po)
                        {
                            next.Add((po, bo));
                        }
                        if (bc < pc)
                        {
                            next.Add((bc, pc));
                        }
                    }
                    pieces = next;
                }
            }
            return pieces;
        }

        /// <summary>A turned dish's not-known stretches as a sweep reads them: positive where the model cannot say.</summary>
        private sealed class RetargetUnknownGeometry : IVisibilityGeometry
        {
            private readonly RetargetGeometry _inner;

            public RetargetUnknownGeometry(RetargetGeometry inner) => _inner = inner;

            public double MarginAt(double ut) => _inner.KnownAt(ut) ? -1.0 : 1.0;

            public double SeparationAt(double ut) => _inner.SeparationAt(ut);
        }

        /// <summary>The margin of a turned dish carrying a message: occlusion and range as the pair has them, the turned dish's beam, and the peer's own reception.</summary>
        private sealed class RetargetGeometry : IVisibilityGeometry
        {
            private readonly PairGeometry _pair;
            private readonly IRetargetModel _model;
            private readonly PositionCache _cache;
            private readonly string _dish;
            private readonly string _node;
            private readonly string _peer;

            public RetargetGeometry(PairGeometry pair, IRetargetModel model, PositionCache cache, string dish, string node, string peer)
            {
                _pair = pair;
                _model = model;
                _cache = cache;
                _dish = dish;
                _node = node;
                _peer = peer;
            }

            /// <summary>Whether the model can say, at <paramref name="ut"/>, what turning the dish would do.</summary>
            public bool KnownAt(double ut)
            {
                if (!(_model is IRetargetKnowledge knowledge))
                {
                    return true;
                }
                var node = _cache.NodeAt(_node, ut);
                var peer = _cache.NodeAt(_peer, ut);
                return knowledge.MarginIfAimedAtKnown(_dish, _peer, ut, node, peer, _cache)
                    && knowledge.PeerReceiveKnown(_peer, _node, ut, peer, node, _cache);
            }

            public double MarginAt(double ut)
            {
                /* Where the model cannot say, no window opens; the stretch is reported as not known. */
                if (!KnownAt(ut))
                {
                    return -1.0;
                }
                var node = _cache.NodeAt(_node, ut);
                var peer = _cache.NodeAt(_peer, ut);
                var turned = _model.MarginIfAimedAt(_dish, _peer, ut, node, peer, _cache);
                var receives = _model.PeerReceiveMargin(_peer, _node, ut, peer, node, _cache);
                var geometry = _pair.OcclusionMarginAt(ut);
                return Math.Min(Math.Min(turned, receives), geometry);
            }

            public double SeparationAt(double ut) => _pair.SeparationAt(ut);
        }

        /// <summary>
        /// The planner's positions as the finished plan keeps them, taken one
        /// caller at a time because the cache fills as it is asked.
        /// </summary>
        private sealed class LockedPositions : IContactFrames
        {
            private readonly PositionCache _cache;

            public LockedPositions(PositionCache cache) => _cache = cache;

            public Vector3d? NodeAt(string nodeId, double ut)
            {
                lock (_cache)
                {
                    return ((IContactPositions)_cache).NodeAt(nodeId, ut);
                }
            }

            public Vector3d BodyAt(int bodyIndex, double ut)
            {
                lock (_cache)
                {
                    return _cache.BodyAt(bodyIndex, ut);
                }
            }

            public Rotation? BodyOrientationAt(int bodyIndex, double ut)
            {
                lock (_cache)
                {
                    return _cache.BodyOrientationAt(bodyIndex, ut);
                }
            }

            public Vector3d? NodeVelocityAt(string nodeId, double ut)
            {
                lock (_cache)
                {
                    return _cache.NodeVelocityAt(nodeId, ut);
                }
            }
        }

        /// <summary>
        /// Every node's position, and every occluding body's, at each grid
        /// instant, solved the first time a pair asks and kept for the rest.
        /// </summary>
        private sealed class PositionCache : IContactFrames
        {
            private readonly Dictionary<string, int> _index = new Dictionary<string, int>();
            private readonly PlanNode[] _nodes;
            private readonly Vector3d?[][] _nodeAt;
            private readonly Dictionary<int, Vector3d?[]> _bodyAt = new Dictionary<int, Vector3d?[]>();
            private readonly IPropagationProvider _propagator;
            private readonly PropagationFrame _frame;
            private readonly double _fromUt;
            private readonly double _step;
            private readonly int _count;
            private readonly PlanPositions? _remembered;
            private readonly long _firstIndex;
            private readonly IBodyOrientationProvider? _oriented;
            private readonly Dictionary<string, Vector3d?> _fixedNormal = new Dictionary<string, Vector3d?>();

            public PositionCache(
                IReadOnlyList<PlanNode> nodes,
                IPropagationProvider propagator,
                PropagationFrame frame,
                double fromUt,
                double step,
                int count,
                PlanPositions? remembered = null)
            {
                _remembered = remembered;
                _firstIndex = (long)Math.Round(fromUt / step);
                _nodes = new PlanNode[nodes.Count];
                _nodeAt = new Vector3d?[nodes.Count][];
                for (var i = 0; i < nodes.Count; i++)
                {
                    _nodes[i] = nodes[i];
                    _index[nodes[i].Id] = i;
                    _nodeAt[i] = new Vector3d?[count + 1];
                }
                _propagator = propagator;
                _oriented = propagator as IBodyOrientationProvider;
                _frame = frame;
                _fromUt = fromUt;
                _step = step;
                _count = count;
            }

            /// <summary>
            /// Whether the id names a ground station or landed craft whose body the
            /// provider does not turn at <paramref name="ut"/>, so its place is not known.
            /// </summary>
            public bool IsUnplaced(string id, double ut) =>
                _index.TryGetValue(id, out var i) && IsUnplaced(i, ut);

            private bool IsUnplaced(int n, double ut)
            {
                var node = _nodes[n];
                if (node.Surface != null)
                {
                    return SurfaceOffset(node, ut) == null;
                }
                return LandedBy(n, ut) is Landing landing && LandedOffset(node, landing, ut) == null;
            }

            public long Solves { get; private set; }

            public long MarginEvaluations { get; set; }

            public bool Has(string id) => _index.ContainsKey(id);

            /*
             * The node's row of solved places, one to a grid point. A point is written once,
             * by the first to ask for it, and a pair's sweep asks for every point of its own
             * span before its plan is made, so a finished plan reads its span with no lock.
             * A point where the node has no place stays null.
             */
            public Vector3d?[] PlacesOf(string id) => _nodeAt[_index[id]];

            /// <summary>A body's row as <see cref="PlacesOf"/> gives a node's, solved as far as grid point <paramref name="last"/>.</summary>
            public Vector3d?[] PlacesOfBody(int bodyIndex, int last)
            {
                for (var g = 0; g <= last; g++)
                {
                    BodyAt(bodyIndex, _fromUt + (g * _step));
                }
                return _bodyAt[bodyIndex];
            }

            /// <summary>Whether the id names a ground station or landed craft, or a craft whose path has met the ground by <paramref name="ut"/>.</summary>
            public bool IsOnSurface(string id, double ut) =>
                _index.TryGetValue(id, out var i) && (_nodes[i].Surface != null || LandedBy(i, ut) != null);

            Vector3d? IContactPositions.NodeAt(string nodeId, double ut) => Has(nodeId) ? NodeAt(nodeId, ut) : (Vector3d?)null;

            public Rotation? BodyOrientationAt(int bodyIndex, double ut) => _oriented?.BodyOrientation(bodyIndex, ut);

            public Vector3d? NodeVelocityAt(string nodeId, double ut)
            {
                if (!_index.TryGetValue(nodeId, out var n) || _nodes[n].Orbit == null || LandedBy(n, ut) != null)
                {
                    return null;
                }
                Solves++;
                return PathAt(_nodes[n], ut).Velocity;
            }

            /// <summary>
            /// How far ahead the node's position can be trusted. A craft set down
            /// before its path stops being trusted stays where it was set down for
            /// as long as anyone plans, as a craft read on the surface does.
            /// </summary>
            public double ValidUntil(string id)
            {
                var n = _index[id];
                var valid = _nodes[n].ValidUntilUt ?? double.PositiveInfinity;
                return LandingOf(n) is Landing landing && landing.Ut <= valid ? double.PositiveInfinity : valid;
            }

            public Vector3d NodeAt(string id, double ut)
            {
                var n = _index[id];
                var g = GridIndex(ut);
                if (g < 0)
                {
                    return IsUnplaced(n, ut) ? BodyAt(_nodes[n].BodyIndex, ut) : SolveNode(_nodes[n], ut);
                }
                var cached = _nodeAt[n][g];
                if (cached == null)
                {
                    cached = Recalled(_nodes[n].Remembered, g);
                    if (cached == null)
                    {
                        if (IsUnplaced(n, ut))
                        {
                            return BodyAt(_nodes[n].BodyIndex, ut);
                        }
                        cached = Remember(_nodes[n].Remembered, g, SolveNode(_nodes[n], ut));
                    }
                    _nodeAt[n][g] = cached;
                }
                return cached.Value;
            }

            private Vector3d? Recalled(object? key, int g) =>
                _remembered != null && key != null && _remembered.TryGet(key, _firstIndex + g, out var position)
                    ? position
                    : (Vector3d?)null;

            private Vector3d Remember(object? key, int g, Vector3d position)
            {
                if (_remembered != null && key != null)
                {
                    _remembered.Put(key, _firstIndex + g, position);
                }
                return position;
            }

            public Vector3d BodyAt(int bodyIndex, double ut)
            {
                var g = GridIndex(ut);
                if (g < 0)
                {
                    return SolveBody(bodyIndex, ut);
                }
                if (!_bodyAt.TryGetValue(bodyIndex, out var row))
                {
                    row = new Vector3d?[_count + 1];
                    _bodyAt[bodyIndex] = row;
                }
                var cached = row[g];
                if (cached == null)
                {
                    var key = _remembered?.BodyKey(bodyIndex);
                    cached = Recalled(key, g) ?? Remember(key, g, SolveBody(bodyIndex, ut));
                    row[g] = cached;
                }
                return cached.Value;
            }

            /// <summary>The grid index <paramref name="ut"/> sits exactly on, or -1 for an instant between grid points.</summary>
            private int GridIndex(double ut)
            {
                var exact = (ut - _fromUt) / _step;
                var g = (int)Math.Round(exact);
                if (g < 0 || g > _count)
                {
                    return -1;
                }
                return Math.Abs((_fromUt + (g * _step)) - ut) <= 1e-9 * Math.Max(1.0, Math.Abs(ut)) ? g : -1;
            }

            private Vector3d SolveNode(PlanNode node, double ut)
            {
                if (node.Orbit != null)
                {
                    if (LandedBy(_index[node.Id], ut) is Landing landing)
                    {
                        return BodyAt(node.BodyIndex, ut) + (LandedOffset(node, landing, ut) ?? new Vector3d(0.0, 0.0, 0.0));
                    }
                    Solves++;
                    return _propagator.Solve(TargetAt(node, ut), _frame, ut).Position;
                }
                return BodyAt(node.BodyIndex, ut) + (SurfaceOffset(node, ut) ?? new Vector3d(0.0, 0.0, 0.0));
            }

            private static PropagationTarget TargetAt(PlanNode node, double ut)
            {
                var orbit = node.Orbit!.Value;
                return node.Secular == null
                    ? orbit
                    : PropagationTarget.Vessel(node.Id, orbit.ParentBodyIndex, node.Secular.Value.ElementsAt(ut));
            }

            /// <summary>The node's path at <paramref name="ut"/> about its own body, whether or not it has met the ground by then.</summary>
            private StateVector PathAt(PlanNode node, double ut) =>
                _propagator.Solve(TargetAt(node, ut), PropagationFrame.CentredOn(node.Orbit!.Value.ParentBodyIndex), ut);

            /// <summary>Where and when a craft's path meets the ground, solved once per plan.</summary>
            private readonly struct Landing
            {
                public Landing(double ut, Vector3d normal, double distanceFromCentreMeters)
                {
                    Ut = ut;
                    Normal = normal;
                    DistanceFromCentreMeters = distanceFromCentreMeters;
                }

                public double Ut { get; }

                /// <summary>The outward unit normal at the landing point at <see cref="Ut"/>, about the craft's body.</summary>
                public Vector3d Normal { get; }

                public double DistanceFromCentreMeters { get; }
            }

            private readonly Dictionary<int, Landing?> _landings = new Dictionary<int, Landing?>();

            private readonly Dictionary<int, Vector3d?> _landedNormal = new Dictionary<int, Vector3d?>();

            /// <summary>The node's landing when its path has met the ground by <paramref name="ut"/>, or null while it is still on its path.</summary>
            private Landing? LandedBy(int n, double ut) =>
                LandingOf(n) is Landing landing && ut >= landing.Ut ? landing : (Landing?)null;

            private Landing? LandingOf(int n)
            {
                if (!_landings.TryGetValue(n, out var landing))
                {
                    landing = FindLanding(_nodes[n]);
                    _landings[n] = landing;
                }
                return landing;
            }

            /*
             * A path carried on without the air that holds a craft up sinks into its body
             * within seconds of being read low and slow, and an end inside its body has no
             * line of sight at all, so the plan would hold no route to a craft that has one.
             * The path is followed from when it was read to the first instant it falls inside
             * the ground sphere, sampled no coarser than half the time a conic of its shape
             * spends inside that sphere, so a dip cannot fall between two samples, and the
             * instant is bisected to LandingToleranceSeconds. A conic whose periapsis clears
             * the sphere never meets it and costs nothing to rule out. A closed orbit that
             * has not met the sphere within one revolution never will, so the search stops
             * there.
             */
            private Landing? FindLanding(PlanNode node)
            {
                if (node.Orbit == null || !(node.GroundRadiusMeters is double radius) || !(radius > 0.0) || double.IsInfinity(radius))
                {
                    return null;
                }
                var shape = node.Secular?.Anchor ?? node.Orbit.Value.Osculating;
                if (shape is OrbitElements conic && conic.Sma * (1.0 - conic.Ecc) > radius)
                {
                    return null;
                }
                var start = node.PathFromUt ?? _fromUt;
                var end = _fromUt + (_count * _step);
                if (!(end > start))
                {
                    return null;
                }
                Solves++;
                var floor = Math.Min(radius, PathAt(node, start).Position.Magnitude());
                if (!(floor > 0.0))
                {
                    return null;
                }
                var sample = _step;
                if (shape is OrbitElements known && InsideAndCycle(known, node.Secular, floor) is (double inside, double cycle)
                    && inside > 0.0 && !double.IsInfinity(inside))
                {
                    sample = Math.Min(sample, inside / 2.0);
                    if (cycle > 0.0 && !double.IsInfinity(cycle))
                    {
                        end = Math.Min(end, start + cycle + sample);
                    }
                }
                sample = Math.Max(sample, (end - start) / MaxLandingSamples);
                var samples = (int)Math.Ceiling((end - start) / sample);
                var outside = start;
                for (var i = 1; i <= samples; i++)
                {
                    var t = Math.Min(start + (i * sample), end);
                    Solves++;
                    if (PathAt(node, t).Position.Magnitude() < floor)
                    {
                        var into = t;
                        while (into - outside > LandingToleranceSeconds)
                        {
                            var mid = (outside + into) / 2.0;
                            Solves++;
                            if (PathAt(node, mid).Position.Magnitude() < floor)
                            {
                                into = mid;
                            }
                            else
                            {
                                outside = mid;
                            }
                        }
                        Solves++;
                        var at = PathAt(node, outside).Position;
                        var length = at.Magnitude();
                        return length > 0.0 ? new Landing(outside, at * (1.0 / length), floor) : (Landing?)null;
                    }
                    outside = t;
                }
                return null;
            }

            /*
             * How long a conic of this shape spends inside a sphere of the floor's radius on
             * each pass, and how long one revolution takes (infinite for an open conic), or
             * null when the shape cannot say.
             */
            private static (double Inside, double Cycle)? InsideAndCycle(OrbitElements shape, SecularOrbit? secular, double floor)
            {
                var e = shape.Ecc;
                if (!(shape.Mu > 0.0) || !(floor > 0.0) || double.IsNaN(e) || e < 0.0 || e == 1.0)
                {
                    return null;
                }
                if (e < 1.0)
                {
                    if (!(shape.Sma > 0.0))
                    {
                        return null;
                    }
                    var rate = secular?.MeanAnomalyRate ?? Math.Sqrt(shape.Mu / (shape.Sma * shape.Sma * shape.Sma));
                    if (!(rate > 0.0))
                    {
                        return null;
                    }
                    var cycle = 2.0 * Math.PI / rate;
                    if (e == 0.0)
                    {
                        return (cycle, cycle);
                    }
                    var eccentric = Math.Acos(Math.Max(-1.0, Math.Min(1.0, (1.0 - (floor / shape.Sma)) / e)));
                    return (2.0 * (eccentric - (e * Math.Sin(eccentric))) / rate, cycle);
                }
                var semi = -shape.Sma;
                if (!(semi > 0.0))
                {
                    return null;
                }
                var hyperbolic = Acosh(Math.Max(1.0, (1.0 + (floor / semi)) / e));
                var motion = Math.Sqrt(shape.Mu / (semi * semi * semi));
                return (2.0 * ((e * Math.Sinh(hyperbolic)) - hyperbolic) / motion, double.PositiveInfinity);
            }

            private static double Acosh(double x) => Math.Log(x + Math.Sqrt((x * x) - 1.0));

            /* The landing point turned with its body, read once in the body's own frame as a station's normal is. */
            private Vector3d? LandedOffset(PlanNode node, Landing landing, double ut)
            {
                if (_oriented == null)
                {
                    return null;
                }
                var n = _index[node.Id];
                if (!_landedNormal.TryGetValue(n, out var body))
                {
                    var atLanding = _oriented.BodyOrientation(node.BodyIndex, landing.Ut);
                    body = atLanding is Rotation q0 ? BodyRotation.Turn(BodyRotation.Inverse(q0), landing.Normal) : (Vector3d?)null;
                    _landedNormal[n] = body;
                }
                if (body == null || !(_oriented.BodyOrientation(node.BodyIndex, ut) is Rotation q))
                {
                    return null;
                }
                return BodyRotation.Turn(q, body.Value) * landing.DistanceFromCentreMeters;
            }

            /*
             * The station's offset from its body's centre, put where the provider has
             * turned the body. The body-fixed direction is read once from the normal the
             * station was observed at, turned back by the provider's own orientation at
             * that UT, so the provider's model alone decides every later position. Null
             * where the provider has no orientation for the body.
             */
            private Vector3d? SurfaceOffset(PlanNode node, double ut)
            {
                var station = node.Surface!.Value;
                if (_oriented == null)
                {
                    return null;
                }
                if (!_fixedNormal.TryGetValue(node.Id, out var body))
                {
                    var atReference = _oriented.BodyOrientation(node.BodyIndex, station.ReferenceUt);
                    body = atReference is Rotation q0 ? BodyRotation.Turn(BodyRotation.Inverse(q0), station.NormalAtReference) : (Vector3d?)null;
                    _fixedNormal[node.Id] = body;
                }
                if (body == null || !(_oriented.BodyOrientation(node.BodyIndex, ut) is Rotation q))
                {
                    return null;
                }
                return BodyRotation.Turn(q, body.Value) * station.DistanceFromCentreMeters;
            }

            private Vector3d SolveBody(int bodyIndex, double ut)
            {
                Solves++;
                return _propagator.Solve(PropagationTarget.Body(bodyIndex), _frame, ut).Position;
            }
        }

        /// <summary>One pair's continuous margin: the worst occluder's horizon margin, cut by the link's reach.</summary>
        /// <summary>A pair's not-known stretches as a sweep reads them: positive where the link model cannot say.</summary>
        private sealed class UnknownGeometry : IVisibilityGeometry
        {
            private readonly PairGeometry _pair;

            public UnknownGeometry(PairGeometry pair)
            {
                _pair = pair;
            }

            public double MarginAt(double ut) => _pair.KnownAt(ut) ? -1.0 : 1.0;

            public double SeparationAt(double ut) => _pair.SeparationAt(ut);
        }

        private sealed class PairGeometry : IVisibilityGeometry
        {
            private readonly PositionCache _cache;
            private readonly PlanPair _pair;
            private bool _linkFailed;

            public PairGeometry(PositionCache cache, PlanPair pair)
            {
                _cache = cache;
                _pair = pair;
            }

            /// <summary>What went wrong with the pair's link model, or null when nothing did.</summary>
            public string? Defect { get; private set; }

            /// <summary>
            /// Whether the pair's link model can answer at <paramref name="ut"/>.
            /// Always true for a model that does not say, and for one dropped for
            /// a defect, whose pair is planned on range alone.
            /// </summary>
            public bool KnownAt(double ut)
            {
                if (_cache.IsUnplaced(_pair.A, ut) || _cache.IsUnplaced(_pair.B, ut))
                {
                    return false;
                }
                if (!(_pair.Link is IContactLinkKnowledge knowledge) || _linkFailed)
                {
                    return true;
                }
                try
                {
                    return knowledge.KnownAt(ut, _cache.NodeAt(_pair.A, ut), _cache.NodeAt(_pair.B, ut), _cache);
                }
                catch (Exception ex)
                {
                    Fail("threw " + ex.GetType().Name + " saying whether it knows: " + ex.Message);
                    return true;
                }
            }

            public double MarginAt(double ut)
            {
                _cache.MarginEvaluations++;
                var a = _cache.NodeAt(_pair.A, ut);
                var b = _cache.NodeAt(_pair.B, ut);
                /* Where the model cannot say, no window opens; the stretch is reported as not known. */
                if (!KnownAt(ut))
                {
                    return -1.0;
                }
                /* Indexed: a foreach over the interface makes an enumerator for every margin, tens of thousands in one plan. */
                var margin = double.PositiveInfinity;
                for (var i = 0; i < _pair.Occluders.Count; i++)
                {
                    var m = OcclusionBy(_pair.Occluders[i], ut, a, b);
                    if (m < margin)
                    {
                        margin = m;
                    }
                }
                var link = LinkMarginAt(ut, a, b) ?? RangeReach.MarginAt(_pair.MaxRangeMeters, (a - b).Magnitude());
                if (link != null && link.Value < margin)
                {
                    margin = link.Value;
                }
                return double.IsPositiveInfinity(margin) ? 1.0 : margin;
            }

            public double SeparationAt(double ut) => (_cache.NodeAt(_pair.A, ut) - _cache.NodeAt(_pair.B, ut)).Magnitude();

            /*
             * Two points fixed to a surface are tested as antennas standing
             * SurfaceMastMeters above it. Held exactly at the occluding radius
             * their chord always dips below it, so a landed craft and a station
             * metres apart would never see each other.
             */
            private double OcclusionBy(OccludingBody occluder, double ut, Vector3d a, Vector3d b)
            {
                var centre = _cache.BodyAt(occluder.BodyIndex, ut);
                var depth = Math.Max(DepthInside(a, centre, occluder.OccludingRadiusMeters), DepthInside(b, centre, occluder.OccludingRadiusMeters));
                if (depth > SunkToleranceMeters)
                {
                    // The comms backends test the whole segment, ends included, so an end inside the occluder has no line of sight at all, mast or not.
                    return -depth * occluder.OccludingRadiusMeters;
                }
                if (_cache.IsOnSurface(_pair.A, ut) && _cache.IsOnSurface(_pair.B, ut))
                {
                    a = Raised(a, centre);
                    b = Raised(b, centre);
                }
                return ChordOcclusion.HorizonMargin(a, b, centre, occluder.OccludingRadiusMeters);
            }

            private static double DepthInside(Vector3d point, Vector3d centre, double radius) =>
                radius > 0.0 ? radius - (point - centre).Magnitude() : double.NegativeInfinity;

            private static Vector3d Raised(Vector3d point, Vector3d centre)
            {
                var up = point - centre;
                var length = up.Magnitude();
                return length > 0.0 ? point + (up * (SurfaceMastMeters / length)) : point;
            }

            /// <summary>The pair's line-of-sight margin alone: the worst occluder's, or 1 when nothing can come between.</summary>
            public double OcclusionMarginAt(double ut)
            {
                var a = _cache.NodeAt(_pair.A, ut);
                var b = _cache.NodeAt(_pair.B, ut);
                var margin = double.PositiveInfinity;
                for (var i = 0; i < _pair.Occluders.Count; i++)
                {
                    var m = OcclusionBy(_pair.Occluders[i], ut, a, b);
                    if (m < margin)
                    {
                        margin = m;
                    }
                }
                return double.IsPositiveInfinity(margin) ? 1.0 : margin;
            }

            /// <summary>
            /// The backend's link margin, or null to fall back to reach. A link model
            /// that throws, or answers with something that is not a number, is
            /// dropped for the rest of the plan: its pair is planned on geometry, as
            /// it would be under a backend with no link model, rather than taking
            /// every other pair down with it.
            /// </summary>
            private double? LinkMarginAt(double ut, Vector3d a, Vector3d b)
            {
                if (_pair.Link == null || _linkFailed)
                {
                    return null;
                }
                try
                {
                    var margin = _pair.Link.MarginAt(ut, a, b, _cache);
                    if (!double.IsNaN(margin) && !double.IsInfinity(margin))
                    {
                        return margin;
                    }
                    Fail("answered a margin of " + margin.ToString(System.Globalization.CultureInfo.InvariantCulture));
                }
                catch (Exception ex)
                {
                    Fail("threw " + ex.GetType().Name + ": " + ex.Message);
                }
                return null;
            }

            /* The model is dropped for the rest of the plan, and its pair is planned on range alone. */
            private void Fail(string what)
            {
                _linkFailed = true;
                var model = _pair.Link is IPersistableContactLinkModel persistable ? persistable.ModelId : _pair.Link?.GetType().Name ?? "?";
                Defect ??= "link model " + model + " for " + _pair.A + " to " + _pair.B + " " + what;
            }
        }
    }
}
