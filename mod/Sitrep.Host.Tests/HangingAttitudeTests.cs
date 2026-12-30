using System;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class HangingAttitudeTests
    {
        [Fact]
        public void TheCraftHangsBelowItsCanopiesWhicheverWayItPoints()
        {
            var up = LandingModel.HangingUp(new[] { (2.0, 0.0, 1.0), (2.0, 0.0, -1.0) });

            Assert.Equal((1.0, 0.0, 0.0), up);
        }

        [Fact]
        public void NoCanopyOrOneAtTheCentreOfMassSaysNoAttitude()
        {
            Assert.Null(LandingModel.HangingUp(Array.Empty<(double, double, double)>()));
            Assert.Null(LandingModel.HangingUp(new[] { (0.05, 0.0, 0.0) }));
            Assert.Null(LandingModel.HangingUp(new[] { (1.0, 0.0, 0.0), (-1.0, 0.0, 0.0) }));
        }
    }
}
