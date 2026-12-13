using Xunit;

namespace Sitrep.Host.Tests
{
    public class ManeuverRemainingTests
    {
        [Fact]
        public void TheFirstNodeReadsWhatIsLeftFromTheCurrentOrbit()
        {
            Assert.Equal(12.0, ManeuverRemaining.Of(0, true, 28.9, () => 12.0));
        }

        /// <summary>From the current orbit a later node's vector still holds the burns ahead of it: 286 for a planned 28.5.</summary>
        [Fact]
        public void ALaterNodeHasItsPlannedFigureLeft()
        {
            Assert.Equal(28.5, ManeuverRemaining.Of(1, true, 28.5, () => 286.1));
        }

        [Fact]
        public void ThereIsNoFigureUntilThePostBurnOrbitIsDrawn()
        {
            Assert.Null(ManeuverRemaining.Of(0, false, 28.9, () => 28.9));
            Assert.Null(ManeuverRemaining.Of(1, false, 28.5, () => 28.5));
        }

        [Theory]
        [InlineData(double.NaN)]
        [InlineData(double.PositiveInfinity)]
        public void ANonFiniteReadingIsNoFigure(double reading)
        {
            Assert.Null(ManeuverRemaining.Of(0, true, 28.9, () => reading));
            Assert.Null(ManeuverRemaining.Of(1, true, reading, () => 1.0));
        }
    }
}
