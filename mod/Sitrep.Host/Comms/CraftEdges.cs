using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// The newest instant of one craft's telemetry that has reached one command
    /// centre, from one tick's view of the route at a time.
    ///
    /// <para>An instant the craft sent while the route stood arrives one delay
    /// later, whatever becomes of the route meanwhile. So the instant is the
    /// running maximum of <c>now - delay</c> while the route stands, never
    /// earlier than the first tick that saw the route unless the craft is known
    /// to have been sending before it, and after the route is lost it runs on
    /// to the last tick that saw it and stops. A route found
    /// again meanwhile does not cut that short: what was on its way still arrives,
    /// and the new route's instants follow one delay after it returned.</para>
    ///
    /// <para>A loaded game does not say when a route began. A craft that regained
    /// contact, or was launched, less than one delay before the save can so have
    /// an edge inside that outage, or before its launch, until one delay after the
    /// route began. A reader that keeps its own record of the craft has nothing
    /// for such an instant and has to say so itself.</para>
    /// </summary>
    public sealed class CraftEdge
    {
        private double _arrivedUt = double.NegativeInfinity;

        // Each stretch the route stood that is still arriving, oldest first: a route lost and found again leaves the earlier one on its way.
        private readonly List<Stretch> _inFlight = new List<Stretch>();

        // Whether the newest stretch is of the route that stands now.
        private bool _standing;

        /// <summary>Takes one tick's view of the route: the signal delay from the craft to the centre while the centre can hear it, and null while it cannot.</summary>
        /// <param name="sentBefore">Whether the route now seen stood before the first tick that saw it, so what the craft sent then is on its way as well.</param>
        public void Advance(double nowUt, double? seconds, bool sentBefore = false)
        {
            Settle(nowUt);
            if (seconds == null || double.IsNaN(seconds.Value) || double.IsInfinity(seconds.Value) || seconds.Value < 0)
            {
                _standing = false;
                return;
            }
            if (_standing && _inFlight.Count > 0)
            {
                var newest = _inFlight[_inFlight.Count - 1];
                _inFlight[_inFlight.Count - 1] = new Stretch(sentBefore ? double.NegativeInfinity : newest.SinceUt, nowUt, seconds.Value);
            }
            else
            {
                _inFlight.Add(new Stretch(sentBefore ? double.NegativeInfinity : nowUt, nowUt, seconds.Value));
                _standing = true;
            }
            Settle(nowUt);
        }

        /// <summary>The newest instant to have arrived by <paramref name="nowUt"/>, or null when none has.</summary>
        public double? At(double nowUt)
        {
            var arrived = _arrivedUt;
            foreach (var stretch in _inFlight)
            {
                var sent = Math.Min(nowUt - stretch.Seconds, stretch.LastUt);
                if (sent >= stretch.SinceUt)
                {
                    arrived = Math.Max(arrived, sent);
                }
            }
            return double.IsNegativeInfinity(arrived) ? (double?)null : arrived;
        }

        private void Settle(double nowUt)
        {
            _arrivedUt = At(nowUt) ?? _arrivedUt;
            // The standing route's stretch is still growing; an earlier one with nothing newer than what has arrived is spent.
            for (var i = _inFlight.Count - (_standing ? 2 : 1); i >= 0; i--)
            {
                if (_inFlight[i].LastUt <= _arrivedUt)
                {
                    _inFlight.RemoveAt(i);
                }
            }
        }

        private readonly struct Stretch
        {
            public Stretch(double sinceUt, double lastUt, double seconds)
            {
                SinceUt = sinceUt;
                LastUt = lastUt;
                Seconds = seconds;
            }

            public double SinceUt { get; }
            public double LastUt { get; }
            public double Seconds { get; }
        }
    }

    /// <summary>
    /// Each craft's <see cref="CraftEdge"/> at each command centre, never
    /// earlier than the edge the loaded save carried. Until something sent over a
    /// route seen standing has arrived, and with no edge saved, a centre's edge
    /// is the capture instant of the last state it heard from the craft. A craft
    /// that has left the game keeps its edges, which stop at the last instant it
    /// sent, until the timeline is reset. Written from the Courier thread and
    /// read from any.
    ///
    /// <para>A craft in a loaded game had been sending before the load, so where
    /// a centre hears it at the first look, its edge there is the present less
    /// the signal delay at once. One found out of contact at that look keeps the
    /// edge the save carried, and one that enters the game later is heard one
    /// signal delay after it does.</para>
    /// </summary>
    public sealed class CraftEdges : ICraftEdges
    {
        /// <summary>
        /// Soft cap on edges advanced per second of game time: one for each
        /// craft at each command centre on every tick. Sustained above this, the
        /// roster of centres or of craft has grown past what a tick should walk.
        /// </summary>
        private static readonly PerfBudget AdvancedBudget = new PerfBudget(
            "CraftEdges edges advanced", threshold: 150_000, windowSec: 1.0, unit: "edges");

        private static readonly string[] NoCentres = new string[0];

        private readonly object _lock = new object();
        private readonly Dictionary<string, Dictionary<string, CraftEdge>> _byCraft =
            new Dictionary<string, Dictionary<string, CraftEdge>>(StringComparer.Ordinal);
        private readonly Dictionary<string, Dictionary<string, double>> _heardByCraft =
            new Dictionary<string, Dictionary<string, double>>(StringComparer.Ordinal);

        // The edges the loaded save carried, which a centre had already received.
        private readonly Dictionary<string, Dictionary<string, double>> _savedByCraft =
            new Dictionary<string, Dictionary<string, double>>(StringComparer.Ordinal);

        // The craft of the loaded game whose first route is not judged yet, each with the centres that have judged it.
        private readonly Dictionary<string, HashSet<string>> _sendingAtLoad = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        // The centres that looked for the loaded game's craft while the load was being judged. One that opens later was not listening before it.
        private readonly HashSet<string> _centresAtLoad = new HashSet<string>(StringComparer.Ordinal);
        private bool _judgingLoad;
        private bool _linksSettling;
        private string[] _viewing = NoCentres;
        private double _nowUt = double.NegativeInfinity;
        private int _advanced;

        public string ProviderId => "gonogo-craft-edges";

        /// <summary>Courier thread: one tick's view of the route from a craft to a centre, as <see cref="CraftEdge.Advance"/> takes it.</summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        public void Advance(string centre, string vesselId, double nowUt, double? seconds)
        {
            lock (_lock)
            {
                var sentBefore = JudgeAgainstLoad(centre, vesselId, seconds != null);
                if (!_byCraft.TryGetValue(vesselId, out var edges))
                {
                    edges = new Dictionary<string, CraftEdge>(StringComparer.Ordinal);
                    _byCraft[vesselId] = edges;
                }
                if (!edges.TryGetValue(centre, out var edge))
                {
                    if (seconds == null)
                    {
                        return;
                    }
                    edge = new CraftEdge();
                    edges[centre] = edge;
                }
                edge.Advance(nowUt, seconds, sentBefore);
                _advanced++;
            }
        }

        /// <summary>
        /// Courier thread: a tick on which the craft reads in contact with the
        /// centre and no signal delay between them has been measured. Nothing is
        /// taken to arrive under a delay nobody knows, and it is not an outage.
        /// </summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        public void Unmeasured(string centre, string vesselId, double nowUt)
        {
            lock (_lock)
            {
                if (_judgingLoad)
                {
                    _centresAtLoad.Add(centre);
                }
                if (_byCraft.TryGetValue(vesselId, out var edges) && edges.TryGetValue(centre, out var edge))
                {
                    edge.Advance(nowUt, null);
                }
            }
        }

        /// <summary>
        /// Courier thread: the first look at a loaded game. Called after
        /// <see cref="Reset"/> and before the tick's edges are advanced.
        /// </summary>
        /// <param name="vesselsInGame">Every vessel the loaded game lists, by bare guid.</param>
        /// <param name="savedByCentre">The edges the save carried, by centre and then by bare guid, or null where it carried none.</param>
        /// <param name="linksSettling">See <see cref="NoteLook"/>.</param>
        public void GameLoaded(
            IReadOnlyCollection<string> vesselsInGame,
            IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? savedByCentre,
            bool linksSettling)
        {
            lock (_lock)
            {
                _sendingAtLoad.Clear();
                _centresAtLoad.Clear();
                _savedByCraft.Clear();
                foreach (var vesselId in vesselsInGame)
                {
                    _sendingAtLoad[vesselId] = new HashSet<string>(StringComparer.Ordinal);
                }
                _judgingLoad = true;
                _linksSettling = linksSettling;
                if (savedByCentre == null)
                {
                    return;
                }
                foreach (var centre in savedByCentre)
                {
                    foreach (var edge in centre.Value)
                    {
                        if (!_sendingAtLoad.ContainsKey(edge.Key))
                        {
                            continue;
                        }
                        if (!_savedByCraft.TryGetValue(edge.Key, out var saved))
                        {
                            saved = new Dictionary<string, double>(StringComparer.Ordinal);
                            _savedByCraft[edge.Key] = saved;
                        }
                        saved[centre.Key] = edge.Value;
                    }
                }
            }
        }

        /// <summary>Courier thread: a later look at the same game.</summary>
        /// <param name="linksSettling">Whether the game is still working out its links after a scene load, when a craft in contact can read as having none.</param>
        public void NoteLook(bool linksSettling)
        {
            lock (_lock)
            {
                _judgingLoad = _judgingLoad && _linksSettling;
                _linksSettling = linksSettling;
            }
        }

        /// <summary>Every edge as it stands, by centre and then by bare guid, for saving with the game. Any thread.</summary>
        public IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> Snapshot()
        {
            lock (_lock)
            {
                var byCentre = new Dictionary<string, IReadOnlyDictionary<string, double>>(StringComparer.Ordinal);
                void Take(string centre, string vesselId)
                {
                    if (!(EdgeLocked(centre, vesselId) is double edge))
                    {
                        return;
                    }
                    if (!byCentre.TryGetValue(centre, out var edges))
                    {
                        edges = new Dictionary<string, double>(StringComparer.Ordinal);
                        byCentre[centre] = edges;
                    }
                    ((Dictionary<string, double>)edges)[vesselId] = edge;
                }
                foreach (var craft in _byCraft)
                {
                    foreach (var centre in craft.Value.Keys)
                    {
                        Take(centre, craft.Key);
                    }
                }
                foreach (var craft in _heardByCraft)
                {
                    foreach (var centre in craft.Value.Keys)
                    {
                        Take(centre, craft.Key);
                    }
                }
                foreach (var craft in _savedByCraft)
                {
                    foreach (var centre in craft.Value.Keys)
                    {
                        Take(centre, craft.Key);
                    }
                }
                return byCentre;
            }
        }

        /// <summary>
        /// Whether the route a centre has to a craft now is the one it had when
        /// the game was loaded. Each centre judges each craft once: the first
        /// route it finds is that one, unless it first found the craft out of
        /// contact with the links settled.
        /// </summary>
        private bool JudgeAgainstLoad(string centre, string vesselId, bool hears)
        {
            if (_judgingLoad)
            {
                _centresAtLoad.Add(centre);
            }
            if (!_sendingAtLoad.TryGetValue(vesselId, out var judged)
                || !_centresAtLoad.Contains(centre)
                || judged.Contains(centre)
                || (!hears && _linksSettling))
            {
                return false;
            }
            judged.Add(centre);
            return hears;
        }

        /// <summary>Courier thread: the tick's instant, which every edge is read at, and the centres the connected screens view from.</summary>
        public void Tick(double nowUt, IReadOnlyCollection<string> viewing)
        {
            int advanced;
            lock (_lock)
            {
                _nowUt = nowUt;
                if (!Same(_viewing, viewing))
                {
                    _viewing = new List<string>(viewing).ToArray();
                }
                advanced = _advanced;
                _advanced = 0;
            }
            AdvancedBudget.Record(advanced, nowUt);
        }

        private static bool Same(string[] held, IReadOnlyCollection<string> now)
        {
            if (held.Length != now.Count)
            {
                return false;
            }
            var at = 0;
            foreach (var centre in now)
            {
                if (!string.Equals(held[at++], centre, StringComparison.Ordinal))
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>Courier thread: a centre has heard a state of the craft captured at <paramref name="capturedUt"/>.</summary>
        /// <param name="vesselId">The craft's bare guid.</param>
        public void Heard(string centre, string vesselId, double capturedUt)
        {
            lock (_lock)
            {
                if (!_heardByCraft.TryGetValue(vesselId, out var heard))
                {
                    heard = new Dictionary<string, double>(StringComparer.Ordinal);
                    _heardByCraft[vesselId] = heard;
                }
                if (!heard.TryGetValue(centre, out var before) || capturedUt > before)
                {
                    heard[centre] = capturedUt;
                }
            }
        }

        /// <summary>Courier thread: the timeline was reset, and what was on its way is gone with it.</summary>
        public void Reset()
        {
            lock (_lock)
            {
                _byCraft.Clear();
                _heardByCraft.Clear();
                _savedByCraft.Clear();
                _sendingAtLoad.Clear();
                _centresAtLoad.Clear();
                _judgingLoad = false;
                _linksSettling = false;
                _nowUt = double.NegativeInfinity;
            }
        }

        public double? EdgeAt(string centreId, string vesselId)
        {
            if (centreId == null || vesselId == null)
            {
                return null;
            }
            lock (_lock)
            {
                return EdgeLocked(centreId, vesselId);
            }
        }

        public double? EdgeOf(string vesselId)
        {
            if (vesselId == null)
            {
                return null;
            }
            lock (_lock)
            {
                double? oldest = null;
                foreach (var centre in _viewing)
                {
                    var edge = EdgeLocked(centre, vesselId);
                    if (edge == null)
                    {
                        return null;
                    }
                    oldest = oldest == null ? edge : Math.Min(oldest.Value, edge.Value);
                }
                return oldest;
            }
        }

        private double? EdgeLocked(string centre, string vesselId)
        {
            var arrived = _byCraft.TryGetValue(vesselId, out var edges) && edges.TryGetValue(centre, out var held) ? held.At(_nowUt) : null;
            if (_savedByCraft.TryGetValue(vesselId, out var savedAt) && savedAt.TryGetValue(centre, out var saved))
            {
                return arrived == null ? saved : Math.Max(arrived.Value, saved);
            }
            if (arrived != null)
            {
                return arrived;
            }
            return _heardByCraft.TryGetValue(vesselId, out var heard) && heard.TryGetValue(centre, out var capturedUt)
                ? capturedUt
                : (double?)null;
        }
    }

    /// <summary>A host that advances the craft edges it is handed on each of its ticks.</summary>
    public interface ICraftEdgeHost
    {
        /// <summary>Hands the host the board to advance.</summary>
        void SetCraftEdges(CraftEdges edges);
    }
}
