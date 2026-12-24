using System;

namespace Sitrep.Host.Comms
{
    /// <summary>How news of a craft gets to the home centre, as things stand now.</summary>
    public readonly struct HomeReach
    {
        /// <param name="secondsHome">A craft's one-way delay to home, or null when it has no route.</param>
        /// <param name="viewOf">Home's view of a craft, or null when it has no word of it.</param>
        /// <param name="delayed">False when signal delay is off, so everything is known at once.</param>
        public HomeReach(Func<string, double?> secondsHome, Func<string, HomeCraftView?> viewOf, bool delayed)
        {
            SecondsHome = secondsHome;
            ViewOf = viewOf;
            Delayed = delayed;
        }

        public Func<string, double?> SecondsHome { get; }

        public Func<string, HomeCraftView?> ViewOf { get; }

        public bool Delayed { get; }
    }
}
