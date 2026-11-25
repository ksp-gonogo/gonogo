using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// Where the two ends of one route hop were when the route was taken, in the
    /// contact plan's inertial axes, or null for an end the game gave no position
    /// for or whose frame could not be fitted.
    /// </summary>
    public readonly struct HopEnds
    {
        public HopEnds(Vector3d? from, Vector3d? to)
        {
            From = from;
            To = to;
        }

        /// <summary>Where the hop's origin end was, in metres, or null.</summary>
        public Vector3d? From { get; }

        /// <summary>Where the hop's destination end was, in metres, or null.</summary>
        public Vector3d? To { get; }
    }

    /// <summary>
    /// A route as the game solved it at one instant, with where each hop's ends
    /// were then. Held beside the wire hops, which carry no positions, so a hop's
    /// strength can be worked out where its dishes pointed when the route was
    /// taken and not where the plan would put them now.
    /// </summary>
    public sealed class PlacedRoute
    {
        public PlacedRoute(IReadOnlyList<CommsHop> hops, IReadOnlyList<HopEnds> ends, double ut)
        {
            Hops = hops;
            Ends = ends;
            Ut = ut;
        }

        /// <summary>The wire hops, in the order the signal travels them.</summary>
        public IReadOnlyList<CommsHop> Hops { get; }

        /// <summary>The ends of each hop, one for each of <see cref="Hops"/>.</summary>
        public IReadOnlyList<HopEnds> Ends { get; }

        /// <summary>The game time the route and its positions were read at, in UT seconds.</summary>
        public double Ut { get; }

        /// <summary>The same route travelled the other way: last hop first, each with its ends swapped.</summary>
        public PlacedRoute Reversed()
        {
            var ends = new List<HopEnds>(Ends.Count);
            for (var i = Ends.Count - 1; i >= 0; i--)
            {
                ends.Add(new HopEnds(Ends[i].To, Ends[i].From));
            }

            return new PlacedRoute(ActiveRoute.Reversed(Hops), ends, Ut);
        }
    }
}
