using System;
using System.Collections.Generic;
using System.Threading;
using Sitrep.Contract;
using Sitrep.Host.Propagation;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// Decides when a craft's <see cref="CraftState"/> is out of date and reads
    /// a new one: when the craft first appears, when its orbit or its place on
    /// the surface moves past the plan's tolerance, and every
    /// <see cref="LinkRefreshSeconds"/> whatever has happened, which is how a
    /// change the game gives no sign of, a dish re-aimed or an antenna
    /// retracted, is picked up, and how a craft's links come to name a craft
    /// launched since it was last read.
    ///
    /// <para><b>Nothing another craft does has a craft read.</b> A craft read
    /// because a distant one was launched or destroyed would carry that news to
    /// each centre at its own signal delay, which can be far shorter than the
    /// distant craft's.</para>
    ///
    /// <para>A craft is also read when its own entry on <c>trackingStation.catalog</c>
    /// changes in anything but its orbit and its link: its name, its type, its
    /// situation, its crew. A craft with no radio cannot be read again at all,
    /// since nothing it does can be sent: it is noted once, when it is first in
    /// the game, and once more when it is gone.</para>
    ///
    /// <para>A burn moves an orbit every tick, so a craft whose orbit is
    /// moving is read at most once per
    /// <see cref="ContactPlanSchedule.MinDriftReplanSeconds"/>, and each such
    /// state says it is not settled. Once the orbit has held still for that
    /// long the craft is read again, settled. A craft read again without
    /// having moved keeps the orbit it was first read on, so an n-body
    /// propagator's wobble never reaches a plan.</para>
    /// </summary>
    public sealed class CraftStateRecorder
    {
        public const string VesselPrefix = "vessel:";

        /// <summary>
        /// Soft cap on craft states recorded per second of game time. A game
        /// load reads every craft at once, so a busy save peaks at its craft
        /// count; sustained above this, the tolerances are reading noise as
        /// change.
        /// </summary>
        private static readonly PerfBudget StatesRecordedBudget = new PerfBudget(
            "CraftStateRecorder craft states recorded", threshold: 600, windowSec: 1.0, unit: "states");

        /// <summary>How often a craft that has not moved is read again, in seconds of game time.</summary>
        public const double LinkRefreshSeconds = 600.0;

        /// <summary>
        /// How many craft one pass reads again because game time has passed: a
        /// refresh that has come due, an orbit that drifted, one that has
        /// settled. Reading a craft asks the comms backend about its link to
        /// every other node, on the game's own thread, and under time warp
        /// every craft comes due at every pass. A craft whose orbit moved goes
        /// first, then the craft that has waited longest, so each comes round in
        /// turn: see <see cref="RationedReads"/>. A craft seen for
        /// the first time, one whose listing changed and one a new node has
        /// arrived beside are read at once and do not count.
        /// </summary>
        public const int ReadsAgainPerPass = 1;

        /// <summary>
        /// How many craft in the air that the game measures accelerating one pass
        /// reads again, beside <see cref="ReadsAgainPerPass"/>: each such craft is
        /// read every pass, so its capture is one pass old when a centre reads it.
        /// Past this many, the craft take turns, the capture of each is as many
        /// passes old as there are craft over this number plus one, and the bound on
        /// where it is grows with that age. The reads count against
        /// <c>StatesRecordedBudget</c> as every other does.
        /// </summary>
        public const int AirReadsPerPass = 4;

        private sealed class Read
        {
            public Read(ContactGameNode node, CraftState state)
            {
                Node = node;
                State = state;
            }

            /// <summary>The craft as the game showed it when its orbit or place was last taken.</summary>
            public ContactGameNode Node { get; }

            public CraftState State { get; }
        }

        /// <summary>One sighting, and the signal delay from the object to each command centre when it was made, in seconds by centre id.</summary>
        public sealed class Sighted
        {
            public Sighted(CraftSighting sighting, IReadOnlyDictionary<string, double> lightSeconds)
            {
                Sighting = sighting;
                LightSeconds = lightSeconds;
            }

            public CraftSighting Sighting { get; }

            public IReadOnlyDictionary<string, double> LightSeconds { get; }
        }

        /// <summary>What <see cref="Capture"/> found, for the Courier thread to record.</summary>
        public sealed class Batch
        {
            public Batch(
                double ut,
                IReadOnlyList<string> present,
                IReadOnlyList<CraftState> states,
                IReadOnlyList<string> gone,
                IReadOnlyList<Sighted>? sightings = null,
                IReadOnlyList<string>? known = null,
                IReadOnlyDictionary<string, double>? keeps = null,
                IReadOnlyDictionary<string, CraftEnd>? ends = null,
                IReadOnlyDictionary<string, CrewAtEnd>? endCrews = null,
                IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? sight = null,
                IReadOnlyCollection<string>? inGame = null)
            {
                Sight = sight;
                InGame = inGame;
                Ends = ends ?? new Dictionary<string, CraftEnd>();
                EndCrews = endCrews ?? new Dictionary<string, CrewAtEnd>();
                Keeps = keeps ?? new Dictionary<string, double>();
                Ut = ut;
                Present = present;
                States = states;
                Gone = gone;
                Sightings = sightings ?? new Sighted[0];
                Known = known ?? present;
            }

            /// <summary>Each object the centres can place by sight, by node id, with its signal delay to each centre that has a line to it now; null when nothing can be placed by sight.</summary>
            public IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? Sight { get; }

            /// <summary>The objects whose place was seen afresh this pass, each with how long its light takes to reach each centre.</summary>
            public IReadOnlyList<Sighted> Sightings { get; }

            /// <summary>Every craft there is anything to hear of, radio or not, by bare guid.</summary>
            public IReadOnlyList<string> Known { get; }

            public double Ut { get; }

            /// <summary>Every craft in the game now, by bare guid.</summary>
            public IReadOnlyList<string> Present { get; }

            /// <summary>Every vessel in the game now, radio or not, by bare guid, or null from a game that cannot say. A wreck the game still lists is not one.</summary>
            public IReadOnlyCollection<string>? InGame { get; }

            /// <summary>The states read this pass.</summary>
            public IReadOnlyList<CraftState> States { get; }

            /// <summary>The craft that were in the game at the last pass and are not now, by bare guid.</summary>
            public IReadOnlyList<string> Gone { get; }

            /// <summary>How each object that has left the game since the last pass left it, by bare guid: each of <see cref="Gone"/>, and each without a radio.</summary>
            public IReadOnlyDictionary<string, CraftEnd> Ends { get; }

            /// <summary>How the gone craft left the game: <see cref="CraftEnd.Absorbed"/> where the game said nothing.</summary>
            public CraftEnd EndOf(string vesselId) => Ends.TryGetValue(vesselId, out var end) ? end : CraftEnd.Absorbed;

            /// <summary>What became of the crew of each of <see cref="Gone"/> the player ended from the Tracking Station, by bare guid, where the game said.</summary>
            public IReadOnlyDictionary<string, CrewAtEnd> EndCrews { get; }

            /// <summary>What became of the gone craft's crew, or null where none was read.</summary>
            public CrewAtEnd? EndCrewOf(string vesselId) => EndCrews.TryGetValue(vesselId, out var crew) ? crew : null;

            /// <summary>
            /// Gone objects, by bare guid, that some centre is still owed the sight
            /// of the going of, each with the UT not to let it go before; negative
            /// infinity for one no longer owed to any.
            /// </summary>
            public IReadOnlyDictionary<string, double> Keeps { get; }
        }

        // Main-thread state, apart from the flag a timeline reset raises.
        private readonly Dictionary<string, Read> _read = new Dictionary<string, Read>(StringComparer.Ordinal);

        /// <summary>What each object was last seen as, and when, by node id.</summary>
        private readonly Dictionary<string, (IReadOnlyDictionary<string, object?>? Listed, double Ut)> _sighted =
            new Dictionary<string, (IReadOnlyDictionary<string, object?>?, double)>(StringComparer.Ordinal);

        /// <summary>The signal delays of the last pass, for an object that is gone by this one and can no longer be measured.</summary>
        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? _lastSight;

        /// <summary>
        /// Each gone object, by node id, with the centres that did not have it
        /// in view when it went and so have not seen it go. Each is shown it
        /// going when the place it would be comes into that centre's view.
        /// </summary>
        private readonly Dictionary<string, (HashSet<string> Centres, double KeepUntil)> _goneUnseenBy =
            new Dictionary<string, (HashSet<string>, double)>(StringComparer.Ordinal);

        /// <summary>How each object the game has said is leaving left, by node id, with when it said so.</summary>
        private readonly Dictionary<string, (CraftEnd End, double Ut)> _ends = new Dictionary<string, (CraftEnd, double)>(StringComparer.Ordinal);

        /// <summary>What became of the crew of each object the player ended from the Tracking Station, by node id; forgotten with <see cref="_ends"/>.</summary>
        private readonly Dictionary<string, CrewAtEnd> _endCrews = new Dictionary<string, CrewAtEnd>(StringComparer.Ordinal);

        /// <summary>The centres the last pass measured to. A centre that is new has seen nothing, so everything is seen again for it.</summary>
        private HashSet<string> _sightCentres = new HashSet<string>(StringComparer.Ordinal);
        private int _readAll;

        /// <summary>Each craft's command-centre entry as it was last said, by node id: null for one that was not a centre.</summary>
        private readonly Dictionary<string, Sitrep.Contract.CommandCentreEntry?> _centreSaid =
            new Dictionary<string, Sitrep.Contract.CommandCentreEntry?>(StringComparer.Ordinal);

        /// <summary>Has every craft read afresh on the next pass: the timeline was reset, and what was recorded ahead of it is gone. Safe from any thread.</summary>
        public void ReadAllAgain() => Interlocked.Exchange(ref _readAll, 1);

        /// <summary>Main thread: the craft whose state is out of date, each read now.</summary>
        /// <param name="roster">Each craft's <c>trackingStation.catalog</c> entry as the game shows it now, by node id, or null when the game lists none.</param>
        public Batch Capture(
            ContactGameLook look,
            double ut,
            Kernel? kernel,
            IReadOnlyDictionary<string, IReadOnlyDictionary<string, object?>>? roster = null)
        {
            if (Interlocked.Exchange(ref _readAll, 0) != 0)
            {
                _read.Clear();
                _sighted.Clear();
                _lastSight = null;
                _goneUnseenBy.Clear();
                _centreSaid.Clear();
                _ends.Clear();
                _endCrews.Clear();
            }
            NoteEnds(look, ut);

            var again = RationedReads(look, ut);
            var sight = look.Sight;
            var sightAgain = NewCentreIn(sight);
            var sightings = new List<Sighted>();
            var keeps = new Dictionary<string, double>(StringComparer.Ordinal);

            var seen = new HashSet<string>(StringComparer.Ordinal);
            var present = new List<string>();
            var states = new List<CraftState>();
            foreach (var node in look.Nodes)
            {
                if (node.Station || !node.Id.StartsWith(VesselPrefix, StringComparison.Ordinal))
                {
                    continue;
                }
                seen.Add(node.Id);
                present.Add(GuidOf(node.Id));
                IReadOnlyDictionary<string, object?>? listed = null;
                roster?.TryGetValue(node.Id, out listed);
                var state = Due(node, look, ut, kernel, listed, again.Contains(node.Id));
                _centreSaid.TryGetValue(node.Id, out var centreSaid);
                if (state == null && !CentreRoster.Same(centreSaid, node.Centre) && _read.TryGetValue(node.Id, out var last))
                {
                    // It became a command centre, or stopped being one, and nothing
                    // else about it changed: the same craft, said again as it now is.
                    state = last.State.ReadAgain(ut, last.State.ValidUntilUt, last.State.Plannable, last.State.Links)
                        .Named(last.State.Name)
                        .Listed(last.State.Roster);
                    state = last.State.Settled ? state : state.Unsettled();
                    _read[node.Id] = new Read(last.Node, state);
                }
                if (state != null)
                {
                    _centreSaid[node.Id] = node.Centre;
                    states.Add(state.AsCentre(node.Centre));
                }
                // Seen whenever it has something new to say, since that is when where it is going is read.
                if (sight != null
                    && sight.TryGetValue(node.Id, out var light)
                    && (state != null || sightAgain || !_sighted.ContainsKey(node.Id) || InViewOfANewCentre(node.Id, light))
                    && _read.TryGetValue(node.Id, out var read))
                {
                    var sighting = CraftSighting.Of(node.Id, ut, listed, read.State.PlaceOnly());
                    _sighted[node.Id] = (sighting.Listed, ut);
                    sightings.Add(new Sighted(sighting, light));
                }
            }

            var ends = new Dictionary<string, CraftEnd>(StringComparer.Ordinal);
            var known = new List<string>(present);
            if (roster != null)
            {
                foreach (var entry in roster)
                {
                    if (seen.Contains(entry.Key))
                    {
                        continue;
                    }
                    known.Add(GuidOf(entry.Key));
                    // No radio to read this pass: debris, a flag, an asteroid, a
                    // crewed craft with no antenna. It says nothing, and is seen.
                    if (sight == null || !sight.TryGetValue(entry.Key, out var light))
                    {
                        continue;
                    }
                    var sighting = CraftSighting.Of(entry.Key, ut, entry.Value);
                    if (sightAgain || SeenAfresh(entry.Key, sighting.Listed, ut) || InViewOfANewCentre(entry.Key, light))
                    {
                        _sighted[entry.Key] = (sighting.Listed, ut);
                        sightings.Add(new Sighted(sighting, light));
                    }
                }
                ShowTheGoingWhereItComesIntoView(look, ut, sightings, keeps);
                foreach (var id in new List<string>(_sighted.Keys))
                {
                    if (seen.Contains(id) || roster.ContainsKey(id))
                    {
                        continue;
                    }
                    _sighted.Remove(id);
                    ends[GuidOf(id)] = EndOf(id);
                    // It can no longer be measured, so its going is seen from where it was last in view, over the distance it was last at.
                    IReadOnlyDictionary<string, double>? light = null;
                    if (_lastSight != null && _lastSight.TryGetValue(id, out light) && light.Count > 0)
                    {
                        sightings.Add(new Sighted(CraftSighting.Gone(id, ut, EndOf(id), crew: EndCrewOf(id)), light));
                    }
                    var unseenBy = new HashSet<string>(CentresOf(look), StringComparer.Ordinal);
                    if (light != null)
                    {
                        unseenBy.ExceptWith(light.Keys);
                    }
                    if (unseenBy.Count > 0)
                    {
                        var keepUntil = ut + CraftSighting.GoneSightHorizonSeconds;
                        _goneUnseenBy[id] = (unseenBy, keepUntil);
                        keeps[GuidOf(id)] = keepUntil;
                    }
                }
            }
            _lastSight = sight;

            var gone = new List<string>();
            var endCrews = new Dictionary<string, CrewAtEnd>(StringComparer.Ordinal);
            foreach (var id in new List<string>(_read.Keys))
            {
                // Still in the game with no radio to read this pass is not gone.
                if (!seen.Contains(id) && (roster == null || !roster.ContainsKey(id)) && !InTheGame(look, id))
                {
                    _read.Remove(id);
                    gone.Add(GuidOf(id));
                    ends[GuidOf(id)] = EndOf(id);
                    if (EndCrewOf(id) is CrewAtEnd crew)
                    {
                        endCrews[GuidOf(id)] = crew;
                    }
                }
            }
            var inGame = WithoutWrecks(look.Vessels, known);
            ForgetEnds(ut);
            StatesRecordedBudget.Record(states.Count + sightings.Count, ut);
            return new Batch(ut, present, states, gone, sightings, known, keeps, ends, endCrews, sight, inGame);
        }

        /// <summary>
        /// Takes what the game says of how each craft is leaving. A recovered
        /// craft is then removed from the game, which the game also reports as
        /// its destruction, so a recovery is never overwritten.
        /// </summary>
        private void NoteEnds(ContactGameLook look, double ut)
        {
            if (look.Ends == null)
            {
                return;
            }
            foreach (var end in look.Ends)
            {
                var id = VesselPrefix + end.Key;
                if (_ends.TryGetValue(id, out var held) && held.End == CraftEnd.Recovered)
                {
                    continue;
                }
                _ends[id] = (end.Value, ut);
            }
            if (look.EndCrews == null)
            {
                return;
            }
            foreach (var crew in look.EndCrews)
            {
                _endCrews[VesselPrefix + crew.Key] = crew.Value;
            }
        }

        private CraftEnd EndOf(string id) => _ends.TryGetValue(id, out var end) ? end.End : CraftEnd.Absorbed;

        private CrewAtEnd? EndCrewOf(string id) => _endCrews.TryGetValue(id, out var crew) ? crew : null;

        /// <summary>Forgets how an object left once no centre is still owed the sight of its going.</summary>
        private void ForgetEnds(double ut)
        {
            foreach (var id in new List<string>(_ends.Keys))
            {
                if (ut - _ends[id].Ut > CraftSighting.GoneSightHorizonSeconds && !_goneUnseenBy.ContainsKey(id))
                {
                    _ends.Remove(id);
                    _endCrews.Remove(id);
                }
            }
        }

        /// <summary>
        /// The game's own list of vessels without each one it has said has ended
        /// and shows nowhere else: see <see cref="InTheGame"/>.
        /// </summary>
        private IReadOnlyCollection<string>? WithoutWrecks(IReadOnlyCollection<string>? vessels, List<string> known)
        {
            if (vessels == null || _ends.Count == 0)
            {
                return vessels;
            }
            var shown = new HashSet<string>(known, StringComparer.Ordinal);
            var inGame = new HashSet<string>(StringComparer.Ordinal);
            foreach (var vessel in vessels)
            {
                if (shown.Contains(vessel) || !_ends.ContainsKey(VesselPrefix + vessel))
                {
                    inGame.Add(vessel);
                }
            }
            return inGame;
        }

        /// <summary>
        /// Whether the game's own list of vessels, where it gives one, still
        /// holds the craft. The list goes on holding the wreck of the craft
        /// being flown until the scene changes, so one the game has said has
        /// ended is not in the game whatever the list holds.
        /// </summary>
        private bool InTheGame(ContactGameLook look, string id)
        {
            if (look.Vessels == null || _ends.ContainsKey(id))
            {
                return false;
            }
            var guid = GuidOf(id);
            foreach (var vessel in look.Vessels)
            {
                if (vessel == guid)
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Whether some centre has the object in view this pass that did not on
        /// the last, so that centre sees where it is now rather than where it was
        /// when it went out of view.
        /// </summary>
        private bool InViewOfANewCentre(string id, IReadOnlyDictionary<string, double> row)
        {
            if (_lastSight == null || !_lastSight.TryGetValue(id, out var before))
            {
                return false;
            }
            foreach (var centre in row.Keys)
            {
                if (!before.ContainsKey(centre))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// For each gone object some centre has not seen go: that centre sees it
        /// gone at the first pass that has the place it would be in view, which is
        /// when an object still there would be seen and is not. One the look can
        /// no longer place is never seen gone by the centres still waiting.
        /// </summary>
        private void ShowTheGoingWhereItComesIntoView(ContactGameLook look, double ut, List<Sighted> sightings, Dictionary<string, double> keeps)
        {
            if (look.GoneSight == null)
            {
                return;
            }
            foreach (var id in new List<string>(_goneUnseenBy.Keys))
            {
                var (unseenBy, keepUntil) = _goneUnseenBy[id];
                if (look.GoneSight.TryGetValue(id, out var row))
                {
                    var nowInView = new Dictionary<string, double>(StringComparer.Ordinal);
                    foreach (var centre in row)
                    {
                        if (unseenBy.Remove(centre.Key))
                        {
                            nowInView[centre.Key] = centre.Value;
                        }
                    }
                    if (nowInView.Count > 0)
                    {
                        sightings.Add(new Sighted(CraftSighting.Gone(id, ut, EndOf(id), crew: EndCrewOf(id)), nowInView));
                    }
                    if (unseenBy.Count > 0)
                    {
                        keeps[GuidOf(id)] = keepUntil;
                        continue;
                    }
                }
                _goneUnseenBy.Remove(id);
                keeps[GuidOf(id)] = double.NegativeInfinity;
            }
        }

        /// <summary>Every command centre the look names, or the centres the last pass measured to where it names none.</summary>
        private IEnumerable<string> CentresOf(ContactGameLook look)
        {
            if (look.Roster == null)
            {
                return _sightCentres;
            }
            var centres = new List<string>();
            foreach (var entry in look.Roster)
            {
                if (entry.Id != null)
                {
                    centres.Add(entry.Id);
                }
            }
            return centres;
        }

        /// <summary>Whether this pass measures to a centre the last one did not, and notes the centres it measures to.</summary>
        private bool NewCentreIn(IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? sight)
        {
            if (sight == null)
            {
                return false;
            }
            var centres = new HashSet<string>(StringComparer.Ordinal);
            foreach (var row in sight.Values)
            {
                centres.UnionWith(row.Keys);
            }
            var grew = !centres.IsSubsetOf(_sightCentres);
            _sightCentres = centres;
            return grew;
        }

        /// <summary>
        /// Whether an object with no radio is to be seen again: it has not been
        /// seen, or it is in another situation or round another body or
        /// tracked under another name, or it has moved off the orbit it was
        /// last seen on and long enough ago that a drifting one is not seen
        /// every pass.
        /// </summary>
        private bool SeenAfresh(string id, IReadOnlyDictionary<string, object?>? listed, double ut)
        {
            if (!_sighted.TryGetValue(id, out var last) || ut < last.Ut)
            {
                return true;
            }
            if (CraftSighting.SamePlace(last.Listed, listed))
            {
                return false;
            }
            return ut >= last.Ut + ContactPlanSchedule.MinDriftReplanSeconds || Discretely(last.Listed, listed);
        }

        /// <summary>Whether two listings differ in anything but the orbit.</summary>
        private static bool Discretely(IReadOnlyDictionary<string, object?>? was, IReadOnlyDictionary<string, object?>? now)
        {
            if (was == null || now == null)
            {
                return true;
            }
            foreach (var key in new[] { "vesselId", "name", "vesselType", "situation", "bodyIndex", "landedAt", "latitude", "longitude" })
            {
                was.TryGetValue(key, out var a);
                now.TryGetValue(key, out var b);
                if (!SameListedFact(a, b))
                {
                    return true;
                }
            }
            return (was.TryGetValue("orbit", out var o1) && o1 != null) != (now.TryGetValue("orbit", out var o2) && o2 != null);
        }

        /// <summary>
        /// Whether two listed facts are the same one. A coordinate is read off a craft that rests on the ground, where physics keeps nudging it by far less than anything a client could draw, so two readings within a metre or so of each other are one place and do not make the craft re-listed.
        /// </summary>
        private static bool SameListedFact(object? a, object? b) =>
            a is double x && b is double y ? Math.Abs(x - y) <= CoordinateToleranceDegrees : Equals(a, b);

        private const double CoordinateToleranceDegrees = 1e-4;

        /// <summary>The roster keys a craft is read again for. Its orbit is read when it moves, and its link is told by its own report.</summary>
        private static readonly string[] ListedFacts = { "name", "vesselType", "situation", "bodyIndex", "landedAt", "latitude", "longitude", "crewCount", "crewCapacity", "commsControlSource", CraftRoute.Fact, CraftCameraParts.Fact, CraftOutside.Fact };

        private static bool ListedDifferently(IReadOnlyDictionary<string, object?>? was, IReadOnlyDictionary<string, object?>? now)
        {
            if (now == null)
            {
                return false;
            }
            if (was == null)
            {
                return true;
            }
            foreach (var key in ListedFacts)
            {
                was.TryGetValue(key, out var a);
                now.TryGetValue(key, out var b);
                if (key == CraftCameraParts.Fact)
                {
                    // Nobody saying which parts carry a camera is not the craft having changed.
                    if (b != null && !CraftCameraParts.Same(a, b))
                    {
                        return true;
                    }
                    continue;
                }
                if (key == CraftOutside.Fact)
                {
                    // A capture that could not say who is outside is not the craft having changed.
                    if (b != null && !CraftOutside.Same(was, now))
                    {
                        return true;
                    }
                    continue;
                }
                if (!SameListedFact(a, b))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>Whether enough game time has passed that the craft is read again with nothing else about it having changed.</summary>
        private static bool TimeHasComeFor(Read last, bool moved, double ut) =>
            moved
            || (!last.State.Settled && ut >= last.State.CapturedUt + ContactPlanSchedule.MinDriftReplanSeconds)
            || ut >= last.State.CapturedUt + LinkRefreshSeconds;

        /// <summary>Whether the last pass gave its ration to a craft that moved ahead of one that had waited longer.</summary>
        private bool _movedWentFirst;

        /// <summary>
        /// The craft this pass reads again because their time has come: the
        /// <see cref="ReadsAgainPerPass"/> that have waited longest, except
        /// that a craft whose orbit has moved goes ahead of the rest. Every
        /// plan made of a moved craft is made of an orbit it has left, while a
        /// refresh that comes late only leaves a plan less fresh.
        ///
        /// <para>A craft moves again as soon as the drift interval lets it, so
        /// under warp a craft under thrust would win every pass. A moved craft
        /// therefore goes first on alternate passes only, and the passes
        /// between go by age alone: whatever moves, a craft waiting for its
        /// refresh among <c>n</c> others is read within <c>2n + 2</c>
        /// passes.</para>
        /// </summary>
        private HashSet<string> RationedReads(ContactGameLook look, double ut)
        {
            var waiting = new List<(bool First, double CapturedUt, string Id)>();
            var airborne = new List<(double CapturedUt, string Id)>();
            var movedFirst = !_movedWentFirst;
            foreach (var node in look.Nodes)
            {
                if (node.Station || !_read.TryGetValue(node.Id, out var last) || ut < last.State.CapturedUt)
                {
                    continue;
                }
                var moved = Moved(last, node, ut);
                if (moved && node.Orbit.HasValue && !node.Surface.HasValue && AcceleratingInTheAir(node))
                {
                    airborne.Add((last.State.CapturedUt, node.Id));
                    continue;
                }
                if (TimeHasComeFor(last, moved, ut))
                {
                    waiting.Add((movedFirst && moved, last.State.CapturedUt, node.Id));
                }
            }
            waiting.Sort((a, b) =>
                a.First != b.First ? (a.First ? -1 : 1)
                : a.CapturedUt != b.CapturedUt ? a.CapturedUt.CompareTo(b.CapturedUt)
                : string.CompareOrdinal(a.Id, b.Id));
            var chosen = new HashSet<string>(StringComparer.Ordinal);
            airborne.Sort((a, b) => a.CapturedUt != b.CapturedUt ? a.CapturedUt.CompareTo(b.CapturedUt) : string.CompareOrdinal(a.Id, b.Id));
            for (var i = 0; i < airborne.Count && i < AirReadsPerPass; i++)
            {
                chosen.Add(airborne[i].Id);
            }
            var jumped = false;
            for (var i = 0; i < waiting.Count && i < ReadsAgainPerPass; i++)
            {
                chosen.Add(waiting[i].Id);
                jumped |= waiting[i].First;
            }
            _movedWentFirst = jumped;
            return chosen;
        }

        /// <summary>The craft's state read now, when its last one is out of date, or null while that one still stands.</summary>
        /// <param name="itsTurn">Whether this pass may read the craft again because its time has come: see <see cref="ReadsAgainPerPass"/>.</param>
        private CraftState? Due(
            ContactGameNode node, ContactGameLook look, double ut, Kernel? kernel, IReadOnlyDictionary<string, object?>? listed, bool itsTurn)
        {
            if (listed == null && _read.TryGetValue(node.Id, out var before))
            {
                // The game lists nothing for it this pass, which is the game not saying: it is listed as it last was.
                listed = before.State.Roster;
            }
            if (!_read.TryGetValue(node.Id, out var last) || ut < last.State.CapturedUt)
            {
                var first = StateOf(node, look, ut, kernel).Listed(listed);
                _read[node.Id] = new Read(node, first);
                return first;
            }
            if (itsTurn && Moved(last, node, ut))
            {
                // An orbit that has changed since it was last read is, as far as
                // anyone can tell, still changing.
                var moving = node.Orbit.HasValue && last.Node.Orbit.HasValue
                    ? StateOf(node, look, ut, kernel).Listed(listed).Unsettled()
                    : StateOf(node, look, ut, kernel).Listed(listed);
                _read[node.Id] = new Read(node, moving);
                return moving;
            }
            var timeHasCome = itsTurn && TimeHasComeFor(last, Moved(last, node, ut), ut);
            if (!timeHasCome && !LacksALinkToANodeHere(last.State, look))
            {
                if (!ListedDifferently(last.State.Roster, listed) && !Retargeted(last.State, node, ut, kernel) && !ThrustChanged(last.State, node) && !ReasonChanged(last.State, node, look, kernel))
                {
                    return null;
                }
                // Its crew, its situation, its name or where a dish is aimed
                // changed and its orbit did not: the same craft going the same
                // way, listed and linked as it is now.
                var fresh = StateOf(node, look, ut, kernel);
                var relisted = last.State.ReadAgain(ut, fresh.ValidUntilUt, fresh.Plannable, fresh.Links).WithRetarget(fresh.Retarget).WithCapability(fresh.Capability).Named(fresh.Name).Listed(listed);
                if (!last.State.Settled)
                {
                    relisted = relisted.Unsettled();
                }
                _read[node.Id] = new Read(last.Node, relisted);
                return relisted;
            }
            // A seed is anchored to when it was asked for, so a craft carried on
            // one is read afresh each time.
            var read = StateOf(node, look, ut, kernel);
            var afresh = read.Secular != null || last.State.Secular != null;
            var again = (afresh ? read : last.State.ReadAgain(ut, read.ValidUntilUt, read.Plannable, read.Links).WithRetarget(read.Retarget).WithCapability(read.Capability).Named(read.Name))
                .Listed(listed);
            _read[node.Id] = new Read(afresh ? node : last.Node, again);
            return again;
        }

        /// <summary>
        /// Whether the backend now gives a different reason for the craft having no
        /// reach than the last read recorded, such as a craft whose electric charge
        /// has run out or come back. Asked of one link, since the reason belongs to
        /// the craft and not to a pair, so a craft that has not moved is not read
        /// again for every other node on every pass.
        /// </summary>
        private static bool ReasonChanged(CraftState last, ContactGameNode node, ContactGameLook look, Kernel? kernel)
        {
            foreach (var other in look.Nodes)
            {
                if (other.Id == node.Id || !last.Links.TryGetValue(other.Id, out var link))
                {
                    continue;
                }
                var now = (CommsElection.ReachModel(kernel, node.Radio, other.Radio) as ICommsNoReachReason)?.NoReachReason;
                return !string.Equals(now, link.NoReachReason, StringComparison.Ordinal);
            }
            return false;
        }

        /// <summary>Whether the craft has started or stopped thrusting since it was last read, which changes how far it can have gone from where it was heard.</summary>
        private static bool ThrustChanged(CraftState last, ContactGameNode node) =>
            last.Capability?.Thrusting != node.Capability?.Thrusting;

        /// <summary>
        /// Whether a dish of the craft is aimed somewhere other than where the last
        /// read left it. A plan holds the aims its links were read with, so a craft
        /// that has turned a dish and not moved would otherwise keep the route it
        /// had until its next refresh.
        /// </summary>
        private static bool Retargeted(CraftState last, ContactGameNode node, double ut, Kernel? kernel) =>
            !string.Equals(
                AimsOf(last.Retarget, node.Id),
                AimsOf(CommsElection.RetargetModel(kernel, node.Radio, ut), node.Id),
                StringComparison.Ordinal);

        private static string AimsOf(IRetargetModel? model, string nodeId)
        {
            if (model == null)
            {
                return "";
            }
            var aims = new List<string>();
            foreach (var dish in model.DishesOf(nodeId))
            {
                aims.Add(dish.DishId + "=" + dish.AimLabel);
            }
            return string.Join("|", aims);
        }

        /// <summary>
        /// Whether the game has a node the state holds no link to: one that
        /// arrived after the craft was read. A plan pairs two craft by the link
        /// the older of their states holds, so until the craft is read again it
        /// is planned as unable to reach the arrival. Nothing is read for a node
        /// that has left, because a centre learns of that when the craft's own
        /// light reaches it and not when another craft happens to be read.
        /// </summary>
        private static bool LacksALinkToANodeHere(CraftState state, ContactGameLook look)
        {
            foreach (var other in look.Nodes)
            {
                if (other.Id != state.Id && !state.Links.ContainsKey(other.Id))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>Courier thread: records what <see cref="Capture"/> read.</summary>
        public static void Record(Batch batch, ICraftStateHost host)
        {
            foreach (var vesselId in batch.Gone)
            {
                host.RecordCraftGone(vesselId, batch.Ut, batch.EndOf(vesselId), batch.EndCrewOf(vesselId));
            }
            foreach (var vesselId in batch.Present)
            {
                host.NoteCraftPresent(vesselId, batch.Ut);
            }
            foreach (var state in batch.States)
            {
                host.RecordCraftState(GuidOf(state.Id), state, batch.Ut);
            }
            foreach (var sighted in batch.Sightings)
            {
                host.RecordCraftSighting(GuidOf(sighted.Sighting.Id), sighted.Sighting, batch.Ut, sighted.LightSeconds);
            }
            foreach (var keep in batch.Keeps)
            {
                host.KeepCraftUntil(keep.Key, keep.Value);
            }
        }

        public static string GuidOf(string nodeId) => nodeId.Substring(VesselPrefix.Length);

        private static bool Moved(Read last, ContactGameNode now, double ut)
        {
            var was = last.Node;
            if (was.BodyIndex != now.BodyIndex || was.Orbit.HasValue != now.Orbit.HasValue || was.Surface.HasValue != now.Surface.HasValue)
            {
                return true;
            }
            if (now.Surface.HasValue)
            {
                return (now.Surface.Value.PositionAt(0.0) - was.Surface!.Value.PositionAt(0.0)).Magnitude()
                    > ContactPlanSchedule.SurfaceToleranceMeters;
            }
            // A craft in the air that the game measures accelerating, or whose engines or parachutes can change that, is read every pass: its capture is the only word of it, and a capture kept because its orbit has not moved far is a capture that grows old.
            if (now.Orbit.HasValue && AcceleratingInTheAir(now))
            {
                return ut > last.State.CapturedUt;
            }
            // A craft under thrust or in the air is bounded from its capture, so each centre that hears it live needs a capture one pass old.
            return now.Orbit.HasValue
                && (ut >= last.State.CapturedUt + ContactPlanSchedule.MinDriftReplanSeconds || UnderItsOwnPush(now))
                && ContactPlanSchedule.Moved(was.Orbit!.Value, now.Orbit.Value);
        }

        private static bool AcceleratingInTheAir(ContactGameNode node) => node.Capability?.AcceleratingInTheAir == true;

        private static bool UnderItsOwnPush(ContactGameNode node) =>
            node.Capability is { } capability && (capability.Thrusting == true || capability.AirspeedMs != null);

        private static CraftState StateOf(ContactGameNode node, ContactGameLook look, double ut, Kernel? kernel) =>
            Unnamed(node, look, ut, kernel).Named(node.DisplayName).WithCapability(node.Capability);

        private static CraftState Unnamed(ContactGameNode node, ContactGameLook look, double ut, Kernel? kernel)
        {
            var links = new Dictionary<string, CraftLink>(StringComparer.Ordinal);
            foreach (var other in look.Nodes)
            {
                if (other.Id == node.Id)
                {
                    continue;
                }
                var reach = CommsElection.ReachModel(kernel, node.Radio, other.Radio);
                links[other.Id] = new CraftLink(
                    reach.MaxRangeMeters,
                    CommsElection.LinkModel(kernel, node.Radio, other.Radio, ut),
                    CommsElection.LinkStrength(kernel, node.Radio, other.Radio, ut),
                    (reach as ICommsNoReachReason)?.NoReachReason);
            }
            var retarget = CommsElection.RetargetModel(kernel, node.Radio, ut);
            if (node.Surface != null)
            {
                return CraftState.Landed(node.Id, ut, node.BodyIndex, node.Surface.Value, links).WithRetarget(retarget);
            }

            // A craft with a secular seed is bounded by the seed's own span, not by
            // the conic's horizon, which bounds the very drift the seed carries.
            var target = PropagationTarget.Vessel(node.Id, node.BodyIndex, node.Orbit!.Value);
            var seed = ContactSeeds.Read(PropagationElection.Secular(kernel), target, ut);
            if (seed != null)
            {
                return CraftState.Orbiting(node.Id, ut, node.BodyIndex, node.Orbit.Value, seed, null, true, links).WithRetarget(retarget);
            }
            var horizon = PropagationElection.HorizonFor(kernel, target, ut);
            return CraftState.Orbiting(
                node.Id,
                ut,
                node.BodyIndex,
                node.Orbit.Value,
                null,
                horizon.Kind == PropagationHorizonKind.Until ? horizon.UntilUt : null,
                horizon.Kind != PropagationHorizonKind.Unspecified,
                links).WithRetarget(retarget);
        }
    }
}
