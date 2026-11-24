using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Xunit;

namespace Gonogo.KSP.Tests.Thermal
{
    /// <summary>
    /// The golden values the prediction's thermal port is held to, computed by the C#
    /// transcription of the game's own functions. The same inputs and numbers sit in
    /// packages/prediction/src/thermal.test.ts, to 1e-9.
    /// </summary>
    public sealed class ThermalGoldenTests
    {
        private const double Sigma = 5.670373e-8;
        private const double StarDistance = 13_599_840_256.0;
        private const double Luminosity = 1360.0 * 4.0 * Math.PI * StarDistance * StarDistance;

        private static double[] Unit(double x, double y, double z)
        {
            var n = Math.Sqrt(x * x + y * y + z * z);
            return new[] { x / n, y / n, z / n };
        }

        private static ThermalGoldenPort.Body Mun() => new ThermalGoldenPort.Body
        {
            Radius = 200_000, Emissivity = 0.95, Albedo = 0.1, SolarDayLength = 141_115.4,
            CoreTemperatureOffset = 0, RotationPeriod = 138_984.4, Inclination = 0,
        };

        private static List<ThermalGoldenPort.Key> Keys(params float[] k)
        {
            var keys = new List<ThermalGoldenPort.Key>();
            for (var i = 0; i < k.Length; i += 4)
                keys.Add(new ThermalGoldenPort.Key { Time = k[i], Value = k[i + 1], In = k[i + 2], Out = k[i + 3] });
            return keys;
        }

        private static ThermalGoldenPort.Body Kerbin() => new ThermalGoldenPort.Body
        {
            Radius = 600_000, Emissivity = 0.9, Albedo = 0.35, SolarDayLength = 21_600,
            CoreTemperatureOffset = 0, RotationPeriod = 21_549.425, Inclination = 0, Atmosphere = true,
            SeaLevelTemperature = 288.15,
            LatBias = Keys(0f, 17f, 0f, -0.03f, 40f, 0f, -0.6f, -0.6f, 90f, -26f, -0.1f, 0f),
            LatSunMult = Keys(0f, 9f, 0f, 0f, 40f, 14.2f, 0.1f, 0.1f, 90f, 9f, -0.03f, 0f),
            AxialSunBias = Keys(0f, -2f, 0f, 0f, 90f, 0f, 0.05f, 0.05f, 180f, 2f, 0f, 0f, 270f, 0f, -0.05f, -0.05f, 360f, -2f, 0f, 0f),
            AxialSunMult = Keys(0f, 0f, 0f, 0f, 90f, 1f, 0f, 0f),
            EccBias = Keys(0f, 0f, 0f, 3f, 1f, 3f, 3f, 0f),
        };

        internal static IEnumerable<(string Name, double Value)> Golden()
        {
            var spin = Unit(0, 0, 1);
            var sunward = Unit(1, 0, 0);
            var day = ThermalGoldenPort.BodyFluxes(Mun(), sunward, Unit(0.8, 0.6, 0.1), spin, 50_000, StarDistance, Luminosity, 4.0, 0, 0, 0);
            yield return ("munDay.emissive", day.Emissive);
            yield return ("munDay.albedo", day.Albedo);
            var night = ThermalGoldenPort.BodyFluxes(Mun(), sunward, Unit(-0.9, 0.3, -0.2), spin, 50_000, StarDistance, Luminosity, 4.0, 0, 0, 0);
            yield return ("munNight.emissive", night.Emissive);
            yield return ("munNight.albedo", night.Albedo);
            var kerbin = ThermalGoldenPort.BodyFluxes(Kerbin(), sunward, Unit(-0.5, 0.7, 0.4), spin, 1_000_000, StarDistance, Luminosity, 4.0, 30, 0, 0.4);
            yield return ("kerbinNight.emissive", kerbin.Emissive);
            yield return ("kerbinNight.albedo", kerbin.Albedo);
            var eccentric = ThermalGoldenPort.BodyFluxes(Kerbin(), sunward, Unit(0.6, -0.2, 0.7), spin, 80_000, StarDistance, Luminosity, 4.0, 200, 0.1, 0.7);
            yield return ("kerbinEccentric.emissive", eccentric.Emissive);
            yield return ("kerbinEccentric.albedo", eccentric.Albedo);
            yield return ("vessel.shadow", ThermalGoldenPort.VesselTemperature(0, kerbin.Albedo, kerbin.Emissive, 4.0, 3.5, 26.0, 0.9, 4.0));
            yield return ("vessel.sun", ThermalGoldenPort.VesselTemperature(1360, day.Albedo, day.Emissive, 4.0, 3.5, 26.0, 0.9, 4.0));
        }

        [Fact]
        public void the_transcription_gives_the_golden_values()
        {
            var got = string.Join("\n", Golden().Select(g => g.Name + " " + g.Value.ToString("R", CultureInfo.InvariantCulture)));
            Assert.Equal(Expected, got);
        }

        private const string Expected =
            "munDay.emissive 201.21458055209803\n" +
            "munDay.albedo 78.163214814351\n" +
            "munNight.emissive 191.9461622923038\n" +
            "munNight.albedo 3.121292626535581\n" +
            "kerbinNight.emissive 60.687477064069526\n" +
            "kerbinNight.albedo 15.829169926873256\n" +
            "kerbinEccentric.emissive 325.9399256849134\n" +
            "kerbinEccentric.albedo 303.14094077717766\n" +
            "vessel.shadow 119.19259088929623\n" +
            "vessel.sun 263.7181716443855";
    }
}
