namespace Gonogo.KSP
{
    /// <summary>
    /// What the air does to a craft on rails inside an atmosphere, by the sums the
    /// game does each frame for a craft it has loaded. It does none of them for one
    /// it has not, so the figures it holds for such a craft are those of the moment
    /// it went on rails.
    /// </summary>
    internal static class RailsAir
    {
        /// <summary>Dynamic pressure in kPa, from a density in kg/m³ and a speed in m/s.</summary>
        public static double DynamicPressureKPa(double density, double surfaceSpeed) => 0.0005 * density * surfaceSpeed * surfaceSpeed;

        /// <summary>
        /// The unit vector from a craft to the sun, both in scaled space. Zero for a
        /// craft at the sun's own place.
        /// </summary>
        public static Vector3d ToSun(Vector3d craft, Vector3d sun)
        {
            var between = sun - craft;
            var distance = between.magnitude;
            return distance > 0.0 ? between / distance : between;
        }

        public static double Mach(double surfaceSpeed, double speedOfSound) => speedOfSound > 0.0 ? surfaceSpeed / speedOfSound : 0.0;
    }
}
