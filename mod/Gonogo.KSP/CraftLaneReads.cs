using System;
using System.Collections.Generic;
using System.Linq;

namespace Gonogo.KSP
{
    /// <summary>The UT each craft was last read at, and whether it is due again.</summary>
    internal sealed class CraftReadClock
    {
        private readonly Dictionary<Guid, double> _lastUt = new Dictionary<Guid, double>();

        public int Count => _lastUt.Count;

        /* A read UT ahead of the clock belongs to a timeline a load abandoned, so it counts as due. */
        public bool Due(Guid craft, double ut, double interval) =>
            !_lastUt.TryGetValue(craft, out var last) || ut - last >= interval || ut < last;

        public void Note(Guid craft, double ut) => _lastUt[craft] = ut;

        public void KeepOnly(ICollection<Guid> present)
        {
            foreach (var craft in _lastUt.Keys.Where(craft => !present.Contains(craft)).ToList())
            {
                _lastUt.Remove(craft);
            }
        }
    }

    /// <summary>The control group of a craft that is not the flown one.</summary>
    internal static class CraftLaneControl
    {
        private static readonly string[] FlownCraftOnly = { "speedMode", "precisionControl" };

        private static readonly string[] LivePartsOnly = { "sasAvailable", "sasUnavailableReason", "sasModesAvailable" };

        /// <summary>
        /// <paramref name="control"/> without what the game holds once for the flown
        /// craft (the navball's speed mode, precision input), and for a craft that is
        /// not <paramref name="loaded"/> without what its autopilot answers from live
        /// parts. The mode it was left in stays, since the game keeps that for a craft
        /// on rails too. The group passed in is left as it was.
        /// </summary>
        public static Dictionary<string, object?> OfAnotherCraft(Dictionary<string, object?> control, bool loaded)
        {
            var kept = new Dictionary<string, object?>(control);
            foreach (var key in loaded ? FlownCraftOnly : FlownCraftOnly.Concat(LivePartsOnly))
            {
                kept.Remove(key);
            }
            return kept;
        }
    }
}
