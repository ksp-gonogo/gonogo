using System;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class PanelLightTests
    {
        private const double KerbinDistance = 13_599_840_256.0;
        private const double FluxAtHome = 1360.0;
        private const double Luminosity = KerbinDistance * KerbinDistance * 4.0 * Math.PI * FluxAtHome;

        [Fact]
        public void APanelWithNoCurveInUseIsRatedAtTheHomeBodysDistance()
        {
            Assert.Equal(KerbinDistance, PanelLight.RatedDistance(false, Luminosity, FluxAtHome)!.Value, 0);
        }

        [Fact]
        public void APanelThatFollowsItsCurveHasNoRatedDistance()
        {
            Assert.Null(PanelLight.RatedDistance(true, Luminosity, FluxAtHome));
        }

        [Theory]
        [InlineData(0.0, FluxAtHome)]
        [InlineData(Luminosity, 0.0)]
        [InlineData(double.NaN, FluxAtHome)]
        public void AStarWithNoLightGivesNone(double luminosity, double fluxAtHome)
        {
            Assert.Null(PanelLight.RatedDistance(false, luminosity, fluxAtHome));
        }
    }
}
