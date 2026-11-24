using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// The angle between a vessel's nose and the way it moves through the air, in the plane of
    /// its nose and its up, positive when the nose is above the airflow.
    /// </summary>
    internal static class PitchPlaneAngle
    {
        /// <summary>
        /// The signed angle in degrees, from the airflow's components along the vessel's nose and
        /// along its down (the way its belly faces), or null while the vessel is not moving through
        /// the air. A vessel flying nose-first into the air at once has the angle 0, with the nose
        /// above the airflow positive up to 180 tail-first, and negative below it.
        /// </summary>
        public static double? Signed(double alongNose, double alongDown, double speed)
        {
            if (!(speed > 1e-6) || double.IsNaN(alongNose) || double.IsNaN(alongDown))
            {
                return null;
            }

            return Math.Atan2(alongDown, alongNose) * 180.0 / Math.PI;
        }
    }
}
