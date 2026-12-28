using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class WarpCapTests
    {
        private static readonly double[] Rates = { 1, 5, 10, 50, 100, 1000, 10000, 100000 };
        private static readonly double[] Kerbin = { 0, 30000, 30000, 60000, 120000, 240000, 480000, 600000 };
        private static readonly double[] Mun = { 0, 5000, 5000, 10000, 25000, 50000, 100000, 200000 };

        private static WarpCap.Rules RulesFor(double[] limits, double altitude, double atmosphere = 0) => new WarpCap.Rules
        {
            TopIndex = 7,
            PhysicsIndex = 0,
            GeeThreshold = 0.1,
            LimitByCraftAltitude = true,
            FreePeriapsisAltitude = atmosphere,
            Rate = i => Rates[i],
            AltitudeLimit = i => limits[i],
            RungForAltitude = () =>
            {
                for (var i = 0; i < limits.Length; i++)
                {
                    if (limits[i] >= altitude)
                    {
                        return i > 0 ? i - 1 : 0;
                    }
                }

                return limits.Length - 1;
            },
            Ahead = _ => (altitude, altitude < atmosphere ? 1.0 : 0.0),
        };

        private static WarpCap.Craft Flying(double altitude, double pressure = 0) => new WarpCap.Craft
        {
            Altitude = altitude,
            StaticPressure = pressure,
            PeriapsisAltitude = altitude,
        };

        /* The altitude table answers 0 this low, and the game does not apply it to a craft that is down. */
        [Theory]
        [InlineData(67)]
        [InlineData(0)]
        public void A_craft_on_the_pad_or_in_the_sea_can_warp_to_the_top_rung(double altitude)
        {
            var craft = new WarpCap.Craft { LandedOrSplashed = true, Altitude = altitude, StaticPressure = 101 };

            Assert.Equal(7, WarpCap.HighWarp(craft, RulesFor(Kerbin, altitude, 70000)));
        }

        [Fact]
        public void A_craft_still_moving_over_the_surface_is_held_to_the_physics_rung()
        {
            var craft = new WarpCap.Craft { LandedOrSplashed = true, SurfaceSpeedSquared = 1 };

            Assert.Equal(0, WarpCap.HighWarp(craft, RulesFor(Kerbin, 67)));
        }

        [Fact]
        public void A_craft_at_5_km_in_air_is_held_to_the_physics_rung()
        {
            Assert.Equal(0, WarpCap.HighWarp(Flying(5000, pressure: 50), RulesFor(Kerbin, 5000, 70000)));
        }

        [Fact]
        public void A_craft_in_orbit_is_limited_by_its_altitude()
        {
            Assert.Equal(4, WarpCap.HighWarp(Flying(200000), RulesFor(Kerbin, 200000, 70000)));
        }

        [Fact]
        public void The_limits_are_those_of_the_body_the_craft_is_at()
        {
            Assert.Equal(6, WarpCap.HighWarp(Flying(150000), RulesFor(Mun, 150000)));
        }

        [Fact]
        public void Acceleration_holds_the_craft_to_the_physics_rung()
        {
            var craft = Flying(800000);
            craft.GeeForce = 0.5;

            Assert.Equal(0, WarpCap.HighWarp(craft, RulesFor(Kerbin, 800000)));
        }

        [Fact]
        public void A_kerbal_on_a_ladder_holds_warp_to_the_physics_rung()
        {
            var craft = new WarpCap.Craft { LandedOrSplashed = true, KerbalOnLadder = true };

            Assert.Equal(0, WarpCap.HighWarp(craft, RulesFor(Kerbin, 67)));
        }

        [Fact]
        public void A_change_of_sphere_of_influence_just_ahead_holds_warp_to_rung_3()
        {
            var craft = Flying(800000);
            craft.SecondsToTransition = 60;

            Assert.Equal(3, WarpCap.HighWarp(craft, RulesFor(Kerbin, 800000)));
        }

        [Fact]
        public void The_periapsis_setting_applies_no_altitude_limit_to_a_high_periapsis()
        {
            var rules = RulesFor(Kerbin, 200000, 70000);
            rules.LimitByCraftAltitude = false;

            Assert.Equal(7, WarpCap.HighWarp(Flying(200000), rules));
        }

        [Fact]
        public void A_step_that_would_end_below_the_surface_lowers_the_rung()
        {
            var rules = RulesFor(Mun, 300000);
            rules.Ahead = i => i > 5 ? (-10, 0) : (300000, 0);

            Assert.Equal(5, WarpCap.HighWarp(Flying(300000), rules));
        }
    }
}
