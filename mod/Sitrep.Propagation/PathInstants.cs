using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Propagation
{
    /// <summary>
    /// The instants a path's points are asked at, spread as a <see cref="PathSpacing"/>
    /// says. Only the instants come from here: the states at them are the elected
    /// provider's.
    /// </summary>
    public static class PathInstants
    {
        private const double FullTurn = 2.0 * Math.PI;

        /// <summary>
        /// <paramref name="count"/> instants from <paramref name="fromUt"/> to
        /// <paramref name="toUt"/>, both ends included, the same time apart.
        /// </summary>
        public static List<double> EvenInTime(double fromUt, double toUt, int count)
        {
            var n = Math.Max(2, count);
            var instants = new List<double>(n);
            for (var i = 0; i < n; i++)
            {
                instants.Add(i == n - 1 ? toUt : fromUt + ((toUt - fromUt) * i / (n - 1)));
            }
            return instants;
        }

        /// <summary>
        /// <paramref name="count"/> instants from <paramref name="fromUt"/> to
        /// <paramref name="toUt"/>, both ends included, the same anomaly apart along the
        /// conic through <paramref name="state"/> at <paramref name="seedUt"/>: eccentric
        /// on a closed orbit, hyperbolic on an open one. A circular, parabolic or radial
        /// path has no such anomaly to spread by, and gets <see cref="EvenInTime"/>.
        /// </summary>
        public static List<double> EvenInAnomaly(
            StateVector state,
            double mu,
            double seedUt,
            double fromUt,
            double toUt,
            int count)
        {
            var r = state.Position;
            var v = state.Velocity;
            var radius = r.Magnitude();
            var speedSquared = v.MagnitudeSquared();
            var radialDot = Vector3d.Dot(r, v);
            if (!(mu > 0.0) || !(radius > 0.0))
            {
                return EvenInTime(fromUt, toUt, count);
            }
            var eccentricity = ((r * (speedSquared - (mu / radius))) - (v * radialDot)) * (1.0 / mu);
            var ecc = eccentricity.Magnitude();
            var energy = (speedSquared / 2.0) - (mu / radius);
            if (!(ecc > 1e-9) || Math.Abs(ecc - 1.0) < 1e-6 || energy == 0.0 || double.IsNaN(ecc))
            {
                return EvenInTime(fromUt, toUt, count);
            }
            var sma = -mu / (2.0 * energy);
            return ecc < 1.0
                ? Closed(ecc, sma, mu, radius, radialDot, seedUt, fromUt, toUt, count)
                : Open(ecc, -sma, mu, radialDot, seedUt, fromUt, toUt, count);
        }

        private static List<double> Closed(
            double ecc,
            double sma,
            double mu,
            double radius,
            double radialDot,
            double seedUt,
            double fromUt,
            double toUt,
            int count)
        {
            var meanMotion = Math.Sqrt(mu / (sma * sma * sma));
            var seedAnomaly = Math.Atan2(radialDot / Math.Sqrt(mu * sma), 1.0 - (radius / sma));
            var seedMean = seedAnomaly - (ecc * Math.Sin(seedAnomaly));
            double AnomalyAt(double ut)
            {
                var mean = seedMean + (meanMotion * (ut - seedUt));
                var turns = Math.Floor(mean / FullTurn);
                return KeplerProvider.SolveEccentricAnomaly(mean - (turns * FullTurn), ecc) + (turns * FullTurn);
            }
            double InstantOf(double anomaly) =>
                seedUt + ((anomaly - (ecc * Math.Sin(anomaly)) - seedMean) / meanMotion);
            return Spread(AnomalyAt(fromUt), AnomalyAt(toUt), InstantOf, fromUt, toUt, count);
        }

        private static List<double> Open(
            double ecc,
            double semiAxis,
            double mu,
            double radialDot,
            double seedUt,
            double fromUt,
            double toUt,
            int count)
        {
            var meanMotion = Math.Sqrt(mu / (semiAxis * semiAxis * semiAxis));
            var sinhAnomaly = radialDot / (ecc * Math.Sqrt(mu * semiAxis));
            var seedAnomaly = Math.Log(sinhAnomaly + Math.Sqrt((sinhAnomaly * sinhAnomaly) + 1.0));
            var seedMean = (ecc * Math.Sinh(seedAnomaly)) - seedAnomaly;
            double AnomalyAt(double ut) =>
                KeplerProvider.SolveHyperbolicAnomaly(seedMean + (meanMotion * (ut - seedUt)), ecc);
            double InstantOf(double anomaly) =>
                seedUt + (((ecc * Math.Sinh(anomaly)) - anomaly - seedMean) / meanMotion);
            return Spread(AnomalyAt(fromUt), AnomalyAt(toUt), InstantOf, fromUt, toUt, count);
        }

        /* The ends are the caller's own instants, so an anomaly solved to a tolerance never moves them. */
        private static List<double> Spread(
            double fromAnomaly,
            double toAnomaly,
            Func<double, double> instantOf,
            double fromUt,
            double toUt,
            int count)
        {
            var n = Math.Max(2, count);
            var instants = new List<double>(n) { fromUt };
            for (var i = 1; i < n - 1; i++)
            {
                var ut = instantOf(fromAnomaly + ((toAnomaly - fromAnomaly) * i / (n - 1)));
                instants.Add(Math.Min(toUt, Math.Max(instants[i - 1], ut)));
            }
            instants.Add(toUt);
            return instants;
        }
    }
}
