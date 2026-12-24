using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// One reading of a craft that is not the flown one, in the shape every
    /// active-vessel mapper reads. It says that it is of another craft, for a mapper
    /// whose figures come from somewhere that only answers for the flown craft.
    /// </summary>
    public static class CraftLaneSnapshot
    {
        private const string AnotherCraftKey = "anotherCraft";

        /// <summary>
        /// The reading of a craft at <paramref name="ut"/>: its vessel entry, the bodies
        /// when they were read, and whichever of <paramref name="groups"/> were read of it
        /// beside the vessel entry.
        /// </summary>
        public static KspSnapshot Of(double ut, object? vesselEntry, object? bodies = null, IReadOnlyDictionary<string, object?>? groups = null)
        {
            var values = new Dictionary<string, object?>(StringComparer.Ordinal) { ["vessel"] = vesselEntry, [AnotherCraftKey] = true };
            if (bodies != null)
            {
                values["bodies"] = bodies;
            }
            if (groups != null)
            {
                foreach (var group in groups)
                {
                    values[group.Key] = group.Value;
                }
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }

        /// <summary>
        /// Registers <paramref name="topic"/>, mapped by <paramref name="map"/> from the entry
        /// <paramref name="key"/> of the snapshot group <paramref name="group"/>, and keeps it in
        /// every craft's lane where <paramref name="host"/> keeps lanes.
        /// </summary>
        internal static void AddFollowing(IUplinkHost host, string topic, string group, string key, Func<KspSnapshot?, object?> map)
        {
            host.AddChannelSource(topic, map);
            (host as ICraftLaneHost)?.FollowActiveCraft(topic, readFrom: snapshot =>
                snapshot.Values.TryGetValue(group, out var raw) && raw is IDictionary<string, object?> entries && entries.ContainsKey(key));
        }

        /// <summary>Whether <paramref name="snapshot"/> is of a craft that is not the flown one.</summary>
        public static bool IsOfAnotherCraft(KspSnapshot? snapshot) =>
            snapshot?.Values != null && snapshot.Values.TryGetValue(AnotherCraftKey, out var marked) && marked is true;
    }
}
