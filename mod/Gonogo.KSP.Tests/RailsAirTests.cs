using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>The air a craft on rails moves through, by the sums the game does for a craft it has loaded.</summary>
    public class RailsAirTests
    {
        [Fact]
        public void DynamicPressureIsHalfTheDensityTimesTheSpeedSquared()
        {
            Assert.Equal(61.25, RailsAir.DynamicPressureKPa(density: 1.225, surfaceSpeed: 316.227766), 3);
            Assert.Equal(0.0, RailsAir.DynamicPressureKPa(density: 1.225, surfaceSpeed: 0.0));
        }

        [Fact]
        public void MachIsTheSpeedInSpeedsOfSoundAndZeroWhereNoSoundTravels()
        {
            Assert.Equal(2.0, RailsAir.Mach(surfaceSpeed: 680.0, speedOfSound: 340.0));
            Assert.Equal(0.0, RailsAir.Mach(surfaceSpeed: 680.0, speedOfSound: 0.0));
        }

        /// <summary>
        /// The game's sums take the arc cosine of these, so a vector as long as the
        /// distance to the sun gives no angle at all, or one that is far out.
        /// </summary>
        [Fact]
        public void TheSunsDirectionIsAUnitVectorHoweverFarTheSunIs()
        {
            var toSun = RailsAir.ToSun(craft: new Vector3d(10.0, 0.0, 0.0), sun: new Vector3d(10.0, 1200000.0, -1600000.0));

            Assert.Equal(0.0, toSun.x, 12);
            Assert.Equal(0.6, toSun.y, 12);
            Assert.Equal(-0.8, toSun.z, 12);
            Assert.Equal(0.6, Vector3d.Dot(toSun, new Vector3d(0.0, 1.0, 0.0)), 12);
        }

        [Fact]
        public void ACraftAtTheSunsOwnPlaceHasNoDirectionToIt()
        {
            var at = new Vector3d(1.0, 2.0, 3.0);

            Assert.Equal(0.0, RailsAir.ToSun(at, at).magnitude);
        }
    }
}
