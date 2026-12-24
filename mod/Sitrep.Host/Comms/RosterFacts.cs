using System;
using System.Collections.Generic;

namespace Sitrep.Host.Comms
{
    /// <summary>What holds for any fact of a craft's roster entry that a read may leave unsaid.</summary>
    public static class RosterFacts
    {
        /// <summary>
        /// The entry <paramref name="now"/>, with <paramref name="fact"/> as
        /// <paramref name="before"/> had it where it says nothing of it itself.
        /// The same instance where there is nothing to keep.
        /// </summary>
        public static IReadOnlyDictionary<string, object?> KeptWhereUnsaid(
            IReadOnlyDictionary<string, object?> now, IReadOnlyDictionary<string, object?> before, string fact)
        {
            if ((now.TryGetValue(fact, out var said) && said != null)
                || !before.TryGetValue(fact, out var kept)
                || kept == null)
            {
                return now;
            }
            var entry = new Dictionary<string, object?>(now.Count + 1, StringComparer.Ordinal);
            foreach (var other in now)
            {
                entry[other.Key] = other.Value;
            }
            entry[fact] = kept;
            return entry;
        }
    }
}
