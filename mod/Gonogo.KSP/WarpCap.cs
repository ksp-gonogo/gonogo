using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// The highest high-warp rung the game will accept for a craft. It follows
    /// the checks <c>TimeWarp</c> makes when a rung above the physics rung is
    /// asked for, in the order it makes them.
    /// </summary>
    internal static class WarpCap
    {
        /* The square of the surface speed above which the game counts a craft that is down as still moving. */
        private const double MovingSpeedSquared = 0.09;

        /* The rung the game holds to ahead of a sphere of influence change, and how many seconds ahead. */
        private const int TransitionIndex = 3;
        private const double TransitionLeadSeconds = 50;

        internal struct Craft
        {
            /// <summary>A kerbal among the loaded craft is on a ladder.</summary>
            public bool KerbalOnLadder;
            public bool LandedOrSplashed;
            public double SurfaceSpeedSquared;
            /// <summary>Static pressure where the craft is.</summary>
            public double StaticPressure;
            public double GeeForce;
            public double Altitude;
            public double PeriapsisAltitude;
            /// <summary>Seconds to the end of this orbit patch, or null where the patch is the last or the game does not slow for it.</summary>
            public double? SecondsToTransition;
        }

        internal struct Rules
        {
            /// <summary>The last rung of the warp rate table.</summary>
            public int TopIndex;
            /// <summary>The highest rung the game grants without any check.</summary>
            public int PhysicsIndex;
            public double GeeThreshold;
            /// <summary>The setting that limits warp by the craft's altitude; otherwise it is limited by periapsis.</summary>
            public bool LimitByCraftAltitude;
            /// <summary>The periapsis above which the periapsis setting applies no altitude limit.</summary>
            public double FreePeriapsisAltitude;
            /// <summary>Rails rate of a rung.</summary>
            public Func<int, double> Rate;
            /// <summary>The altitude below which the game refuses a rung.</summary>
            public Func<int, double> AltitudeLimit;
            /// <summary>What <c>TimeWarp.GetMaxRateForAltitude</c> answers for the craft's altitude.</summary>
            public Func<int> RungForAltitude;
            /// <summary>Altitude and static pressure one physics step ahead at a rung's rate.</summary>
            public Func<int, (double altitude, double pressure)> Ahead;
        }

        public static int HighWarp(Craft craft, Rules rules)
        {
            var physics = rules.PhysicsIndex;
            if (craft.KerbalOnLadder)
            {
                return physics;
            }

            int rung;
            if (craft.LandedOrSplashed)
            {
                if (craft.SurfaceSpeedSquared > MovingSpeedSquared)
                {
                    return physics;
                }

                rung = rules.TopIndex;
            }
            else
            {
                if (craft.StaticPressure > 0 || craft.GeeForce > rules.GeeThreshold)
                {
                    return physics;
                }

                rung = FlyingRung(craft, rules);
            }

            if (craft.SecondsToTransition is { } seconds && rung > TransitionIndex
                && seconds < (rules.Rate(TransitionIndex) + 1) / 2 + TransitionLeadSeconds)
            {
                rung = TransitionIndex;
            }

            return Math.Max(rung, physics);
        }

        private static int FlyingRung(Craft craft, Rules rules)
        {
            var rung = rules.TopIndex;
            if (rules.LimitByCraftAltitude && craft.Altitude < rules.AltitudeLimit(rung))
            {
                rung = rules.RungForAltitude();
            }

            if (rung <= rules.PhysicsIndex)
            {
                return rung;
            }

            var ahead = rules.Ahead(rung);
            while (rung > rules.PhysicsIndex && (ahead.pressure > 0 || ahead.altitude < 0))
            {
                rung--;
                ahead = rules.Ahead(rung);
            }

            if (!rules.LimitByCraftAltitude && craft.PeriapsisAltitude > rules.FreePeriapsisAltitude)
            {
                return rung;
            }

            while (rung > rules.PhysicsIndex && ahead.altitude < rules.AltitudeLimit(rung))
            {
                rung--;
                ahead = rules.Ahead(rung);
            }

            return rung;
        }
    }
}
