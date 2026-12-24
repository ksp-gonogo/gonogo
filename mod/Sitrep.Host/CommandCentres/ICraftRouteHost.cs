using System.Collections.Generic;
using Sitrep.Host.Comms;

namespace Sitrep.Host.CommandCentres
{
    /// <summary>
    /// The routes the samples of every craft but the active one take to each
    /// centre, so a centre knows a craft's route before that craft is put on
    /// screen. The active craft's own are <see cref="IActiveRouteHost"/>'s.
    /// </summary>
    public interface ICraftRouteHost
    {
        /// <summary>
        /// Replaces the whole set: by craft guid, then by centre. A craft listed
        /// without a centre has no route to it; a craft not listed was not read.
        /// </summary>
        void SetCraftRoutes(IReadOnlyDictionary<string, IReadOnlyDictionary<string, PlacedRoute>> routes);

        /// <summary>The set last written: the same instance until another is.</summary>
        IReadOnlyDictionary<string, IReadOnlyDictionary<string, PlacedRoute>> CraftRoutes { get; }
    }
}
