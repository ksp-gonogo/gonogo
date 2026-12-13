using System;
using System.Collections.Generic;

namespace Sitrep.Host
{
    /// <summary>
    /// The stage delta-v figures of each craft that has been flown. The stock simulation counts
    /// stages from the flown vessel's current stage, so for any other craft, such as a ship while
    /// its kerbal is on EVA, it answers with one empty stage. Such a craft keeps the figures read
    /// while it was flown, or has none.
    /// </summary>
    public sealed class StageFigureHold<T> where T : class
    {
        private readonly Dictionary<string, (T Figures, double Ut)> _held = new Dictionary<string, (T, double)>();

        /// <summary>
        /// <paramref name="simulate"/>'s answer when <paramref name="flown"/>, and it is not
        /// called otherwise. Figures read later than <paramref name="ut"/> are dropped, since a
        /// quickload has undone the flight they describe.
        /// </summary>
        public T? Read(string vesselId, bool flown, double ut, Func<T?> simulate)
        {
            if (flown)
            {
                var figures = simulate();
                if (figures != null)
                {
                    _held[vesselId] = (figures, ut);
                }
                return figures;
            }

            if (!_held.TryGetValue(vesselId, out var held))
            {
                return null;
            }
            if (held.Ut > ut)
            {
                _held.Remove(vesselId);
                return null;
            }
            return held.Figures;
        }
    }
}
