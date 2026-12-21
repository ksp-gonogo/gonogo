using System;
using System.Collections.Generic;

namespace Gonogo.KSP
{
    /// <summary>
    /// The place of a vessel in a saved flight state, which is what
    /// <c>FlightDriver</c> takes to say which craft to fly after a load. A save
    /// leaves destroyed craft out, so this differs from the vessel's place in
    /// <c>FlightGlobals.Vessels</c>.
    /// </summary>
    internal static class SavedVesselIndex
    {
        /// <summary>The index of <paramref name="id"/> in <paramref name="savedIds"/>, or -1 when the save does not hold it.</summary>
        public static int Of(IEnumerable<Guid> savedIds, Guid id)
        {
            var index = 0;
            foreach (var saved in savedIds)
            {
                if (saved == id)
                {
                    return index;
                }
                index++;
            }
            return -1;
        }
    }
}
