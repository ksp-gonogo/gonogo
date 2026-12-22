using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The fall of a craft whose parachutes have still to open fully, against one
    /// flown on Kerbin: a 3.04 t capsule under a Mk16-XL set to open at 1000 m,
    /// landing 2415 m above sea level. It fell past 979 m at 190 m/s as the canopy
    /// began to open, was at 70 m/s by 667 m and came down at about 10 m/s from
    /// 616 m.
    /// </summary>
    public class FullDeployFallTests
    {
        private const double Mass = 3.04;
        private const double Gravity = 9.81;
        private const double Ground = 2415.0;

        /// <summary>Kerbin's air near enough: 1.225 kg/m³ at sea level, falling by a factor of e every 6 km.</summary>
        private static double Air(double altitude) => 1.225 * Math.Exp(-altitude / 6000.0);

        private static (double[] altitudes, double[] densities) Fall(double height)
        {
            var altitudes = Enumerable.Range(0, 9).Select(i => Ground + height * (8 - i) / 8.0).ToArray();
            return (altitudes, altitudes.Select(Air).ToArray());
        }

        /// <summary>The Mk16-XL: a 0.3 t canopy with a drag of 1 part open and 500 fully open.</summary>
        private static CanopyReading Mk16Xl(double opensAt = 1000.0, double? safeSpeed = null, double rampSeconds = 4.0) =>
            new CanopyReading(
                ParachuteDrag.PerPressure(8.0, 1.0 * 0.3, Mass),
                ParachuteDrag.PerPressure(8.0, 500.0 * 0.3, Mass),
                opensAt, safeSpeed, 0.0, rampSeconds, 0.0, 2.0);

        /// <summary>The drag that has the craft land at <paramref name="touchdown"/> if nothing more opens.</summary>
        private static double DragLandingAt(double touchdown, double speed, double height) =>
            speed * speed * Mass * Gravity * Air(Ground + height) / (Air(Ground) * touchdown * touchdown);

        private static (double? speed, double? seconds) Predicted(double drag, double speed, double height, params OpeningCanopy[] canopies)
        {
            var (altitudes, densities) = Fall(height);
            var fields = LandingModel.FullDeployFields(
                drag, Mass, Gravity, speed, Air(Ground + height), altitudes, densities, canopies);
            return ((double?)fields["fullDeployTouchdownSpeed"], (double?)fields["fullDeployTimeToImpact"]);
        }

        [Fact]
        public void ASemiDeployedChuteLandsTheCraftAtItsFullyOpenSpeedNotTheOneItIsFallingAt()
        {
            const double speed = 471.1;
            const double height = 16376.0;
            double drag = DragLandingAt(75.0, speed, height);
            var (altitudes, densities) = Fall(height);

            var current = LandingModel.AtmosphericFields(
                drag, "deployed", Mass * Gravity, speed, Air(Ground + height), Air(Ground), altitudes, densities)!;
            var opened = Predicted(drag, speed, height, OpeningCanopy.PartOpen(Mk16Xl()));

            Assert.Equal(75.0, (double)current["projectedTouchdownSpeed"]!, 6);
            Assert.InRange(opened.speed!.Value, 6.0, 10.5);
            Assert.True(opened.seconds > (double)current["atmosphericTimeToImpact"]!);
        }

        [Theory]
        [InlineData(214.3, 2793)]
        [InlineData(200.3, 1767)]
        [InlineData(192.3, 1173)]
        public void EverySampleOnTheWayDownGivesTheSameSoftLanding(double speed, double height)
        {
            // The craft was falling at terminal speed by here, so its drag was its weight.
            var opened = Predicted(Mass * Gravity, speed, height, OpeningCanopy.PartOpen(Mk16Xl()));

            Assert.InRange(opened.speed!.Value, 6.0, 10.5);
        }

        [Fact]
        public void TheTimeIsTheFallToTheOpeningHeightThenTheSlowOneBelowIt()
        {
            // In air of one density both legs have a closed form: 1000 m at 200 m/s, then 1000 m at the open canopy's speed.
            var altitudes = new[] { 2000.0, 1000.0, 0.0 };
            var densities = new[] { 1.0, 1.0, 1.0 };
            var canopy = Mk16Xl(rampSeconds: 0.0);
            double bare = 2.0 * Gravity / (200.0 * 200.0);
            double open = ParachuteDrag.TerminalSpeed(
                bare + canopy.FullPerPressure - canopy.SemiPerPressure, 1.0, Gravity);

            var fields = LandingModel.FullDeployFields(
                Mass * Gravity, Mass, Gravity, 200.0, 1.0, altitudes, densities,
                new[] { OpeningCanopy.PartOpen(canopy) });

            Assert.Equal(open, (double)fields["fullDeployTouchdownSpeed"]!, 6);
            Assert.InRange((double)fields["fullDeployTimeToImpact"]!, 5.0 + 1000.0 / open - 5.0, 5.0 + 1000.0 / open);
        }

        [Fact]
        public void AChuteOpeningTooLowToFinishGivesTheSpeedTheCraftStillHasAtTheGround()
        {
            var opened = Predicted(Mass * Gravity, 200.0, 1500.0, OpeningCanopy.PartOpen(Mk16Xl(opensAt: 100.0)));

            Assert.InRange(opened.speed!.Value, 150.0, 200.0);
        }

        [Fact]
        public void AnArmedChuteCountsItsWholeDragAndAnOpeningOneOnlyWhatIsStillToCome()
        {
            var reading = Mk16Xl();
            var armed = Predicted(Mass * Gravity, 200.0, 1500.0, OpeningCanopy.Armed(reading));
            var half = CanopyReading.Opening(reading.SemiPerPressure, reading.FullPerPressure, 4.0, 0.5, 2.0);
            // Half way through its opening the canopy gives nearly all the drag measured.
            double speed = 60.0;
            double drag = OpeningCanopy.PartOpen(half).MeasuredPerPressure * Mass * 0.5 * Air(Ground + 700.0) * speed * speed;
            var opening = Predicted(drag, speed, 700.0, OpeningCanopy.PartOpen(half));

            Assert.InRange(armed.speed!.Value, 6.0, 10.5);
            Assert.InRange(opening.speed!.Value, 6.0, 10.5);
        }

        [Fact]
        public void AChuteTheGameNeverLetsOpenAtTheCraftsSpeedChangesNothing()
        {
            var opened = Predicted(Mass * Gravity, 200.0, 1500.0, OpeningCanopy.Armed(Mk16Xl(safeSpeed: 50.0)));

            Assert.Null(opened.speed);
            Assert.Null(opened.seconds);
        }

        [Fact]
        public void NothingIsGivenWithNoChuteToOpenOrWhenThePartsWereNotRead()
        {
            Assert.Null(Predicted(Mass * Gravity, 200.0, 1500.0).speed);
            Assert.Null(Predicted(Mass * Gravity, 200.0, 1500.0, OpeningCanopy.PartOpen(Mk16Xl(opensAt: 0.0))).speed);

            var (altitudes, densities) = Fall(1500.0);
            var unread = LandingModel.FullDeployFields(
                null, Mass, Gravity, 200.0, 1.0, altitudes, densities, new List<OpeningCanopy>());
            Assert.Null(unread["fullDeployTouchdownSpeed"]);
            Assert.Null(unread["fullDeployTimeToImpact"]);
        }
    }
}
