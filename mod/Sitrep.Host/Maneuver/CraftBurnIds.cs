using System;
using System.Collections.Generic;

namespace Sitrep.Host.Maneuver
{
    /// <summary>One planned burn as the game holds it: when, and the change of velocity in the burn's own axes.</summary>
    public sealed class PlannedBurn
    {
        /// <param name="id">The id the burn already has, or null for one just read from a save.</param>
        public PlannedBurn(string? id, double ut, double x, double y, double z)
        {
            Id = id;
            Ut = ut;
            X = x;
            Y = y;
            Z = z;
        }

        public string? Id { get; }

        public double Ut { get; }

        public double X { get; }

        public double Y { get; }

        public double Z { get; }
    }

    /// <summary>
    /// Keeps each craft's planned burns the same ids while the craft is saved and
    /// loaded. The game gives a burn no id and makes a new object of it at each
    /// load, so a burn that comes back is known by its time and its delta-v.
    /// </summary>
    public sealed class CraftBurnIds
    {
        /// <summary>The most craft whose burns are remembered; the one read longest ago is forgotten first.</summary>
        public const int CraftCapacity = 256;

        /* The save writes a number with fewer digits than the game holds it in, so equal is within these. */
        private const double UtTolerance = 1e-3;
        private const double DeltaVTolerance = 1e-4;

        private readonly Dictionary<string, Remembered> _byCraft = new Dictionary<string, Remembered>(StringComparer.Ordinal);
        private long _clock;

        private sealed class Remembered
        {
            public List<PlannedBurn> Burns = new List<PlannedBurn>();
            public long ReadAt;
        }

        /// <summary>
        /// The id of each of <paramref name="burns"/>, in their order: its own where it
        /// has one, else that of the craft's equal burn at the last read, else a new
        /// one. An empty plan leaves what is remembered alone, since a plan being
        /// loaded reads as empty first.
        /// </summary>
        public IReadOnlyList<string> For(string craftId, IReadOnlyList<PlannedBurn> burns)
        {
            var ids = new string[burns.Count];
            if (burns.Count == 0)
            {
                return ids;
            }

            var taken = new HashSet<string>(StringComparer.Ordinal);
            foreach (var burn in burns)
            {
                if (burn.Id != null)
                {
                    taken.Add(burn.Id);
                }
            }

            var before = _byCraft.TryGetValue(craftId, out var held) ? held.Burns : new List<PlannedBurn>();
            var now = new List<PlannedBurn>(burns.Count);
            for (var i = 0; i < burns.Count; i++)
            {
                var burn = burns[i];
                ids[i] = burn.Id ?? EqualBurnId(before, burn, taken) ?? Guid.NewGuid().ToString();
                taken.Add(ids[i]);
                now.Add(new PlannedBurn(ids[i], burn.Ut, burn.X, burn.Y, burn.Z));
            }
            Remember(craftId, now);
            return ids;
        }

        private static string? EqualBurnId(List<PlannedBurn> before, PlannedBurn burn, HashSet<string> taken)
        {
            foreach (var candidate in before)
            {
                if (!taken.Contains(candidate.Id!) && Equal(candidate, burn))
                {
                    return candidate.Id;
                }
            }
            return null;
        }

        private static bool Equal(PlannedBurn a, PlannedBurn b) =>
            Math.Abs(a.Ut - b.Ut) <= UtTolerance
            && Math.Abs(a.X - b.X) <= DeltaVTolerance
            && Math.Abs(a.Y - b.Y) <= DeltaVTolerance
            && Math.Abs(a.Z - b.Z) <= DeltaVTolerance;

        private void Remember(string craftId, List<PlannedBurn> burns)
        {
            if (!_byCraft.ContainsKey(craftId) && _byCraft.Count >= CraftCapacity)
            {
                ForgetOldest();
            }
            _byCraft[craftId] = new Remembered { Burns = burns, ReadAt = ++_clock };
        }

        private void ForgetOldest()
        {
            string? oldest = null;
            var oldestAt = long.MaxValue;
            foreach (var entry in _byCraft)
            {
                if (entry.Value.ReadAt < oldestAt)
                {
                    oldest = entry.Key;
                    oldestAt = entry.Value.ReadAt;
                }
            }
            if (oldest != null)
            {
                _byCraft.Remove(oldest);
            }
        }
    }

    /// <summary>Whether the plan of a craft just switched to is still being filled from its save.</summary>
    public static class SavedPlanLoad
    {
        /// <summary>
        /// The game puts back one saved burn a frame, so for that many frames a plan
        /// shorter than the saved one is unfinished. After them it is one the operator
        /// has taken a burn out of.
        /// </summary>
        public static bool StillLoading(int liveCount, int savedCount, int framesSinceSeen) =>
            liveCount < savedCount && framesSinceSeen <= savedCount + 1;
    }
}
