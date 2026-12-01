using System;
using Sitrep.Contract;

namespace Sitrep.Propagation
{
    /// <summary>
    /// A body's orbit restated about its primary's mass and its own together,
    /// which is what a body moving under real mutual gravity follows.
    /// </summary>
    public static class OwnMassConic
    {
        /// <summary>
        /// The conic about both masses that has the same position and velocity at
        /// <paramref name="atUt"/> as <paramref name="orbit"/>, in the same plane,
        /// with <paramref name="atUt"/> as its epoch. Null when
        /// <paramref name="ownMu"/> is not a positive number or the orbit does not
        /// close.
        /// </summary>
        /// <param name="orbit">Elements whose <see cref="OrbitElements.Mu"/> is the primary's alone.</param>
        /// <param name="ownMu">The body's own gravitational parameter, in m³/s².</param>
        /// <param name="atUt">The instant the two conics share a state.</param>
        public static OrbitElements? About(OrbitElements orbit, double ownMu, double atUt)
        {
            if (!(ownMu > 0.0) || double.IsInfinity(ownMu)
                || !(orbit.Mu > 0.0) || !(orbit.Sma > 0.0) || !(orbit.Ecc >= 0.0) || !(orbit.Ecc < 1.0))
            {
                return null;
            }

            var meanMotion = Math.Sqrt(orbit.Mu / (orbit.Sma * orbit.Sma * orbit.Sma));
            var meanAnomaly = Wrap(orbit.MeanAnomalyAtEpoch + (meanMotion * (atUt - orbit.Epoch)));
            if (double.IsNaN(meanAnomaly))
            {
                return null;
            }
            var eccentricAnomaly = KeplerProvider.SolveEccentricAnomaly(meanAnomaly, orbit.Ecc);
            var trueAnomaly = 2.0 * Math.Atan2(
                Math.Sqrt(1.0 + orbit.Ecc) * Math.Sin(eccentricAnomaly / 2.0),
                Math.Sqrt(1.0 - orbit.Ecc) * Math.Cos(eccentricAnomaly / 2.0));

            /*
             * Position and velocity are the same on both conics, so the radius, the
             * radial speed and the angular momentum are too. With the momentum held,
             * the semi-latus rectum shrinks by the ratio of the masses, and the two
             * components of the eccentricity follow from the radius and radial speed.
             */
            var mu = orbit.Mu + ownMu;
            var ratio = orbit.Mu / mu;
            var rectum = orbit.Sma * (1.0 - (orbit.Ecc * orbit.Ecc));
            var radius = orbit.Sma * (1.0 - (orbit.Ecc * Math.Cos(eccentricAnomaly)));
            var alongPeriapsis = (rectum * ratio / radius) - 1.0;
            var acrossPeriapsis = ratio * orbit.Ecc * Math.Sin(trueAnomaly);

            var ecc = Math.Sqrt((alongPeriapsis * alongPeriapsis) + (acrossPeriapsis * acrossPeriapsis));
            if (!(ecc < 1.0))
            {
                return null;
            }
            var restatedTrue = Math.Atan2(acrossPeriapsis, alongPeriapsis);
            var restatedEccentric = 2.0 * Math.Atan2(
                Math.Sqrt(1.0 - ecc) * Math.Sin(restatedTrue / 2.0),
                Math.Sqrt(1.0 + ecc) * Math.Cos(restatedTrue / 2.0));

            return new OrbitElements(
                rectum * ratio / (1.0 - (ecc * ecc)),
                ecc,
                orbit.Inc,
                orbit.Lan,
                Wrap(orbit.ArgPe + trueAnomaly - restatedTrue),
                Wrap(restatedEccentric - (ecc * Math.Sin(restatedEccentric))),
                atUt,
                mu);
        }

        private static double Wrap(double angle)
        {
            var turn = 2.0 * Math.PI;
            var wrapped = angle % turn;
            return wrapped < 0.0 ? wrapped + turn : wrapped;
        }
    }
}
