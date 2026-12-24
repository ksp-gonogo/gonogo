using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The game updates an unloaded craft's situation in flight alone, so outside
    /// a flight it is worked out from the orbit the craft is on, by the game's own rule.
    /// </summary>
    public class RailsSituationTests
    {
        private const double Atmosphere = 70_000;
        private const double SphereOfInfluence = 84_159_286;

        [Theory]
        [InlineData(0.01, 700_000, 90_000, 95_000, "ORBITING")]
        [InlineData(0.05, 700_000, 20_000, 95_000, "SUB_ORBITAL")]
        [InlineData(0.05, 700_000, 20_000, 60_000, "FLYING")]
        [InlineData(1.2, -700_000, 90_000, 95_000, "ESCAPING")]
        [InlineData(0.99, 90_000_000, 90_000, 95_000, "ESCAPING")]
        public void ItFollowsFromTheOrbitAroundABodyWithAir(double eccentricity, double apoapsisRadius, double periapsisAltitude, double altitude, string expected)
        {
            Assert.Equal(expected, RailsSituation.Of(eccentricity, apoapsisRadius, periapsisAltitude, altitude, SphereOfInfluence, Atmosphere));
        }

        [Theory]
        [InlineData(5_000, "ORBITING")]
        [InlineData(-1_000, "SUB_ORBITAL")]
        public void AnAirlessBodyIsOrbitedDownToItsSurface(double periapsisAltitude, string expected)
        {
            Assert.Equal(expected, RailsSituation.Of(0.05, 300_000, periapsisAltitude, 8_000, 2_429_559, 0));
        }

        [Fact]
        public void ACraftLowOverGroundBelowTheDatumOfAnAirlessBodyIsNotFlying()
        {
            Assert.Equal("SUB_ORBITAL", RailsSituation.Of(0.05, 300_000, -3_000, -500, 2_429_559, 0));
        }
    }
}
