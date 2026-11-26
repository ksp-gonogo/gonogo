using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class FlightModelKeyTests
    {
        private static ulong Craft(double thrustLimit, double vacuumIsp, double dragWeight)
        {
            var key = new FlightModelKey();
            key.Add("craft");
            key.Add(1234UL);
            key.Add(thrustLimit);
            key.Add(vacuumIsp);
            key.Add(dragWeight);
            return key.Value;
        }

        [Fact]
        public void TheSameInputsGiveTheSameKey()
        {
            Assert.Equal(Craft(100, 345, 1), Craft(100, 345, 1));
        }

        [Fact]
        public void AMovedThrustLimiterChangesTheKey()
        {
            Assert.NotEqual(Craft(100, 345, 1), Craft(50, 345, 1));
        }

        [Fact]
        public void AChangedIspChangesTheKey()
        {
            Assert.NotEqual(Craft(100, 345, 1), Craft(100, 320, 1));
        }

        [Fact]
        public void ADeployedPartsDragWeightChangesTheKey()
        {
            Assert.NotEqual(Craft(100, 345, 1), Craft(100, 345, 0));
        }

        [Fact]
        public void AStringsBoundaryIsPartOfTheKey()
        {
            var joined = new FlightModelKey();
            joined.Add("ab");
            joined.Add("c");
            var split = new FlightModelKey();
            split.Add("a");
            split.Add("bc");
            Assert.NotEqual(joined.Value, split.Value);
        }
    }
}
