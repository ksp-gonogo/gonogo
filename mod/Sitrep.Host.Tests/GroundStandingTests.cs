using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Whether a craft is on the ground, told apart from whether a part of it is
    /// touching the ground in this frame.
    /// </summary>
    public class GroundStandingTests
    {
        private const double Minmus = 0.49;
        private const double Mun = 1.63;
        private const double Kerbin = 9.81;

        /// <summary>
        /// A probe's broken piece coming to rest on Minmus, as the game reported it:
        /// the time, whether the game called it landed, its lowest point's height,
        /// its vertical speed and its speed over the ground. It is thrown up at
        /// 1.4 m/s, comes down, and then rolls and bounces to a stop.
        /// </summary>
        private static readonly (double ut, bool landed, double height, double vertical, double speed)[] ComingToRest =
        {
            (86379.06, true, 0.000, 0.001, 0.001),
            (86380.10, true, 0.000, -0.001, 0.001),
            (86381.14, true, 0.000, 0.001, 0.001),
            (86382.18, false, 1.133, 1.405, 1.445),
            (86383.22, false, 2.412, 0.896, 0.958),
            (86384.26, false, 3.118, 0.388, 0.515),
            (86385.30, false, 3.197, -0.121, 0.360),
            (86386.34, false, 2.869, -0.630, 0.715),
            (86387.38, false, 1.828, -1.138, 1.188),
            (86388.42, false, 0.461, -1.647, 1.681),
            (86389.46, false, 0.420, 0.408, 0.998),
            (86390.50, false, 0.587, -0.100, 0.916),
            (86391.54, false, 0.211, -0.609, 1.096),
            (86392.58, true, 0.009, 0.215, 0.891),
            (86393.62, false, 0.246, 0.291, 1.187),
            (86394.66, false, 0.351, -0.218, 1.171),
            (86395.70, false, 0.048, 0.422, 0.854),
            (86396.74, false, 0.317, -0.086, 0.748),
            (86397.78, true, 0.001, 0.133, 0.690),
            (86398.82, false, 0.194, 0.173, 0.705),
            (86399.86, false, 0.142, -0.336, 0.762),
            (86400.90, false, 0.022, -0.071, 0.643),
            (86401.94, false, 0.204, 0.074, 0.645),
            (86402.98, false, 0.034, -0.435, 0.774),
            (86404.02, true, 0.002, 0.003, 0.602),
            (86405.06, false, 0.115, 0.095, 0.618),
            (86406.10, false, 0.033, -0.414, 0.737),
            (86407.14, true, 0.004, 0.029, 0.557),
            (86408.18, true, 0.021, 0.198, 0.631),
            (86409.22, false, 0.043, -0.310, 0.675),
            (86410.26, true, 0.003, -0.061, 0.566),
            (86411.30, true, 0.001, 0.005, 0.532),
            (86412.34, false, 0.115, -0.045, 0.523),
            (86413.38, true, 0.010, -0.018, 0.504),
            (86414.42, true, 0.001, -0.021, 0.492),
            (86415.46, true, 0.001, 0.299, 0.565),
            (86416.50, false, 0.080, -0.209, 0.523),
            (86417.54, true, 0.000, 0.063, 0.461),
            (86418.58, true, 0.001, -0.015, 0.453),
            (86419.62, true, 0.000, 0.305, 0.541),
            (86420.76, false, 0.052, -0.250, 0.515),
            (86421.80, true, 0.001, -0.061, 0.435),
            (86422.84, true, 0.000, -0.015, 0.426),
            (86423.88, true, 0.001, 0.063, 0.418),
            (86424.92, true, 0.014, -0.043, 0.412),
            (86425.96, true, 0.000, 0.037, 0.387),
            (86427.00, true, 0.002, -0.032, 0.388),
            (86428.04, true, 0.000, 0.050, 0.381),
            (86429.08, true, 0.000, -0.049, 0.377),
            (86430.12, true, 0.001, -0.005, 0.433),
            (86431.16, true, 0.000, -0.045, 0.345),
            (86432.20, true, 0.000, 0.058, 0.338),
            (86433.24, true, 0.000, 0.014, 0.337),
            (86434.28, true, 0.000, -0.001, 0.332),
            (86435.32, true, 0.000, 0.144, 0.388),
            (86436.36, true, 0.000, -0.125, 0.384),
            (86437.40, true, 0.000, 0.009, 0.307),
            (86438.44, true, 0.000, 0.016, 0.303),
            (86439.48, true, 0.000, 0.026, 0.297),
            (86440.52, true, 0.000, 0.045, 0.293),
            (86441.56, true, 0.000, 0.196, 0.342),
            (86442.60, true, 0.000, -0.003, 0.335),
            (86443.64, true, 0.000, -0.001, 0.273),
            (86444.68, true, 0.000, 0.014, 0.268),
            (86445.72, true, 0.000, -0.028, 0.267),
            (86446.76, true, 0.000, -0.019, 0.265),
            (86447.80, true, 0.000, 0.026, 0.261),
            (86448.84, true, 0.000, 0.199, 0.317),
            (86449.88, true, 0.000, -0.021, 0.299),
            (86450.92, true, 0.000, -0.190, 0.314),
            (86451.96, true, 0.000, -0.006, 0.243),
            (86453.00, true, 0.000, 0.051, 0.236),
            (86454.04, true, 0.000, -0.008, 0.235),
            (86455.08, true, 0.000, 0.050, 0.232),
            (86456.12, true, 0.000, 0.004, 0.231),
            (86457.16, true, 0.000, 0.119, 0.253),
            (86458.20, true, 0.000, -0.011, 0.264),
            (86459.24, true, 0.000, -0.117, 0.270),
            (86460.28, true, 0.000, -0.001, 0.004),
            (86461.32, true, 0.000, 0.000, 0.001),
            (86462.36, true, 0.000, -0.001, 0.003),
        };

        private static List<(double ut, bool onGround)> Changes()
        {
            var standing = new GroundStanding();
            var changes = new List<(double ut, bool onGround)>();
            foreach (var at in ComingToRest)
            {
                var onGround = standing.Read(
                    at.landed ? Situation.Landed : Situation.SubOrbital,
                    () => new GroundStanding.Flight(at.height, at.vertical, at.speed, Minmus, driven: false));
                if (changes.Count == 0 || changes[changes.Count - 1].onGround != onGround)
                {
                    changes.Add((at.ut, onGround));
                }
            }
            return changes;
        }

        [Fact]
        public void TheGameChangesItsMindAboutThePieceMoreThanADozenTimes()
        {
            var said = ComingToRest.Select(at => at.landed).ToList();
            Assert.True(said.Zip(said.Skip(1), (a, b) => a != b).Count(changed => changed) > 12);
        }

        [Fact]
        public void APieceRollingToAStopIsOnTheGroundFromItsFirstTouchAfterTheRealHop()
        {
            Assert.Equal(new[] { (86379.06, true), (86382.18, false), (86392.58, true) }, Changes());
        }

        private static GroundStanding Landed()
        {
            var standing = new GroundStanding();
            Assert.True(standing.Read(Situation.Landed, () => null));
            return standing;
        }

        private static bool After(GroundStanding standing, double height, double vertical, double speed, double gravity, bool driven = false, Situation said = Situation.SubOrbital) =>
            standing.Read(said, () => new GroundStanding.Flight(height, vertical, speed, gravity, driven));

        [Fact]
        public void ALanderComingDownIsNotOnTheGroundUntilItTouches()
        {
            var standing = new GroundStanding();
            Assert.False(After(standing, 0.05, -0.4, 0.4, Mun));
            Assert.True(standing.Read(Situation.Landed, () => null));
        }

        [Fact]
        public void AnEngineLiftingTheCraftTakesItOffTheGroundAtOnce()
        {
            Assert.False(After(Landed(), 0.01, 0.05, 0.05, Mun, driven: true));
        }

        [Theory]
        [InlineData(0.0, 1.4, 1.4, Minmus)] // it will rise 2 m
        [InlineData(0.0, 1.45, 1.45, Mun)] // it will rise 0.64 m
        [InlineData(0.6, 0.0, 0.3, Minmus)] // the top of a hop, or the edge of a drop
        public void AHopThatClearsTheGroundIsAHop(double height, double vertical, double speed, double gravity)
        {
            Assert.False(After(Landed(), height, vertical, speed, gravity));
        }

        [Theory]
        [InlineData(0.1, 0.2, 12.0, Mun)] // a rover over a crest
        [InlineData(0.1, 1.8, 1.9, Kerbin)] // a lander thrown back up
        public void ACraftMovingFasterThanAWalkIsReadAsTheGameReadsIt(double height, double vertical, double speed, double gravity)
        {
            Assert.False(After(Landed(), height, vertical, speed, gravity));
        }

        [Fact]
        public void ACraftThatHasLeftTheGroundStaysOffItUntilItTouchesAgain()
        {
            var standing = Landed();
            Assert.False(After(standing, 0.0, 1.4, 1.4, Minmus));
            Assert.False(After(standing, 0.2, -0.3, 0.3, Minmus));
            Assert.True(standing.Read(Situation.Landed, () => null));
        }

        [Theory]
        [InlineData(Situation.Splashed)]
        [InlineData(Situation.PreLaunch)]
        public void AFloatingCraftAndOneOnThePadAreReadAsTheGameReadsThem(Situation said)
        {
            var standing = Landed();
            Assert.True(standing.Read(said, () => null));
            Assert.False(After(standing, 0.01, 0.01, 0.01, Kerbin, said: Situation.Flying));
        }

        [Fact]
        public void ACraftWhoseHeightIsNotKnownIsReadAsTheGameReadsIt()
        {
            Assert.False(Landed().Read(Situation.SubOrbital, () => null));
        }

        [Fact]
        public void AReadingThatIsNotANumberDoesNotHoldACraftDown()
        {
            Assert.False(After(Landed(), double.NaN, 0.0, 0.0, Minmus));
            Assert.False(After(Landed(), 0.1, double.NaN, 0.0, Minmus));
            Assert.False(After(Landed(), 0.1, 0.1, 0.1, 0.0));
        }
    }
}
