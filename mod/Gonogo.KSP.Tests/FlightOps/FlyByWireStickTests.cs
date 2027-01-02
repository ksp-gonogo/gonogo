using Xunit;

namespace Gonogo.KSP.Tests.FlightOps
{
    /// <summary>
    /// The override runs after SAS has written pitch, yaw and roll, so writing a
    /// centred axis there takes the craft away from SAS and leaves it turning.
    /// </summary>
    public class FlyByWireStickTests
    {
        private const float Threshold = 0.05f;

        private static FlyByWireStick Stick(bool sas, float pitch = 0f, float yaw = 0f, float roll = 0f) =>
            new FlyByWireStick(sas, pitch, yaw, roll, Threshold);

        [Fact]
        public void ACentredStickLeavesEveryAxisToSas()
        {
            var stick = Stick(sas: true);

            Assert.Equal(0.4f, stick.Pitch(0.4f));
            Assert.Equal(-0.6f, stick.Yaw(-0.6f));
            Assert.Equal(0.1f, stick.Roll(0.1f));
            Assert.False(stick.TakesAny);
        }

        [Theory]
        [InlineData(0.3f, -0.6f)]
        [InlineData(0.3f, 0.9f)]
        [InlineData(-0.3f, 0.6f)]
        public void AHeldAxisWinsOverSasWhicheverWaySasPushes(float held, float sas)
        {
            Assert.Equal(held, Stick(sas: true, yaw: held).Yaw(sas));
        }

        [Fact]
        public void HoldingOneAxisLeavesTheOthersToSas()
        {
            var stick = Stick(sas: true, yaw: 0.3f);

            Assert.Equal(0.4f, stick.Pitch(0.4f));
            Assert.Equal(-0.2f, stick.Roll(-0.2f));
            Assert.True(stick.TakesYaw);
            Assert.False(stick.TakesPitch);
            Assert.False(stick.TakesRoll);
        }

        [Fact]
        public void SasIsToldOfTheStickOnEveryHeldFrameAndNotAfterTheRelease()
        {
            Assert.True(Stick(sas: true, pitch: 1f).TakesAny);
            Assert.True(Stick(sas: true, yaw: -1f).TakesAny);
            Assert.True(Stick(sas: true, roll: 1f).TakesAny);
            Assert.False(Stick(sas: true).TakesAny);
        }

        [Fact]
        public void AStickRestingJustOffCentreIsNotHeld()
        {
            var stick = Stick(sas: true, pitch: Threshold, yaw: -Threshold, roll: 0.01f);

            Assert.False(stick.TakesAny);
            Assert.Equal(0.4f, stick.Pitch(0.4f));
            Assert.Equal(0.4f, stick.Yaw(0.4f));
            Assert.Equal(0.4f, stick.Roll(0.4f));
        }

        [Fact]
        public void WithSasOffTheStickOwnsEveryAxisCentredOnesIncluded()
        {
            var stick = Stick(sas: false, yaw: 0.02f);

            Assert.Equal(0f, stick.Pitch(0.7f));
            Assert.Equal(0.02f, stick.Yaw(0.7f));
            Assert.Equal(0f, stick.Roll(0.7f));
            Assert.False(stick.TakesAny);
        }
    }
}
