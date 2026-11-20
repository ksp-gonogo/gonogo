using System;

namespace Gonogo.KSP
{
    /// <summary>A body's temperature curves, each read at one input.</summary>
    internal sealed class HeatingCurves
    {
        public Func<double, double> LatitudeBias = _ => 0.0;
        public Func<double, double> LatitudeSunMultiplier = _ => 0.0;
        public Func<double, double> AxialSunBias = _ => 0.0;
        public Func<double, double> AxialSunMultiplier = _ => 0.0;
        public Func<double, double> EccentricityBias = _ => 0.0;
    }

    /// <summary>Where a site is relative to the sun at one moment, in the game's polar-axis-up frame.</summary>
    internal readonly struct SiteSun
    {
        public SiteSun(double latitudeDegrees, double longitudeDegrees, double bodyRotationDegrees, double rotationPeriod, double sunX, double sunY, double sunZ)
        {
            LatitudeDegrees = latitudeDegrees;
            LongitudeDegrees = longitudeDegrees;
            BodyRotationDegrees = bodyRotationDegrees;
            RotationPeriod = rotationPeriod;
            SunX = sunX;
            SunY = sunY;
            SunZ = sunZ;
        }

        public double LatitudeDegrees { get; }
        public double LongitudeDegrees { get; }

        /// <summary>The body's rotation angle at the moment: its initial rotation plus a turn per rotation period.</summary>
        public double BodyRotationDegrees { get; }

        public double RotationPeriod { get; }

        /// <summary>The unit direction from the body to the sun, with the polar axis as z.</summary>
        public double SunX { get; }

        public double SunY { get; }
        public double SunZ { get; }
    }

    /// <summary>
    /// The air temperature offset the game's flight integrator adds to the body's
    /// base temperature curve at a place and moment: the latitude, sun and axial
    /// terms, which move the figure by tens of kelvin between night and day. The
    /// game computes it from the scene's live transforms, which the editors do not
    /// keep, so the same geometry is done here from the body's rotation angle and
    /// the sun's direction. Vectors are in the game's polar-axis-up frame, in which
    /// a body turning in the direction of its rotation carries a longitude
    /// toward increasing angle.
    /// </summary>
    internal static class AtmosphereHeating
    {
        private const double DegreesPerRadian = 57.29578;

        /// <summary>
        /// The offset in kelvin. <paramref name="trueAnomalyRadians"/> and
        /// <paramref name="orbitFraction"/> belong to the body that orbits the sun
        /// (the body itself, or the planet a moon orbits): the fraction is the
        /// position between periapsis and apoapsis, and is null for a circular orbit.
        /// </summary>
        public static double Offset(SiteSun site, double trueAnomalyRadians, double? orbitFraction, HeatingCurves curves)
        {
            var latitude = site.LatitudeDegrees * Math.PI / 180.0;
            var turned = (site.LongitudeDegrees + site.BodyRotationDegrees) * Math.PI / 180.0;
            var upX = Math.Cos(latitude) * Math.Cos(turned);
            var upY = Math.Cos(latitude) * Math.Sin(turned);
            var upZ = Math.Sin(latitude);

            var sunDotAxis = site.SunZ;
            var axisDotUp = upZ;
            var colatitude = SafeAcos(axisDotUp);
            var sunAngle = SafeAcos(sunDotAxis);
            var lit = (1.0 + Math.Cos(sunAngle - colatitude)) * 0.5;
            var dark = (1.0 + Math.Cos(sunAngle + colatitude)) * 0.5;

            /*
             * The game turns the site's vertical 45 degrees about the polar axis with a rotation taken in its own left-handed world, which is a
             * turn of minus 45 degrees in this right-handed frame for a body that turns normally: the warmest air is with the sun 45 degrees
             * west of the site, in the afternoon, and the coldest with it 135 degrees east.
             */
            var turn = -45.0 * (site.RotationPeriod < 0.0 ? -1.0 : 1.0) * Math.PI / 180.0;
            var shiftedX = (upX * Math.Cos(turn)) - (upY * Math.Sin(turn));
            var shiftedY = (upX * Math.Sin(turn)) + (upY * Math.Cos(turn));
            var shifted = (site.SunX * shiftedX) + (site.SunY * shiftedY) + (site.SunZ * upZ);
            var afternoon = (1.0 + shifted) * 0.5;

            var span = lit - dark;
            double daylight;
            if (span > 0.001)
            {
                daylight = (afternoon - dark) / span;
                if (double.IsNaN(daylight))
                {
                    daylight = afternoon > 0.5 ? 1.0 : 0.0;
                }
            }
            else
            {
                daylight = dark + (span * 0.5);
            }

            var foldedColatitude = colatitude > Math.PI / 2.0 ? Math.PI - colatitude : colatitude;
            var degrees = ((Math.PI / 2.0) - foldedColatitude) * DegreesPerRadian;
            var anomaly = ((trueAnomalyRadians * DegreesPerRadian) + 360.0) % 360.0;
            var offset = curves.LatitudeBias(degrees)
                + (curves.LatitudeSunMultiplier(degrees) * daylight)
                + (curves.AxialSunBias(anomaly) * curves.AxialSunMultiplier(degrees));
            var eccentric = orbitFraction.HasValue ? curves.EccentricityBias(orbitFraction.Value) : 0.0;
            return offset + eccentric;
        }

        /* An angle whose cosine drifted past one by rounding is the pole it is next to. */
        private static double SafeAcos(double cosine)
        {
            var angle = Math.Acos(cosine);
            if (!double.IsNaN(angle))
            {
                return angle;
            }

            return cosine < 0.0 ? Math.PI : 0.0;
        }
    }
}
