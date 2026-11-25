using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// A solved route as the hops <c>comms.path</c> carries, so the path a centre
    /// is shown and the delay it is priced by are one list.
    /// </summary>
    public static class ActiveRoute
    {
        /// <summary>
        /// The route's hops with their ends named, or null where the route has
        /// no hop or a hop cannot be told apart from its neighbours: a route that
        /// cannot be shown is none, never a path of nameless hops.
        /// </summary>
        /// <param name="route">The backend's hops, each carrying its two node handles.</param>
        /// <param name="nameOf">The id and home-ness of the node a handle wraps, or null for a node it cannot name.</param>
        public static IReadOnlyList<CommsHop>? Hops(
            IReadOnlyList<CommsRouteHop>? route,
            Func<CommsNodeHandle?, (string Id, bool IsHome)?> nameOf)
        {
            if (route == null || route.Count == 0)
            {
                return null;
            }

            var hops = new List<CommsHop>(route.Count);
            foreach (var hop in route)
            {
                var from = nameOf(hop.FromHandle);
                var to = nameOf(hop.ToHandle);
                if (from == null || to == null)
                {
                    return null;
                }

                hops.Add(new CommsHop
                {
                    From = from.Value.Id,
                    To = to.Value.Id,
                    FromIsHome = from.Value.IsHome,
                    ToIsHome = to.Value.IsHome,
                    Kind = hop.TouchesHome ? CommsHopKind.Home : CommsHopKind.Relay,
                    DistanceMeters = hop.DistanceMeters,
                });
            }
            return hops;
        }

        /// <summary>
        /// The route as <see cref="Hops"/> gives it, with where each hop's ends were at
        /// <paramref name="ut"/>, or null where the route cannot be shown.
        /// </summary>
        /// <param name="route">The backend's hops.</param>
        /// <param name="nameOf">The id and home-ness of the node a handle wraps, or null for a node it cannot name.</param>
        /// <param name="place">An end's position in the contact plan's axes, from its node and the position the backend gave in the game's world axes, or null where it cannot be placed. Null for no placing at all.</param>
        /// <param name="ut">The game time the positions were read at.</param>
        public static PlacedRoute? Placed(
            IReadOnlyList<CommsRouteHop>? route,
            Func<CommsNodeHandle?, (string Id, bool IsHome)?> nameOf,
            Func<CommsNodeHandle?, Vector3d?, Vector3d?>? place,
            double ut)
        {
            var hops = Hops(route, nameOf);
            if (hops == null || route == null)
            {
                return null;
            }

            var ends = new List<HopEnds>(route.Count);
            foreach (var hop in route)
            {
                ends.Add(place == null
                    ? default
                    : new HopEnds(place(hop.FromHandle, hop.FromWorldPosition), place(hop.ToHandle, hop.ToWorldPosition)));
            }

            return new PlacedRoute(hops, ends, ut);
        }

        /// <summary>The same hops travelled the other way: last first, each with its ends swapped.</summary>
        public static IReadOnlyList<CommsHop> Reversed(IReadOnlyList<CommsHop> hops)
        {
            var reversed = new List<CommsHop>(hops.Count);
            for (var i = hops.Count - 1; i >= 0; i--)
            {
                var hop = hops[i];
                reversed.Add(new CommsHop
                {
                    From = hop.To,
                    To = hop.From,
                    FromIsHome = hop.ToIsHome,
                    ToIsHome = hop.FromIsHome,
                    Kind = hop.Kind,
                    DistanceMeters = hop.DistanceMeters,
                });
            }
            return reversed;
        }
    }
}
