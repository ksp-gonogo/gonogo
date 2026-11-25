using System;
using Gonogo.KSP;
using Xunit;
using ContractVector = Sitrep.Contract.Vector3d;

namespace Gonogo.KSP.Tests
{
    public class SceneFrameTests
    {
        private static (ContractVector X, ContractVector Z) Turned(double angle) => (
            new ContractVector(Math.Cos(angle), Math.Sin(angle), 0.0),
            new ContractVector(-Math.Sin(angle), Math.Cos(angle), 0.0));

        [Theory]
        [InlineData(0.0)]
        [InlineData(0.7)]
        [InlineData(-2.4)]
        [InlineData(3.1)]
        public void ReadsTheTurnBackOffTheTwoAxes(double angle)
        {
            var (x, z) = Turned(angle);

            Assert.Equal(angle, SceneFrame.TurnAboutPole(x, z)!.Value, 9);
        }

        [Fact]
        public void IsAbsentWhenTheFrameIsTiltedOffTheEquator()
        {
            var tilted = new ContractVector(0.8, 0.0, 0.6);
            var (_, z) = Turned(0.3);

            Assert.Null(SceneFrame.TurnAboutPole(tilted, z));
        }

        [Fact]
        public void IsAbsentWhenTheTwoAxesAreAReflectionOfATurn()
        {
            var (x, z) = Turned(0.5);
            var reflected = new ContractVector(-z.X, -z.Y, z.Z);

            Assert.Null(SceneFrame.TurnAboutPole(x, reflected));
        }

        [Fact]
        public void IsAbsentWhenTheGameGivesNoNumber()
        {
            var nan = new ContractVector(double.NaN, 0.0, 0.0);
            var (_, z) = Turned(0.0);

            Assert.Null(SceneFrame.TurnAboutPole(nan, z));
        }
    }
}
