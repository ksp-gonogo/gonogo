using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// A 4 t craft coming down through Kerbin's air with its engine burning: what
    /// it touches down at follows from its thrust and the speed it has, not from
    /// the speed its drag alone would let it reach.
    /// </summary>
    public class PoweredDescentTests
    {
        private const double Mass = 4.0;
        private const double Gravity = 9.81;
        private const double Weight = Mass * Gravity;

        private static double Air(double altitude) => 1.225 * Math.Exp(-altitude / 5600.0);

        private static (double[] altitudes, double[] densities) Column(double height)
        {
            var altitudes = Enumerable.Range(0, 9).Select(i => height * (8 - i) / 8.0).ToArray();
            return (altitudes, altitudes.Select(Air).ToArray());
        }

        private static double Drag(double area, double height, double speed) =>
            0.5 * Air(height) * speed * speed * area / 1000.0;

        private static (double? thrustToWeight, double? speed, double? seconds) Powered(
            double height, double sink, double upThrust, double area = 1.0, double along = 0.0,
            double alongThrust = 0.0, double lift = 0.0, params OpeningCanopy[] canopies)
        {
            var (altitudes, densities) = Column(height);
            var fields = LandingModel.PoweredFields(
                Drag(area, height, Math.Sqrt(sink * sink + along * along)), lift, upThrust, alongThrust,
                Mass, Gravity, -sink, along, Air(height), altitudes, densities, canopies);
            return ((double?)fields["upwardThrustToWeight"], (double?)fields["poweredTouchdownSpeed"],
                (double?)fields["poweredTimeToImpact"]);
        }

        [Theory]
        [InlineData(0.5)]
        [InlineData(1.0)]
        [InlineData(4.0)]
        public void ACraftHeldAtASteadySpeedByItsEngineTouchesDownAtThatSpeed(double area)
        {
            var fall = Powered(100.0, 10.0, Weight - Drag(area, 100.0, 10.0), area);

            Assert.InRange(fall.speed!.Value, 9.9, 10.1);
            Assert.InRange(fall.seconds!.Value, 9.9, 10.1);
        }

        [Fact]
        public void AnEngineShortOfTheWeightLetsTheCraftSpeedUpFromTheSpeedItHas()
        {
            // With no drag to speak of, v² = 10² + 2 (0.05 g) 100, over which the time is the height at the mean speed.
            var fall = Powered(100.0, 10.0, 0.95 * Weight, area: 0.0);
            double landing = Math.Sqrt(100.0 + 2 * 0.05 * Gravity * 100.0);

            Assert.Equal(landing, fall.speed!.Value, 3);
            Assert.Equal(100.0 / ((10.0 + landing) / 2.0), fall.seconds!.Value, 3);
        }

        [Fact]
        public void ACraftItsEngineStopsAboveTheGroundHasNoTouchdownYet()
        {
            var fall = Powered(100.0, 10.0, 1.5 * Weight);

            Assert.Equal(1.5, fall.thrustToWeight!.Value, 6);
            Assert.Null(fall.speed);
            Assert.Null(fall.seconds);
        }

        [Fact]
        public void SidewaysSpeedCountsInTheTouchdownAndNotInTheTime()
        {
            var fall = Powered(100.0, 10.0, Weight, area: 0.0, along: 30.0);

            Assert.Equal(Math.Sqrt(1000.0), fall.speed!.Value, 3);
            Assert.Equal(10.0, fall.seconds!.Value, 3);
        }

        [Fact]
        public void AParachuteStillToOpenSlowsAPoweredDescentToo()
        {
            var canopy = OpeningCanopy.Armed(new CanopyReading(
                ParachuteDrag.PerPressure(8.0, 0.1, Mass), ParachuteDrag.PerPressure(8.0, 50.0, Mass),
                400.0, null, 0.0, 2.0, 0.0, 2.0));
            var without = Powered(1000.0, 80.0, 0.5 * Weight);
            var with = Powered(1000.0, 80.0, 0.5 * Weight, canopies: canopy);

            Assert.True(with.speed < without.speed / 3.0);
            Assert.True(with.seconds > without.seconds);
        }

        [Fact]
        public void APlaneCarriedByItsWingsOrACraftWithNoEngineBurningIsNotPowered()
        {
            Assert.Equal((null, null, null), Powered(1000.0, 5.0, 0.1 * Weight, along: 80.0, alongThrust: 4.0, lift: Weight));
            Assert.Equal((null, null, null), Powered(1000.0, 100.0, 0.0));
        }

        [Fact]
        public void NothingIsGivenWhenThePartsWereNotRead()
        {
            var (altitudes, densities) = Column(100.0);
            var fields = LandingModel.PoweredFields(
                null, 0, Weight, 0, Mass, Gravity, -10, 0, Air(100), altitudes, densities, new List<OpeningCanopy>());

            Assert.All(fields.Values, Assert.Null);
        }
    }
}
