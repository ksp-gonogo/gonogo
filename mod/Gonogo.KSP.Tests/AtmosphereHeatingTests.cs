using System;
using System.Linq;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The air temperature offset at a site, with a constant sun multiplier of ten
    /// kelvin so the figure read back is the share of that the sun's place gives.
    /// The vectors are worked by hand from the game's flight integrator, with the
    /// sense of its 45 degree turn taken from the temperatures flown on the Deck.
    /// </summary>
    public class AtmosphereHeatingTests
    {
        private static readonly double Cos45 = Math.Cos(Math.PI / 4.0);

        private static readonly HeatingCurves TenDegreesOfSun = new HeatingCurves { LatitudeSunMultiplier = _ => 10.0 };

        private static double Offset(double sunX, double sunY, double sunZ, double latitude = 0.0, double rotation = 0.0, double period = 21600.0, HeatingCurves? curves = null) =>
            AtmosphereHeating.Offset(new SiteSun(latitude, 0.0, rotation, period, sunX, sunY, sunZ), 0.0, null, curves ?? TenDegreesOfSun);

        [Fact]
        public void TheSunOverheadIsMostOfTheWayToThePeak()
        {
            Assert.Equal(10.0 * (1.0 + Cos45) / 2.0, Offset(1, 0, 0), 6);
        }

        [Fact]
        public void TheSunUnderTheSiteIsNearTheLowest()
        {
            Assert.Equal(10.0 * (1.0 - Cos45) / 2.0, Offset(-1, 0, 0), 6);
        }

        [Fact]
        public void TheWarmestMomentIsWhenTheSunStandsFortyFiveDegreesWestOfTheSite()
        {
            Assert.Equal(10.0, Offset(Cos45, -Cos45, 0), 6);
        }

        [Fact]
        public void WithTheSunFortyFiveDegreesEastOfTheSiteTheFigureIsHalfway()
        {
            Assert.Equal(5.0, Offset(Cos45, Cos45, 0), 6);
        }

        [Fact]
        public void ABodyTurningTheOtherWayPeaksWithTheSunToTheEast()
        {
            Assert.Equal(10.0, Offset(Cos45, Cos45, 0, period: -21600.0), 6);
        }

        /*
         * The two pad readings flown on the Deck at the same site, 313.082 K at UT 258.34 and 304.497 K at UT 77286.18, with the air
         * flat to 0.001 K for 36 s at the second and rising 0.00058 K a second at the first. Kerbin's sidereal rotation, initial rotation and orbit give the
         * sun's place at each; the temperature follows the daylight share linearly, so the pair fixes the figure's span, and that
         * span must then give the rate at the first and the stillness at the second.
         */
        private static double DaylightAtKsc(double ut)
        {
            const double LongitudeKsc = -74.55768;
            const double RotationPeriod = 21549.425183;
            const double InitialRotation = 90.0;
            const double YearSeconds = 9203545.0;
            const double Eccentricity = 0.0167;
            var rotation = (InitialRotation + (360.0 * ut / RotationPeriod)) % 360.0;
            var mean = (3.14 + (2.0 * Math.PI * ut / YearSeconds)) % (2.0 * Math.PI);
            var eccentric = mean;
            for (var i = 0; i < 40; i++)
            {
                eccentric = mean + (Eccentricity * Math.Sin(eccentric));
            }

            var trueAnomaly = 2.0 * Math.Atan2(Math.Sqrt(1.0 + Eccentricity) * Math.Sin(eccentric / 2.0), Math.Sqrt(1.0 - Eccentricity) * Math.Cos(eccentric / 2.0));
            var sunAngle = trueAnomaly + Math.PI;
            var toSun = new[] { Math.Cos(sunAngle), Math.Sin(sunAngle) };

            return AtmosphereHeating.Offset(new SiteSun(-0.09721, LongitudeKsc, rotation, RotationPeriod, toSun[0], toSun[1], 0.0), 0.0, null, TenDegreesOfSun) / 10.0;
        }

        /*
         * Four pad readings flown on the Deck at the same site (UT, kelvin). The game's temperature is the body's base curve plus the
         * daylight share times the sun multiplier, so the readings must lie on one rising line against the share the geometry gives,
         * with no phase fitted: only the line's base and span are free.
         */
        [Fact]
        public void TheDaylightShareLiesOnOneRisingLineAgainstThePadReadingsFlownOnTheDeck()
        {
            var pad = new[] { (258.34, 313.083), (77286.18, 304.497), (77306.99, 304.496), (82680.05, 308.887) };
            var shares = pad.Select(p => DaylightAtKsc(p.Item1)).ToArray();
            var meanShare = shares.Average();
            var meanKelvin = pad.Average(p => p.Item2);
            var span = shares.Zip(pad, (s, p) => (s - meanShare) * (p.Item2 - meanKelvin)).Sum() / shares.Sum(s => (s - meanShare) * (s - meanShare));
            var base0 = meanKelvin - (span * meanShare);

            Assert.InRange(span, 8.0, 10.0);
            for (var i = 0; i < pad.Length; i++)
            {
                Assert.InRange(Math.Abs(base0 + (span * shares[i]) - pad[i].Item2), 0.0, 0.1);
            }
        }

        [Fact]
        public void TurningTheBodyCarriesTheSiteRoundBeneathTheSun()
        {
            var noonAtNinetyDegrees = AtmosphereHeating.Offset(new SiteSun(0, 0, 90, 21600, 0, 1, 0), 0, null, TenDegreesOfSun);

            Assert.Equal(Offset(1, 0, 0), noonAtNinetyDegrees, 6);
        }

        [Fact]
        public void ALongitudeIsMeasuredEastOfTheBodysTurn()
        {
            var site = AtmosphereHeating.Offset(new SiteSun(0, 90, 0, 21600, 0, 1, 0), 0, null, TenDegreesOfSun);

            Assert.Equal(Offset(1, 0, 0), site, 6);
        }

        [Fact]
        public void AtAPoleTheSunOnTheHorizonGivesHalfAndTheLatitudeIsNinety()
        {
            double? seen = null;
            var curves = new HeatingCurves { LatitudeBias = degrees => { seen = degrees; return 0.0; }, LatitudeSunMultiplier = _ => 10.0 };

            var offset = Offset(1, 0, 0, latitude: 90, curves: curves);

            Assert.Equal(5.0, offset, 6);
            Assert.Equal(90.0, seen!.Value, 4);
        }

        [Fact]
        public void ALatitudeSouthIsReadAsTheSameDistanceFromTheEquator()
        {
            double? seen = null;
            var curves = new HeatingCurves { LatitudeBias = degrees => { seen = degrees; return 0.0; } };

            Offset(1, 0, 0, latitude: -30, curves: curves);

            Assert.Equal(30.0, seen!.Value, 4);
        }

        [Fact]
        public void TheLatitudeAxialAndEccentricityTermsAreAddedToTheSunTerm()
        {
            var curves = new HeatingCurves
            {
                LatitudeBias = degrees => degrees,
                LatitudeSunMultiplier = _ => 0.0,
                AxialSunBias = anomaly => anomaly / 10.0,
                AxialSunMultiplier = _ => 2.0,
                EccentricityBias = fraction => fraction * 100.0,
            };

            var offset = AtmosphereHeating.Offset(new SiteSun(30, 0, 0, 21600, 1, 0, 0), Math.PI, 0.25, curves);

            Assert.Equal(30.0 + (180.0 / 10.0 * 2.0) + 25.0, offset, 3);
        }

        [Fact]
        public void ACircularOrbitHasNoEccentricityTerm()
        {
            var curves = new HeatingCurves { EccentricityBias = _ => 99.0 };

            Assert.Equal(0.0, AtmosphereHeating.Offset(new SiteSun(0, 0, 0, 21600, 1, 0, 0), 0, null, curves), 6);
        }
    }
}
