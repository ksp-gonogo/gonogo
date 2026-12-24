using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Maneuver
{
    /// <summary>Where a craft's orbit puts it at one instant, in metres and metres a second from <see cref="Body"/>.</summary>
    public sealed class CoastState
    {
        public CoastState(string body, double[] position, double[] velocity)
        {
            Body = body;
            Position = position;
            Velocity = velocity;
        }

        public string Body { get; }
        public double[] Position { get; }
        public double[] Velocity { get; }
    }

    /// <summary>
    /// The orbit after each planned burn, and what each has left to burn, as the game last
    /// worked them out for a craft it was flying. It works out neither for any other craft,
    /// and both stay true while the craft coasts on the same orbit with the same burns.
    /// </summary>
    public sealed class FlownBurnResults
    {
        private const double UtTolerance = 1e-3;
        private const double DeltaVTolerance = 1e-4;

        /* Wider than what a coasting craft's orbit wavers by while it is loaded, and far below what any burn or air does to it. */
        private const double PositionTolerance = 1e-5;
        private const double SpeedTolerance = 0.01;

        private readonly Dictionary<string, Flown> _flown = new Dictionary<string, Flown>(StringComparer.Ordinal);

        /// <summary>Keeps what the game has worked out for <paramref name="plan"/>, the burns of the craft it is flying. <paramref name="orbitAt"/> is its orbit now, asked where it will be at a given UT.</summary>
        public void Note(string craftId, double ut, Func<double, CoastState?> orbitAt, IReadOnlyList<ManeuverNode> plan)
        {
            var coast = plan.Count > 0 ? orbitAt(plan[0].Ut) : null;
            if (coast == null)
            {
                _flown.Remove(craftId);
                return;
            }
            _flown[craftId] = new Flown(ut, coast, new List<ManeuverNode>(plan));
        }

        /// <summary>
        /// Gives each burn of <paramref name="plan"/> that has no orbit after it the one it had
        /// when the craft was flown, up to the first burn that has changed, since every later
        /// orbit follows from it. Nothing for a craft now on another orbit, or whose results
        /// are later than <paramref name="ut"/>, which a quickload has undone.
        /// </summary>
        public void Restore(string craftId, double ut, Func<double, CoastState?> orbitAt, IReadOnlyList<ManeuverNode> plan)
        {
            if (plan.Count == 0 || !_flown.TryGetValue(craftId, out var flown))
            {
                return;
            }
            if (flown.Ut > ut)
            {
                _flown.Remove(craftId);
                return;
            }
            if (!SameCoast(flown.Coast, orbitAt(flown.Burns[0].Ut)))
            {
                return;
            }
            for (var i = 0; i < plan.Count && i < flown.Burns.Count && SameBurn(plan[i], flown.Burns[i]); i++)
            {
                if (plan[i].Patches == null || plan[i].Patches!.Count == 0)
                {
                    plan[i].Patches = flown.Burns[i].Patches;
                    plan[i].DvRemaining = flown.Burns[i].DvRemaining;
                }
            }
        }

        private static bool SameBurn(ManeuverNode a, ManeuverNode b) =>
            Math.Abs(a.Ut - b.Ut) <= UtTolerance
            && Near(a.DvRadial, b.DvRadial)
            && Near(a.DvNormal, b.DvNormal)
            && Near(a.DvPrograde, b.DvPrograde);

        private static bool Near(double? a, double? b) =>
            a.HasValue ? b.HasValue && Math.Abs(a.Value - b.Value) <= DeltaVTolerance : !b.HasValue;

        private static bool SameCoast(CoastState then, CoastState? now) =>
            now != null
            && string.Equals(then.Body, now.Body, StringComparison.Ordinal)
            && Apart(then.Position, now.Position) <= PositionTolerance * Apart(then.Position, new double[3])
            && Apart(then.Velocity, now.Velocity) <= SpeedTolerance;

        private static double Apart(double[] a, double[] b)
        {
            var x = a[0] - b[0];
            var y = a[1] - b[1];
            var z = a[2] - b[2];
            return Math.Sqrt(x * x + y * y + z * z);
        }

        private sealed class Flown
        {
            public Flown(double ut, CoastState coast, List<ManeuverNode> burns)
            {
                Ut = ut;
                Coast = coast;
                Burns = burns;
            }

            public double Ut { get; }
            public CoastState Coast { get; }
            public List<ManeuverNode> Burns { get; }
        }
    }
}
