using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class PitchPlaneAngleTests
    {
        [Fact]
        public void FlyingNoseFirstAlongTheAirflowIsZero()
        {
            Assert.Equal(0.0, PitchPlaneAngle.Signed(100, 0, 100)!.Value, 9);
        }

        [Fact]
        public void TheNoseAboveTheAirflowIsPositiveAndBelowItNegative()
        {
            // The airflow comes from the belly side: the velocity has a component along down.
            Assert.Equal(45.0, PitchPlaneAngle.Signed(70.710678, 70.710678, 100)!.Value, 5);
            Assert.Equal(-45.0, PitchPlaneAngle.Signed(70.710678, -70.710678, 100)!.Value, 5);
        }

        [Fact]
        public void FlyingTailFirstIsOneHundredAndEightyEitherSideOfIt()
        {
            Assert.Equal(180.0, PitchPlaneAngle.Signed(-100, 0, 100)!.Value, 9);
            Assert.Equal(90.0, PitchPlaneAngle.Signed(0, 100, 100)!.Value, 9);
        }

        [Fact]
        public void AVesselNotMovingThroughTheAirHasNoAngleAndNeverZero()
        {
            Assert.Null(PitchPlaneAngle.Signed(0, 0, 0));
            Assert.Null(PitchPlaneAngle.Signed(1, 1, 0));
        }
    }
}
