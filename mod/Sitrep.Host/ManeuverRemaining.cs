using System;

namespace Sitrep.Host
{
    /// <summary>
    /// What each node of a flight plan has left to burn. Only the first node's burn can be
    /// measured from the orbit the vessel is on: measured from there, a later node's burn vector
    /// also holds every burn ahead of it, so a later node has its planned figure left.
    /// </summary>
    public static class ManeuverRemaining
    {
        /// <param name="index">The node's place in the order the burns are flown.</param>
        /// <param name="drawn">Whether the game has drawn the node's post-burn orbit.</param>
        /// <param name="planned">The node's own delta-v, in m/s.</param>
        /// <param name="fromCurrentOrbit">The node's burn vector from the vessel's current orbit, in m/s.</param>
        public static double? Of(int index, bool drawn, double planned, Func<double> fromCurrentOrbit)
        {
            if (!drawn)
            {
                return null;
            }
            var left = index == 0 ? fromCurrentOrbit() : planned;
            return double.IsNaN(left) || double.IsInfinity(left) ? (double?)null : left;
        }
    }
}
