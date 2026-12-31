using System;
using System.Collections.Generic;
using System.Linq;

namespace Sitrep.Host.Crash
{
    /// <summary>What a vessel's death is reported as.</summary>
    public enum DeathFate
    {
        /// <summary>The death of a craft, reported in its own name.</summary>
        Reported,

        /// <summary>The death of a piece of a craft that also crashed: part of that craft's report.</summary>
        CountedInCraft,

        /// <summary>The death of a piece whose craft has not crashed with it: parts the craft has lost, and no report.</summary>
        PartsLost,
    }

    /// <summary>One vessel death and what <see cref="BrokenPieces{TImpact}"/> made of it.</summary>
    public readonly struct JudgedDeath<TImpact>
        where TImpact : class
    {
        public JudgedDeath(VesselDeath<CrashCapture, TImpact> death, DeathFate fate, string? craftId = null)
        {
            Death = death;
            Fate = fate;
            CraftId = craftId;
        }

        public VesselDeath<CrashCapture, TImpact> Death { get; }

        public DeathFate Fate { get; }

        /// <summary>The craft whose report the death counts in, for <see cref="DeathFate.CountedInCraft"/> alone.</summary>
        public string? CraftId { get; }
    }

    /// <summary>
    /// Tells the death of a craft from the death of a piece that broke off one, so a crash is
    /// reported once and names the craft.
    ///
    /// <para>The game makes a new vessel of every piece that breaks off and types it by its
    /// highest-ranking part, so a piece carrying an antenna is a Relay and one carrying a probe
    /// core is a Probe. Its type cannot tell it from a craft; how it came to be a vessel can.
    /// The producer names each piece as it breaks off (<see cref="Broke"/>), and a craft that
    /// was staged, released or undocked is never named, so its death is always its own.</para>
    ///
    /// <para>A piece counts in the crash of the craft it came from when the two die close
    /// together. A piece somebody was flying or riding in is a loss of its own otherwise, and
    /// waits a moment for its craft first, since the two may die in either order.</para>
    ///
    /// <para>Not thread-safe: every entry point runs on the KSP main thread.</para>
    /// </summary>
    /// <typeparam name="TImpact">What an impact event says about the part that broke.</typeparam>
    public sealed class BrokenPieces<TImpact>
        where TImpact : class
    {
        private const int MaxRemembered = 512;

        private readonly double _sameCrashUt;
        private readonly double _waitUt;
        private readonly Recent<string> _pieces = new Recent<string>();
        private readonly Recent<Crash> _crashes = new Recent<Crash>();
        private readonly List<VesselDeath<CrashCapture, TImpact>> _waiting = new List<VesselDeath<CrashCapture, TImpact>>();
        private double? _lastJudgedUt;

        /// <param name="sameCrashUt">How far apart, in UT seconds, a craft and a piece of it can
        /// die and still be one crash.</param>
        /// <param name="waitUt">How long, in UT seconds, the death of a piece with somebody in it
        /// is held for its craft to die too.</param>
        public BrokenPieces(double sameCrashUt, double waitUt)
        {
            _sameCrashUt = sameCrashUt;
            _waitUt = waitUt;
        }

        /// <summary>The vessel <paramref name="pieceId"/> came to be by breaking off <paramref name="fromId"/>.</summary>
        public void Broke(string fromId, string pieceId, double ut) => _pieces.Set(pieceId, fromId, ut);

        /// <summary>
        /// What each death is reported as, a craft always ahead of its own pieces. A death still
        /// waiting for its craft is left out and comes back from a later call. A clock gone back
        /// (a quickload or a revert) forgets what happened in the abandoned future.
        /// </summary>
        /// <param name="isLivingCraft">Whether a vessel id is a craft, and not debris, that still exists.</param>
        public List<JudgedDeath<TImpact>> Judge(
            IReadOnlyList<VesselDeath<CrashCapture, TImpact>> deaths, double nowUt, Func<string, bool> isLivingCraft)
        {
            if (nowUt < _lastJudgedUt)
            {
                _pieces.ForgetAfter(nowUt);
                _crashes.ForgetAfter(nowUt);
                _waiting.RemoveAll(death => death.Ut > nowUt);
            }
            _lastJudgedUt = nowUt;

            var pending = new List<VesselDeath<CrashCapture, TImpact>>(_waiting);
            pending.AddRange(deaths);
            _waiting.Clear();

            var judged = new List<JudgedDeath<TImpact>>(pending.Count);
            foreach (var death in pending.OrderBy(d => AncestorsOf(d.VesselId).Count))
            {
                var verdict = JudgeOne(death, nowUt, isLivingCraft);
                if (verdict == null)
                {
                    _waiting.Add(death);
                    continue;
                }
                judged.Add(verdict.Value);
            }
            return judged;
        }

        private JudgedDeath<TImpact>? JudgeOne(
            VesselDeath<CrashCapture, TImpact> death, double nowUt, Func<string, bool> isLivingCraft)
        {
            var ancestors = AncestorsOf(death.VesselId);
            var crashKnown = false;
            foreach (var ancestor in ancestors)
            {
                if (!_crashes.TryGet(ancestor, out var crash))
                {
                    continue;
                }
                crashKnown = true;
                if (Math.Abs(death.Ut - crash.Ut) <= _sameCrashUt)
                {
                    return new JudgedDeath<TImpact>(death, DeathFate.CountedInCraft, crash.ReportedId);
                }
            }

            var craftLives = ancestors.Any(isLivingCraft);
            if (ancestors.Count > 0)
            {
                var ownLoss = death.Record.Flown || death.Record.CrewAboard.Count > 0;
                if (!ownLoss && (craftLives || crashKnown))
                {
                    return new JudgedDeath<TImpact>(death, DeathFate.PartsLost);
                }
                if (craftLives && nowUt - death.Ut <= _waitUt)
                {
                    return null;
                }
            }

            _crashes.Set(death.VesselId, new Crash(death.VesselId, death.Ut), death.Ut);
            if (ancestors.Count > 0 && !craftLives)
            {
                // The craft is gone with no report of its own, so this one stands for it and its other pieces count here.
                _crashes.Set(ancestors[ancestors.Count - 1], new Crash(death.VesselId, death.Ut), death.Ut);
            }
            return new JudgedDeath<TImpact>(death, DeathFate.Reported);
        }

        /// <summary>What a vessel broke off, nearest first, ending at the craft. Empty for a vessel that is no piece.</summary>
        private List<string> AncestorsOf(string vesselId)
        {
            var ancestors = new List<string>();
            while (_pieces.TryGet(vesselId, out var fromId) && !ancestors.Contains(fromId))
            {
                vesselId = fromId;
                ancestors.Add(vesselId);
            }
            return ancestors;
        }

        private readonly struct Crash
        {
            public Crash(string reportedId, double ut)
            {
                ReportedId = reportedId;
                Ut = ut;
            }

            public string ReportedId { get; }
            public double Ut { get; }
        }

        /// <summary>The latest entries by vessel id, the oldest dropped once there are too many.</summary>
        private sealed class Recent<T>
        {
            private readonly Dictionary<string, (T Value, double Ut)> _byId = new Dictionary<string, (T, double)>();
            private readonly List<string> _order = new List<string>();

            public void Set(string id, T value, double ut)
            {
                if (_byId.ContainsKey(id))
                {
                    _order.Remove(id);
                }
                _byId[id] = (value, ut);
                _order.Add(id);
                if (_order.Count > MaxRemembered)
                {
                    _byId.Remove(_order[0]);
                    _order.RemoveAt(0);
                }
            }

            public bool TryGet(string id, out T value)
            {
                var found = _byId.TryGetValue(id, out var entry);
                value = entry.Value;
                return found;
            }

            public void ForgetAfter(double ut)
            {
                foreach (var id in _order.Where(id => _byId[id].Ut > ut).ToList())
                {
                    _byId.Remove(id);
                    _order.Remove(id);
                }
            }
        }
    }
}
