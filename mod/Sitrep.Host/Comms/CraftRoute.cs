using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host.Comms
{
    /// <summary>What a catalog says of a craft's route home, read off the hops its signal delay is measured over.</summary>
    public static class CraftRoute
    {
        /// <summary>The roster fact, and the catalog field, the hop count travels under.</summary>
        public const string Fact = "commsRouteHops";

        /// <summary>
        /// The number of hops to a ground station, or null where the path shows none:
        /// no path, an empty one, or one that ends at something other than a ground station.
        /// </summary>
        public static int? HopsHome(IReadOnlyList<CommsRouteHop>? hops) =>
            hops != null && hops.Count > 0 && hops[hops.Count - 1].TouchesHome ? hops.Count : (int?)null;
    }
}
