using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The vessels that became part of another, by docking or by a kerbal boarding, each with
    /// the vessel it joined. The game removes the vessel that joined and keeps no record of
    /// where it went, so the handlers that see it happen note it here for the contact look.
    ///
    /// <para>Main thread only.</para>
    /// </summary>
    internal static class JoinedVessels
    {
        private static Dictionary<string, string> _noted = new Dictionary<string, string>(StringComparer.Ordinal);

        internal static void Note(string vesselId, string joinedId) => _noted[vesselId] = joinedId;

        /// <summary>The vessels noted since the last call, handed over once.</summary>
        internal static IReadOnlyDictionary<string, string> Take()
        {
            var noted = _noted;
            _noted = new Dictionary<string, string>(StringComparer.Ordinal);
            return noted;
        }
    }
}
