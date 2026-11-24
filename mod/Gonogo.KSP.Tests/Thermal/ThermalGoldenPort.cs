using System;
using System.Collections.Generic;

namespace Gonogo.KSP.Tests.Thermal
{
    /// <summary>
    /// A transcription of KSP 1.12.5's <c>CelestialBody.GetAtmoThermalStats</c> (getBodyFlux
    /// set), Unity's unweighted <c>AnimationCurve</c> evaluation and a life-support mod 3.44's
    /// <c>Sim.TemperatureWithGeometry</c>, kept in the decompile's own shape and with
    /// <c>float</c> where the game computes in single precision. It produces the golden
    /// values the prediction's TypeScript port is held to.
    /// </summary>
    internal static class ThermalGoldenPort
    {
        internal const double StefanBoltzmann = 5.670373e-8;

        internal sealed class Key
        {
            public float Time;
            public float Value;
            public float In;
            public float Out;
        }

        internal sealed class Body
        {
            public double Radius;
            public double Emissivity;
            public double Albedo;
            public double SolarDayLength;
            public double CoreTemperatureOffset;
            public double RotationPeriod;
            public double Inclination;
            public bool Atmosphere;
            public double SeaLevelTemperature;
            public List<Key> LatBias = new List<Key>();
            public List<Key> LatSunMult = new List<Key>();
            public List<Key> AxialSunBias = new List<Key>();
            public List<Key> AxialSunMult = new List<Key>();
            public List<Key> EccBias = new List<Key>();
        }

        internal static float Evaluate(List<Key> keys, float t)
        {
            if (keys.Count == 0) return 0f;
            if (keys.Count == 1 || t <= keys[0].Time) return keys[0].Value;
            if (t >= keys[keys.Count - 1].Time) return keys[keys.Count - 1].Value;
            var i = 0;
            while (i < keys.Count - 2 && t > keys[i + 1].Time) i++;
            var a = keys[i];
            var b = keys[i + 1];
            double span = b.Time - a.Time;
            if (!(span > 0)) return a.Value;
            var m0 = a.Out * span;
            var m1 = b.In * span;
            if (double.IsInfinity(m0) || double.IsInfinity(m1)) return a.Value;
            var s = (t - a.Time) / span;
            var s2 = s * s;
            var s3 = s2 * s;
            return (float)((2 * s3 - 3 * s2 + 1) * a.Value + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * b.Value + (s3 - s2) * m1);
        }

        private static float Dot(double[] a, double[] b) =>
            (float)((float)((float)((float)a[0] * (float)b[0]) + (float)((float)a[1] * (float)b[1])) + (float)((float)a[2] * (float)b[2]));

        private static double[] RotateAbout(double[] v, double[] axis, double angle)
        {
            double c = Math.Cos(angle), s = Math.Sin(angle);
            var d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
            var cx = axis[1] * v[2] - axis[2] * v[1];
            var cy = axis[2] * v[0] - axis[0] * v[2];
            var cz = axis[0] * v[1] - axis[1] * v[0];
            return new[]
            {
                v[0] * c + cx * s + axis[0] * d * (1 - c),
                v[1] * c + cy * s + axis[1] * d * (1 - c),
                v[2] * c + cz * s + axis[2] * d * (1 - c),
            };
        }

        private static double Clamp01(double x) => Math.Min(Math.Max(x, 0.0), 1.0);
        private static double Lerp(double a, double b, double t) => a + (b - a) * Clamp01(t);
        private static double LerpUnclamped(double a, double b, double t) => a + (b - a) * t;

        /// <summary>The decompile's body, statement for statement, with its locals kept under their own names.</summary>
        internal static (double Emissive, double Albedo) BodyFluxes(
            Body body, double[] sunVector, double[] upAxis, double[] spinAxis, double altitude,
            double starDistance, double solarLuminosity, double spaceTemperature,
            double trueAnomalyDeg, double starOrbitEcc, double starOrbitShare)
        {
            double num = Dot(sunVector, spinAxis);
            double num2 = Dot(spinAxis, upAxis);
            double num3 = Math.Acos(num2);
            if (double.IsNaN(num3)) num3 = num2 < 0.0 ? Math.PI : 0.0;
            double num5 = Math.Acos(num);
            if (double.IsNaN(num5)) num5 = num < 0.0 ? Math.PI : 0.0;
            double num7 = (1.0 + Math.Cos(num5 - num3)) * 0.5;
            double num8 = (1.0 + Math.Cos(num5 + num3)) * 0.5;
            double num9 = num3;
            if (num3 > Math.PI / 2.0) num9 = Math.PI - num9;
            double num11 = solarLuminosity / (Math.PI * 4.0 * starDistance * starDistance);
            double num12 = (1.0 + Dot(sunVector, RotateAbout(upAxis, spinAxis, 45.0 * Math.Sign(body.RotationPeriod) * Math.PI / 180.0))) * 0.5;
            double num13 = num7 - num8;
            double num14;
            if (num13 > 0.001)
            {
                num14 = (num12 - num8) / num13;
                if (double.IsNaN(num14)) num14 = num12 > 0.5 ? 1.0 : 0.0;
            }
            else
            {
                num14 = num8 + num13 * 0.5;
            }

            double offset = 0.0;
            if (body.Atmosphere)
            {
                var num15 = (float)(Math.PI / 2.0 - num9);
                num15 *= 57.29578f;
                var time = (float)((trueAnomalyDeg + 360.0) % 360.0);
                var num16 = Evaluate(body.LatBias, num15) + (double)Evaluate(body.LatSunMult, num15) * num14 + (double)(Evaluate(body.AxialSunBias, time) * Evaluate(body.AxialSunMult, num15));
                var num17 = starOrbitEcc != 0.0 ? Evaluate(body.EccBias, (float)starOrbitShare) : 0.0;
                offset = num16 + num17;
            }

            double num18, num19, num20, bodyTemperature;
            if (body.Atmosphere)
            {
                var temperature = body.SeaLevelTemperature;
                bodyTemperature = temperature + offset;
                num19 = temperature + (double)(Evaluate(body.LatBias, 90f) + Evaluate(body.AxialSunMult, 0f - (float)body.Inclination));
                num20 = temperature + (double)(Evaluate(body.LatBias, 0f) + Evaluate(body.LatSunMult, 0f) + Evaluate(body.AxialSunMult, (float)body.Inclination));
                num18 = Clamp01(1.0 - Math.Sqrt(num20) * 0.0016);
            }
            else
            {
                var space = spaceTemperature;
                space *= space;
                space *= space;
                var num21 = 1.0 / (StefanBoltzmann * body.Emissivity);
                var num22 = num11 * (1.0 - body.Albedo) * num21;
                var num23 = Math.Sqrt(Math.Sqrt(0.25 * num22 + space));
                var num24 = Math.Sqrt(Math.Sqrt(num22 + space)) - num23;
                num20 = num23 + Math.Sqrt(num24) * 2.0;
                num19 = num23 - Math.Pow(num24, 1.1) * 1.22;
                var t = 2.0 / Math.Sqrt(Math.Sqrt(body.SolarDayLength));
                num20 = Lerp(num20, num23, t);
                num19 = Lerp(num19, num23, t);
                var d = Math.Sqrt(Math.Max(0.0, num7 * 2.0 - 1.0));
                num18 = Clamp01(1.0 - Math.Sqrt(num20) * 0.0016);
                var num25 = (num20 - num19) * d;
                var num26 = num19 + num25;
                var num27 = num19 + num25 * num18;
                bodyTemperature = Math.Max(spaceTemperature, num27 + (num26 - num27) * num14 + body.CoreTemperatureOffset);
            }

            var b = LerpUnclamped(LerpUnclamped(LerpUnclamped(num19, num20, LerpUnclamped(0.782048841, 0.87513007, num18)), LerpUnclamped(num19, num20, LerpUnclamped(0.093081228, 0.87513007, num18)), num14), LerpUnclamped(num19, num20, LerpUnclamped(0.398806364, 0.797612728, num18)), num7);
            var num28 = Lerp(bodyTemperature, b, 0.2 + altitude / body.Radius * 0.5);
            num28 *= num28;
            num28 *= num28;
            var num29 = Math.Min(body.Radius * body.Radius / ((body.Radius + altitude) * (body.Radius + altitude)), 1.0);
            var sunDot = sunVector[0] * upAxis[0] + sunVector[1] * upAxis[1] + sunVector[2] * upAxis[2];
            return (StefanBoltzmann * body.Emissivity * num28 * num29, num11 * 0.5 * (sunDot + 1.0) * body.Albedo * num29);
        }

        /// <summary>a life-support mod 3.44's Sim.TemperatureWithGeometry, with the background temperature given.</summary>
        internal static double VesselTemperature(
            double solarFlux, double albedoFlux, double bodyFlux,
            double solarCs, double bodyCs, double area, double emissivity, double background)
        {
            var total = solarFlux * solarCs + albedoFlux * bodyCs + bodyFlux * bodyCs;
            var backgroundAbsorbed = emissivity * StefanBoltzmann * Math.Pow(background, 4) * area;
            return Math.Pow((total + backgroundAbsorbed) / (emissivity * StefanBoltzmann * area), 0.25);
        }
    }
}
