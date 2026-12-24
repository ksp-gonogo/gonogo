using System;
using System.Collections.Generic;
using System.Linq;

namespace Gonogo.KSP
{
    /// <summary>
    /// When each craft's link was last reported, flown or not, so a craft whose link
    /// the game has not solved yet can be told from one never reported at all.
    /// Main-thread-only.
    /// </summary>
    internal sealed class CraftLinkReports
    {
        private readonly Dictionary<string, double> _reportedAtUt = new Dictionary<string, double>(StringComparer.Ordinal);

        internal void Note(string craft, double ut) => _reportedAtUt[craft] = ut;

        /// <summary>
        /// Whether <paramref name="craft"/>'s last report still stands at
        /// <paramref name="ut"/>. One made after <paramref name="ut"/> belongs to a
        /// timeline a load went back from, so it is let go.
        /// </summary>
        internal bool StandsAt(string craft, double ut)
        {
            if (!_reportedAtUt.TryGetValue(craft, out var reportedAt))
            {
                return false;
            }
            if (reportedAt <= ut)
            {
                return true;
            }
            _reportedAtUt.Remove(craft);
            return false;
        }

        /// <summary>Lets go of every craft but <paramref name="flown"/> that <paramref name="others"/> does not name.</summary>
        internal void KeepOnly(ICollection<string> others, string? flown)
        {
            if (_reportedAtUt.Count <= others.Count)
            {
                return;
            }
            foreach (var gone in _reportedAtUt.Keys.Where(craft => craft != flown && !others.Contains(craft)).ToList())
            {
                _reportedAtUt.Remove(gone);
            }
        }
    }
}
