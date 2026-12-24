namespace Gonogo.KSP
{
    /// <summary>
    /// The situation of a craft on rails that is not at rest on a surface, by the
    /// rule the game applies in flight (<c>Vessel.updateSituation</c>), as the
    /// game's own name for it. The game applies it in flight alone, so at the
    /// space centre and the tracking station <c>Vessel.situation</c> goes on
    /// saying what it did when the scene loaded, whatever body the craft has
    /// reached since.
    /// </summary>
    internal static class RailsSituation
    {
        /// <param name="apoapsisRadius">From the body's centre, as <paramref name="sphereOfInfluence"/> is.</param>
        /// <param name="periapsisAltitude">Above the body's datum, as <paramref name="altitude"/> is.</param>
        /// <param name="atmosphereDepth">Zero for a body with no atmosphere.</param>
        public static string Of(double eccentricity, double apoapsisRadius, double periapsisAltitude, double altitude, double sphereOfInfluence, double atmosphereDepth)
        {
            if (atmosphereDepth > 0.0 && altitude < atmosphereDepth)
            {
                return "FLYING";
            }
            if (eccentricity >= 1.0 || apoapsisRadius >= sphereOfInfluence)
            {
                return "ESCAPING";
            }
            return periapsisAltitude < atmosphereDepth ? "SUB_ORBITAL" : "ORBITING";
        }
    }
}
