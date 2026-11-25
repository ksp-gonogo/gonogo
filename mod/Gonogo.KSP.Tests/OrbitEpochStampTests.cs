using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class OrbitEpochStampTests
    {
        /*
         * The game's own sequence, from OrbitDriver.TrackRigidbody in the shipped assembly: the orbit is built
         * from the position read at universal time U and stamped U + (0 - fdtLast).
         */
        [Theory]
        [InlineData(1_000_000.0, 0.02)]
        [InlineData(1_204_800.37, 0.02)]
        [InlineData(86_400.0, 0.04)]
        public void PutsTheStepBackOnTheEpochTheGameStamped(double universalTime, double step)
        {
            var stamped = OrbitEpochStamp.GameStamp(universalTime, step);

            Assert.Equal(universalTime - step, stamped, 9);
            Assert.Equal(universalTime, OrbitEpochStamp.DescribedInstant(stamped, step), 6);
        }

        [Fact]
        public void IsNotKnownWhenTheStepWasNotRead()
        {
            Assert.Null(OrbitEpochStamp.DescribedInstantOrNull(100.0, null));
            Assert.Null(OrbitEpochStamp.DescribedInstantOrNull(100.0, double.NaN));
            Assert.Null(OrbitEpochStamp.DescribedInstantOrNull(100.0, -0.02));
            Assert.Equal(100.0, OrbitEpochStamp.DescribedInstantOrNull(100.0, 0.0)!.Value, 9);
            Assert.Equal(100.02, OrbitEpochStamp.DescribedInstantOrNull(100.0, 0.02)!.Value, 9);
        }
    }
}
