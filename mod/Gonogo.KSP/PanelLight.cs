using System;

namespace Gonogo.KSP
{
    /// <summary>How the game's own solar panels weaken with distance from the star.</summary>
    internal static class PanelLight
    {
        /// <summary>
        /// The distance from the star's surface, in metres, at which a panel makes its rating: where the
        /// star's light is the home body's. <c>null</c> for a panel that follows its own curve, or
        /// when the star's figures are not above zero.
        /// </summary>
        public static double? RatedDistance(bool followsCurve, double luminosity, double fluxAtHome)
        {
            if (followsCurve || !(luminosity > 0.0) || !(fluxAtHome > 0.0))
            {
                return null;
            }

            return Math.Sqrt(luminosity / (4.0 * Math.PI * fluxAtHome));
        }
    }
}
