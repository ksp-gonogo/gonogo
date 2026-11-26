using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host.CommandCentres
{
    /// <summary>
    /// One CommNet home as <see cref="HomeCentreIds.Mint"/> and the stock home-command
    /// claimant see it: its name, the game's own space-centre flag, and the station's
    /// position, which only ever breaks a tie between two homes that share a name.
    /// </summary>
    public readonly struct HomeNodeFacts
    {
        public HomeNodeFacts(bool isKsc, string? nodeName, double? latitude = null, double? longitude = null)
        {
            IsKsc = isKsc;
            NodeName = nodeName;
            Latitude = latitude;
            Longitude = longitude;
        }

        /// <summary>
        /// The home's own <c>CommNetHome.isKSC</c> flag, as the game reports it. Read by
        /// <see cref="StockHomeCommandProvider"/> alone: an id never depends on it.
        /// </summary>
        public bool IsKsc { get; }

        /// <summary>The home's <c>CommNetHome.nodeName</c>; null reads as <c>"unknown"</c>.</summary>
        public string? NodeName { get; }

        public double? Latitude { get; }

        public double? Longitude { get; }
    }

    /// <summary>
    /// Mints the command-centre id of every CommNet home in one pass, so that no
    /// two homes can ever share one.
    ///
    /// <para>Every home is <c>ground:&lt;nodeName&gt;</c>, the space centre
    /// included. Which of them is home is the elected home-command claimant's
    /// answer, published beside the id, so two installs differ only in which
    /// claimant answers and never in what a station is called.</para>
    ///
    /// <para>Two homes whose names would mint the same id are told apart with a
    /// <c>#&lt;n&gt;</c> suffix from 2 upwards, handed out by position so the same
    /// station keeps the same suffix from one pass to the next however the scene
    /// happens to enumerate them. A suffix never takes an id another home mints
    /// on its own name.</para>
    /// </summary>
    public static class HomeCentreIds
    {
        public const string GroundPrefix = "ground:";

        /// <summary>
        /// A ground station's id without its prefix, which is what a route's hop
        /// and the station list name it by, so a reader joins either onto a centre
        /// with <c>"ground:" + id</c>. An id with no prefix is returned as it is.
        /// </summary>
        public static string Bare(string centreId) =>
            centreId.StartsWith(GroundPrefix, StringComparison.Ordinal) ? centreId.Substring(GroundPrefix.Length) : centreId;

        /// <summary>
        /// The id a home node goes by where it is named from the node alone, with
        /// no centre to ask: its node name, which is what <see cref="Mint"/> makes
        /// its centre's id from, so the two agree. Its display name is not used
        /// while it has a node name, since the game can hold that as a localisation
        /// key or a localised name no id carries.
        /// </summary>
        public static string HomeNodeId(string? nodeName, string? displayName) =>
            !string.IsNullOrEmpty(nodeName) ? nodeName! : !string.IsNullOrEmpty(displayName) ? displayName! : "home";

        /// <summary>
        /// The id a route's hop names each ground station by, keyed by the
        /// station's node: the centre's own id, bare. A centre's display name is
        /// not its id, since a station can be shown under a localised name.
        /// </summary>
        public static Dictionary<TNode, string> HopIds<TNode>(IEnumerable<KeyValuePair<TNode, ICommandCentre>> stations)
            where TNode : notnull
        {
            var ids = new Dictionary<TNode, string>();
            foreach (var station in stations)
            {
                if (station.Value.Kind == CommandCentreKind.GroundStation)
                {
                    ids[station.Key] = Bare(station.Value.Id);
                }
            }

            return ids;
        }

        /// <summary>The ids for <paramref name="homes"/>, index for index.</summary>
        public static string[] Mint(IReadOnlyList<HomeNodeFacts> homes)
        {
            var bare = new string[homes.Count];
            for (var i = 0; i < homes.Count; i++)
            {
                bare[i] = GroundPrefix + (homes[i].NodeName ?? "unknown");
            }

            var reserved = new HashSet<string>(bare, StringComparer.Ordinal);
            var taken = new HashSet<string>(StringComparer.Ordinal);
            var ids = new string[homes.Count];
            var order = Enumerable.Range(0, homes.Count)
                .OrderBy(i => bare[i], StringComparer.Ordinal)
                .ThenBy(i => homes[i].Latitude ?? double.MaxValue)
                .ThenBy(i => homes[i].Longitude ?? double.MaxValue)
                .ThenBy(i => i);

            foreach (var i in order)
            {
                if (taken.Add(bare[i]))
                {
                    ids[i] = bare[i];
                    continue;
                }

                var n = 2;
                string candidate;
                do
                {
                    candidate = bare[i] + "#" + n;
                    n++;
                }
                while (reserved.Contains(candidate) || taken.Contains(candidate));

                taken.Add(candidate);
                ids[i] = candidate;
            }

            return ids;
        }
    }
}
