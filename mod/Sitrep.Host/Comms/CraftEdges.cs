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
    /// earlier than the first tick that saw the route, and after the route is
    /// lost it runs on to the last tick that saw it and stops. A route found
    /// again meanwhile does not cut that short: what was on its way still arrives,
    /// and the new route's instants follow one delay after it returned.</para>
    /// </summary>
    public sealed class CraftEdge
    {
        private double _arrivedUt = double.NegativeInfinity;

        // Each stretch the route stood that is still arriving, oldest first: a route lost and found again leaves the earlier one on its way.
        private readonly List<Stretch> _inFlight = new List<Stretch>();

        // Whether the newest stretch is of the route that stands now.
        private bool _standing;

        /// <summary>Takes one tick's view of the route: the signal delay from the craft to the centre while the centre can hear it, and null while it cannot.</summary>
        public void Advance(double nowUt, double? seconds)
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
                _inFlight[_inFlight.Count - 1] = new Stretch(newest.SinceUt, nowUt, seconds.Value);
            }
            else
            {
                _inFlight.Add(new Stretch(nowUt, nowUt, seconds.Value));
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
    /// Each craft's <see cref="CraftEdge"/> at each command centre. Until
    /// something sent over a route seen standing has arrived, as straight after
    /// a load, a centre's edge is the capture instant of the last state it heard
    /// from the craft. A craft that has left the game keeps its edges, which
    /// stop at the last instant it sent, until the timeline is reset. Written
    /// from the Courier thread and read from any.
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
                edge.Advance(nowUt, seconds);
                _advanced++;
            }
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
            if (_byCraft.TryGetValue(vesselId, out var edges) && edges.TryGetValue(centre, out var held) && held.At(_nowUt) is double arrived)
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
