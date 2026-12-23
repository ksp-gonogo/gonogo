using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// A landing on wheels is survived or not by the speed into the ground, while
    /// one on anything solid is by the whole speed.
    /// </summary>
    public class TouchdownOnWheelsTests
    {
        private const double Gravity = 9.81;

        /// <summary>A plane on three wheels, its fuselage and wing above them.</summary>
        private static readonly (double, bool, double?)[] OnWheels =
        {
            (-1.5, true, null), (-1.48, true, null), (-1.47, true, null),
            (-1.0, false, null), (-0.6, false, 20.0), (-0.4, false, 15.0),
        };

        /// <summary>A 5 t plane at 73 m/s in a steady glide this steep, close to the ground: its speed there and the speed into it.</summary>
        private static (double speed, double sink) Glide(double sink)
        {
            const double speed = 73.0;
            const double weight = 5.0 * Gravity;
            double steep = sink / speed;
            var fields = LandingModel.AtmosphericFields(
                dragForce: weight * steep, parachuteState: "none", weight: weight,
                vNow: speed, rhoNow: 1.225, rhoGround: 1.225,
                altitudes: new[] { 40.0, 20.0, 0.0 }, densities: new[] { 1.225, 1.225, 1.225 },
                liftForce: weight * Math.Sqrt(1 - steep * steep), verticalSpeed: -sink)!;
            return ((double)fields["projectedTouchdownSpeed"]!, (double)fields["touchdownSinkSpeed"]!);
        }

        [Fact]
        public void AShallowLandingOnWheelsIsWithinWhatTheySurvive()
        {
            var glide = Glide(2.0);

            Assert.Equal(73.0, glide.speed, 6);
            Assert.Equal(2.0, glide.sink, 6);
            Assert.True(glide.sink < LandingModel.TouchdownSinkLimit(OnWheels));
        }

        [Fact]
        public void ATwentyDegreeGlideIntoTheGroundIsNot()
        {
            var glide = Glide(73.0 * Math.Sin(20.0 * Math.PI / 180.0));

            Assert.Equal(24.97, glide.sink, 2);
            Assert.True(glide.sink > LandingModel.TouchdownSinkLimit(OnWheels));
        }

        [Fact]
        public void TheLimitIsTheWeakestPartTheWheelsHoldUp()
        {
            Assert.Equal(15.0, LandingModel.TouchdownSinkLimit(OnWheels));
        }

        [Fact]
        public void AWheelThatAnImpactDamagesLimitsItOnlyWhereItTouches()
        {
            var rover = new (double, bool, double?)[] { (-0.5, true, 13.0), (0.0, false, 20.0) };

            Assert.Equal(13.0, LandingModel.TouchdownSinkLimit(rover));
            Assert.Equal(20.0, LandingModel.TouchdownSinkLimit(
                rover.Append((-1.0, true, null)).ToArray()));
        }

        [Fact]
        public void ACraftThatMeetsTheGroundOnAnythingSolidIsNotOnItsWheels()
        {
            Assert.Null(LandingModel.TouchdownSinkLimit(OnWheels.Append((-1.5, false, 12.0)).ToArray()));
            Assert.Null(LandingModel.TouchdownSinkLimit(OnWheels.Where(p => !p.Item2).ToArray()));
            Assert.Null(LandingModel.TouchdownSinkLimit(Array.Empty<(double, bool, double?)>()));
        }

        [Fact]
        public void ACraftFallingOnItsDragSinksAtItsWholeSpeed()
        {
            var fields = LandingModel.AtmosphericFields(
                dragForce: 10, parachuteState: "none", weight: 12, vNow: 50, rhoNow: 0.4, rhoGround: 0.5,
                altitudes: new[] { 200.0, 100.0, 0.0 }, densities: new[] { 0.4, 0.45, 0.5 },
                liftForce: 0, verticalSpeed: -40)!;

            Assert.Equal(fields["projectedTouchdownSpeed"], fields["touchdownSinkSpeed"]);
        }

        [Fact]
        public void APoweredDescentGivesItsSinkApartFromItsSpeedOverTheGround()
        {
            Dictionary<string, object?> Powered(double upThrust) => LandingModel.PoweredFields(
                0, 0, upThrust, 0, 4.0, Gravity, -10, 30, 1.2,
                new[] { 100.0, 0.0 }, new[] { 1.2, 1.2 }, new List<OpeningCanopy>());

            Assert.Equal(10.0, (double)Powered(4.0 * Gravity)["touchdownSinkSpeed"]!, 3);
            Assert.Null(Powered(6.0 * Gravity)["touchdownSinkSpeed"]);
            Assert.False(Powered(0)!.ContainsKey("touchdownSinkSpeed"));
        }
    }
}
