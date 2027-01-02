using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    /// <summary>
    /// How far a craft a centre has lost can be from where it is reckoned, worked
    /// by hand: a craft that burns flat out covers a t² / 2, and once its delta-v
    /// D is spent at a it coasts on, D t - D² / (2a), in a frame falling with it.
    /// </summary>
    public class PositionUncertaintyTests
    {
        private const double KerbinMu = 3.5316e12;
        private const string Probe = "vessel:probe";
        private const string Home = "ground:home";

        /// <summary>A circular orbit 100 000 km out: a minute is 0.0001 rad of it, so gravity adds nothing a test can see.</summary>
        private static readonly OrbitElements FarOrbit = new OrbitElements(1e8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

        /// <summary>A circular orbit 100 km above Kerbin: n = sqrt(μ / a³) = 3.2088e-3 rad/s, one turn in 1958.1 s.</summary>
        private static readonly OrbitElements LowOrbit = new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

        private static CraftState Orbiting(OrbitElements orbit, CraftCapability? capability, double capturedUt = 1000.0, double? validUntilUt = null) =>
            CraftState.Orbiting(Probe, capturedUt, 1, orbit, null, validUntilUt, true, new Dictionary<string, CraftLink>()).WithCapability(capability);

        private static CraftCapability Can(double? deltaV, double? acceleration, double? airspeed = null, bool driven = false, bool? thrusting = null) =>
            new CraftCapability(deltaV, acceleration, airspeed, driven, thrusting);

        [Fact]
        public void ACraftPushingTenMetresPerSecondSquaredIsWithinEighteenKilometresAMinuteLater()
        {
            // 2000 m/s at 10 m/s² lasts 200 s, so a minute in it is still burning: 10 × 60² / 2 = 18 000 m.
            var craft = Orbiting(FarOrbit, Can(2000.0, 10.0));

            Assert.Equal(18_000.0, PositionUncertainty.Bound(craft, 1000.0, 1060.0)!.Value, 1);
        }

        [Fact]
        public void ACraftThatSpendsItsDeltaVInsideTheGapCoastsOnAtWhatItGained()
        {
            // 300 m/s at 10 m/s² is spent in 30 s: 300 × 60 - 300² / 20 = 18 000 - 4 500 = 13 500 m.
            var craft = Orbiting(FarOrbit, Can(300.0, 10.0));

            Assert.Equal(13_500.0, PositionUncertainty.Bound(craft, 1000.0, 1060.0)!.Value, 1);
        }

        [Fact]
        public void ACoastingCraftIsBoundedFromTheInstantItWasLastKnownInContactOrNot()
        {
            var craft = Orbiting(FarOrbit, Can(50.0, null));

            Assert.Equal(0.0, new CraftFix(craft, false, 1000.0).UncertaintyMAt(1000.0));
            Assert.Equal(5_000.0, new CraftFix(craft, true, 1000.0).UncertaintyMAt(1100.0)!.Value, 1);
            // Its acceleration was not read, so its 50 m/s is taken as spent at once: 50 × 100 = 5 000 m.
            Assert.Equal(5_000.0, new CraftFix(craft, false, 1000.0).UncertaintyMAt(1100.0)!.Value, 1);
        }

        [Fact]
        public void ACraftWithNoDeltaVStaysOnItsOrbitForADay()
        {
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, 0.0)), 1000.0, 1000.0 + 86_400.0));
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, null)), 1000.0, 1000.0 + 86_400.0));
        }

        [Fact]
        public void ACraftReadFromItsPartsAsHavingNothingToPushWithIsBoundedByCoastingAlone()
        {
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, null)), 1000.0, 1060.0));
            Assert.Equal(2.0 * 100.0 * 60.0, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, null, 100.0)), 1000.0, 1060.0)!.Value, 1);
        }

        [Fact]
        public void ACraftLastHeardCoastingIsBoundedByCoastingAloneHoweverMuchItCarries()
        {
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(2000.0, 10.0, thrusting: false)), 1000.0, 1000.0 + 86_400.0));
        }

        [Fact]
        public void ACraftNeverLoadedIsOnRailsSoItsDeltaVNeedNotBeKnownToBoundIt()
        {
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(FarOrbit, Can(null, null, thrusting: false)), 1000.0, 1060.0));
        }

        [Fact]
        public void ACraftLastHeardUnderThrustIsBoundedFlatOut()
        {
            Assert.Equal(18_000.0, PositionUncertainty.Bound(Orbiting(FarOrbit, Can(2000.0, 10.0, thrusting: true)), 1000.0, 1060.0)!.Value, 1);
        }

        [Fact]
        public void ACraftWhoseThrustWasNotReadKeepsTheFlatOutBound()
        {
            Assert.Equal(18_000.0, PositionUncertainty.Bound(Orbiting(FarOrbit, Can(2000.0, 10.0, thrusting: null)), 1000.0, 1060.0)!.Value, 1);
            Assert.Null(PositionUncertainty.Bound(Orbiting(FarOrbit, Can(null, 10.0, thrusting: null)), 1000.0, 1060.0));
        }

        [Fact]
        public void ACraftLastHeardCoastingStillDriftsOnTheGroundWithWheels()
        {
            var landed = CraftState.Landed(Probe, 1000.0, 1, new RotatingGroundStation(new Vector3d(1.0, 0.0, 0.0), 0.0, 21_549.425, 600_000.0, 0.0, new Vector3d(0.0, 0.0, 1.0)), new Dictionary<string, CraftLink>())
                .WithCapability(Can(0.0, null, driven: true, thrusting: false));

            Assert.Null(PositionUncertainty.Bound(landed, 1000.0, 1060.0));
        }

        [Fact]
        public void ACraftWithEnginesAndPropellantThatWasNeverLoadedIsNotAnsweredAsStill()
        {
            Assert.Null(PositionUncertainty.Bound(Orbiting(FarOrbit, null), 1000.0, 1060.0));
        }

        [Fact]
        public void ACraftWhoseDeltaVWasNeverReadIsUnknownRatherThanStill()
        {
            Assert.Null(PositionUncertainty.Bound(Orbiting(FarOrbit, null), 1000.0, 1060.0));
            Assert.Null(PositionUncertainty.Bound(Orbiting(FarOrbit, Can(null, 10.0)), 1000.0, 1060.0));
        }

        [Fact]
        public void OverManyTurnsALowOrbitDriftsUpToTheCircularCeilingTimesItsDeltaVTimesTheGap()
        {
            /*
             * Ten turns of a 100 km orbit is 19 581 s. 5 m/s spent at once is
             * 5 × 19 581 = 97 906 m in free fall, and the gravity gradient has
             * long since reached its ceiling of 3.9541: 387 130 m.
             */
            var turn = 2.0 * Math.PI / Math.Sqrt(KerbinMu / Math.Pow(700_000.0, 3));
            Assert.Equal(1958.1, turn, 1);
            var craft = Orbiting(LowOrbit, Can(5.0, null));

            var bound = PositionUncertainty.Bound(craft, 1000.0, 1000.0 + 10 * turn)!.Value;

            Assert.Equal(3.9541 * 5.0 * 10 * turn, bound, 387_130.0 * 1e-4);
        }

        [Fact]
        public void GravityAddsNothingAtFirstAndGrowsThroughTheFirstTurn()
        {
            Assert.Equal(1.0, PositionUncertainty.CircularGravityAt(0.0)!.Value);
            Assert.Equal(1.0, PositionUncertainty.CircularGravityAt(0.001)!.Value, 5);
            // A sixth of a turn: the largest singular value of M(π/3) / (π/3) is 1.37.
            Assert.Equal(1.37, PositionUncertainty.CircularGravityAt(Math.PI / 3)!.Value, 2);
            Assert.Equal(3.9541, PositionUncertainty.CircularGravityAt(2.0 * Math.PI)!.Value, 4);
            Assert.Equal(3.9541, PositionUncertainty.CircularGravityAt(100.0)!.Value, 4);
        }

        [Fact]
        public void AnEccentricOrbitScalesTheGravityPartByItsPeriapsisSpeedRatio()
        {
            // e = 0.5 drifts (1 + 0.5) / (1 - 0.5) = 3 times as fast near periapsis: 1 + (3.9541 - 1) × 3 = 9.8623.
            var eccentric = new OrbitElements(1_000_000.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

            Assert.Equal(9.8623, PositionUncertainty.Gravity(eccentric, 1e6)!.Value, 3);
            Assert.Equal(1.0, PositionUncertainty.Gravity(eccentric, 0.0)!.Value);
        }

        [Fact]
        public void AParabolicOrbitHasNoBound()
        {
            var parabolic = new OrbitElements(1e9, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

            Assert.Null(PositionUncertainty.Bound(Orbiting(parabolic, Can(10.0, 1.0)), 1000.0, 1060.0));
            Assert.Equal(0.0, PositionUncertainty.Bound(Orbiting(parabolic, Can(0.0, 0.0)), 1000.0, 1060.0));
        }

        [Theory]
        [InlineData(4e6)]
        [InlineData(1e300)]
        [InlineData(double.PositiveInfinity)]
        public void AnyNumberOfTurnsStaysAtTheCircularCeiling(double radians)
        {
            Assert.Equal(3.9541, PositionUncertainty.CircularGravityAt(radians)!.Value, 4);
        }

        [Fact]
        public void AMotionThatIsNotANumberHasNoBound()
        {
            Assert.Null(PositionUncertainty.CircularGravityAt(double.NaN));
            foreach (var orbit in new[]
            {
                new OrbitElements(double.NaN, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu),
                new OrbitElements(700_000.0, double.NaN, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu),
                new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, double.NaN),
                new OrbitElements(double.PositiveInfinity, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu),
            })
            {
                Assert.Null(PositionUncertainty.Gravity(orbit, 60.0));
                Assert.Null(PositionUncertainty.Bound(Orbiting(orbit, Can(10.0, 1.0)), 1000.0, 1060.0));
            }
            Assert.Null(PositionUncertainty.Gravity(LowOrbit, double.NaN));
            Assert.Null(PositionUncertainty.Bound(Orbiting(LowOrbit, Can(double.NaN, 1.0)), 1000.0, 1060.0));
        }

        [Fact]
        public void ACraftFallingAlmostStraightDownIsBoundedHoweverFastItWouldTurnAtPeriapsis()
        {
            /*
             * 210 km from the Mun's centre, falling at 300 m/s with 1 m/s sideways:
             * a = 1 / (2/r - v²/μ) = 122 818 m and e = 1 - 2.7562e-6, so periapsis is
             * 0.3385 m from the centre and the craft would turn 1.8e6 rad/s there.
             * A 20 minute gap is 2.2e9 rad, and gravity is at its ceiling:
             * 1 + 2.9541 × (1 + e) / (1 - e).
             */
            const double munMu = 6.5138398e10;
            var sma = 1.0 / (2.0 / 210_000.0 - 90_001.0 / munMu);
            var ecc = Math.Sqrt(1.0 - 210_000.0 * 210_000.0 / (munMu * sma));
            Assert.Equal(2.7562e-6, 1.0 - ecc, 9);
            var plunge = new OrbitElements(sma, ecc, 0.0, 0.0, 0.0, 0.0, 0.0, munMu);

            var gravity = PositionUncertainty.Gravity(plunge, 1200.0)!.Value;

            Assert.Equal(2.9541 * (1.0 + ecc) / (1.0 - ecc), gravity, gravity * 1e-4);
            Assert.Equal(gravity * 10.0 * 1200.0, PositionUncertainty.Bound(Orbiting(plunge, Can(10.0, null)), 1000.0, 2200.0)!.Value, gravity);
        }

        private const double MunMu = 6.5138398e10;
        private const double MunRadius = 200_000.0;

        /// <summary>10 km above the Mun at 1000 s, falling at 300 m/s with 1 m/s sideways, so it meets the ground about half a minute later.</summary>
        private static OrbitElements FallingOntoTheMun()
        {
            const double height = 210_000.0;
            var sma = 1.0 / (2.0 / height - 90_001.0 / MunMu);
            var ecc = Math.Sqrt(1.0 - height * height / (MunMu * sma));
            var anomaly = 2.0 * Math.PI - Math.Acos((1.0 - height / sma) / ecc);
            return new OrbitElements(sma, ecc, 0.0, 0.0, 0.0, anomaly - ecc * Math.Sin(anomaly), 1000.0, MunMu);
        }

        [Theory]
        [InlineData(5.0)]
        [InlineData(20.0)]
        [InlineData(300.0)]
        [InlineData(1200.0)]
        public void ACraftFallingOntoTheMunIsNeverOutsideABoundTheGroundLimits(double gap)
        {
            // 800 m/s at 10 m/s²: enough to stop, to climb away or to leave sideways, whichever way it points.
            var craft = Orbiting(FallingOntoTheMun(), Can(800.0, 10.0));
            var target = PropagationTarget.Vessel(Probe, 1, FallingOntoTheMun());
            var bound = PositionUncertainty.Bound(craft, 1000.0, 1000.0 + gap, MunRadius)!.Value;
            var reckoned = PlacePrediction.PlaceAt(Orbiting(FallingOntoTheMun(), Can(800.0, 10.0, thrusting: false)), 1000.0 + gap, MunRadius)!.Value.Place.Position;
            var start = new KeplerProvider().Solve(target, 1000.0);
            Assert.Equal(210_000.0, start.Position.Magnitude(), 0);

            for (var i = 0; i < 24; i++)
            {
                var angle = 2.0 * Math.PI * i / 24;
                var push = new Vector3d(Math.Cos(angle), Math.Sin(angle), 0.0) * 10.0;
                var at = start.Position;
                var velocity = start.Velocity;
                const double step = 0.01;
                for (var n = 0; n < (int)Math.Round(gap / step) && at.Magnitude() >= MunRadius; n++)
                {
                    var burn = n * step < 80.0 ? push : push * 0.0;
                    Vector3d Pull(Vector3d from) => from * (-MunMu / Math.Pow(from.Magnitude(), 3.0)) + burn;
                    var middle = velocity + Pull(at) * (step / 2.0);
                    at = at + middle * step;
                    velocity = middle + Pull(at) * (step / 2.0);
                }
                Assert.True((at - reckoned).Magnitude() <= bound, "pushed at " + angle + " rad: " + (at - reckoned).Magnitude() + " m away, bound " + bound);
            }

            // Never more than falling to the ground and the whole of its delta-v could carry it, and where its path has gone.
            Assert.True(bound <= (reckoned - start.Position).Magnitude() + 1200.0 * gap, bound + " m");
        }

        [Fact]
        public void BeforeItsPathMeetsTheGroundAFallingCraftIsBoundedByItsPush()
        {
            // 10 × 20² / 2 = 2 000 m, which 20 s of the Mun's pull at its surface, w = 4.04e-3 rad/s, grows by a thousandth.
            var craft = Orbiting(FallingOntoTheMun(), Can(800.0, 10.0));

            Assert.InRange(PositionUncertainty.Bound(craft, 1000.0, 1020.0, MunRadius)!.Value, 2_000.0, 2_010.0);
        }

        [Fact]
        public void ACraftLastHeardBurningOnTheWayDownIsBoundedByTheErrorOfItsBurn()
        {
            var thrust = new ThrustAcceleration(-3.0, 0.0, 0.0);
            var craft = Orbiting(FallingOntoTheMun(), new CraftCapability(800.0, 3.0, null, false, true, thrust));

            // √2 × a tenth of 3 × 20² / 2 = 84.9 m.
            Assert.InRange(PositionUncertainty.Bound(craft, 1000.0, 1020.0, MunRadius)!.Value, 84.8, 85.2);
            Assert.InRange(PositionUncertainty.Bound(craft, 1000.0, 2200.0, MunRadius)!.Value, 1_000.0, 1_500_000.0);
            // Its path ends where it meets the ground, never inside the Mun or out of its far side.
            Assert.InRange(PlacePrediction.PlaceAt(craft, 2200.0, MunRadius)!.Value.Place.Position.Magnitude(), MunRadius - 400.0, MunRadius);
        }

        [Fact]
        public void ACraftFallingStraightDownHasNoBoundWhereTheGroundIsNotKnown()
        {
            var straight = new OrbitElements(105_000.0, 1.0, 0.0, 0.0, 0.0, Math.PI, 1000.0, MunMu);

            Assert.Null(PositionUncertainty.Bound(Orbiting(straight, Can(10.0, 1.0)), 1000.0, 1060.0));
        }

        [Fact]
        public void TheKnowledgeBoardLimitsAFallingCraftByTheBodyItFallsOnto()
        {
            var hearing = new CentreHearing(new Telling());
            hearing.Restore(new HeardSnapshot(new[]
            {
                new HeardAtCentre(Home, new[] { Orbiting(FallingOntoTheMun(), Can(800.0, 10.0)) }, new Dictionary<string, bool>()),
            }));
            hearing.Listen(new[] { Home }, new[] { "probe" });
            var board = new CraftKnowledgeBoard();
            var read = new CraftKnowledgeSample[1];

            board.Note(new[] { Home }, hearing, 1020.0, null, null, index => index == 1 ? MunRadius : 0.0);
            Assert.Equal(1, board.ReadCentre(Home, 1020.0, read, out _));

            Assert.InRange(read[0].UncertaintyM!.Value, 2_000.0, 2_010.0);
        }

        [Fact]
        public void TheGroundDoesNotWidenTheBoundOfACraftThatNeverComesNearIt()
        {
            var craft = Orbiting(LowOrbit, Can(2000.0, 10.0));

            foreach (var ut in new[] { 1060.0, 1600.0, 4000.0 })
            {
                Assert.True(PositionUncertainty.Bound(craft, 1000.0, ut, 600_000.0) <= PositionUncertainty.Bound(craft, 1000.0, ut));
            }
        }

        /// <summary>The gravity factor of a circular reading at the craft's own radius after the gap, as the airborne bound applies it.</summary>
        private static double LowOrbitGravity(double elapsed) =>
            PositionUncertainty.CircularGravityAt(Math.Sqrt(KerbinMu / Math.Pow(700_000.0, 3.0)) * elapsed)!.Value;

        /// <summary>What gravity pulls a craft at the low orbit's radius with, in m/s², which is what the airborne bound limits the air by.</summary>
        private const double LowOrbitPull = KerbinMu / (700_000.0 * 700_000.0);

        [Fact]
        public void InAnAtmosphereTheAirCanOnlyStopTheCraftAndWheelsMakeItUnknown()
        {
            // No delta-v, 100 m/s through the air, 50 m/s² of air for 30 s, limited by the 100 m/s plus what gravity gives a path with no drag over the gap.
            var expected = LowOrbitGravity(30.0) * PositionUncertainty.FreeFall(100.0 + LowOrbitPull * 30.0, 50.0, 30.0);
            Assert.Equal(expected, PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, 0.0, airspeed: 100.0, thrusting: false)), 1000.0, 1030.0)!.Value, 6);
            Assert.Null(PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, 0.0, airspeed: 100.0, driven: true, thrusting: false)), 1000.0, 1030.0));
        }

        [Fact]
        public void AClimbingCraftIsWithinMetresAfterASecondNotAKilometre()
        {
            // 30 m/s² of engine and 50 m/s² of air for 1 s: 15 + 25 = 40 m, where twice the airspeed through the gap gave 1 200 m.
            var climbing = Orbiting(LowOrbit, new CraftCapability(2000.0, 30.0, 600.0, false, true, new ThrustAcceleration(30.0, 0.0, 0.0)));

            var radius = PositionUncertainty.Bound(climbing, 1000.0, 1001.0)!.Value;

            Assert.Equal(LowOrbitGravity(1.0) * (15.0 + PositionUncertainty.AirDeviation(600.0, LowOrbitPull, 1.0)), radius, 6);
            Assert.True(radius < 1_200.0);
        }

        [Fact]
        public void ACraftTenSecondsOldInTheAirGrowsAsTheSquareOfTheGapNotTheGap()
        {
            // 200 m/s with the 50 m/s² floor of air. The engine can move it 30 × 10² / 2 = 1 500 m; the air by the speed there is to take away, 200 m/s and what gravity gives a path with no drag over the gap.
            var climbing = Orbiting(LowOrbit, new CraftCapability(2000.0, 30.0, 200.0, false, true, new ThrustAcceleration(30.0, 0.0, 0.0)));

            Assert.Equal(LowOrbitGravity(10.0) * (1_500.0 + PositionUncertainty.AirDeviation(200.0, LowOrbitPull, 10.0)), PositionUncertainty.Bound(climbing, 1000.0, 1010.0)!.Value, 6);
        }

        [Fact]
        public void AFastLowCraftTenSecondsOldIsInsideTheBoundWhenAnythingAsDraggyAsACapsuleSlowsIt()
        {
            // 600 m/s at 2 km with a craft that falls at 100 m/s at sea level: drag is v² g / 100² of air density 0.7 of sea level.
            const double v0 = 600.0;
            var k = 9.80665 * 0.7 / (100.0 * 100.0);
            var travelled = Math.Log(1.0 + k * v0 * 10.0) / k;
            var deviation = v0 * 10.0 - travelled;

            var radius = PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, 0.0, airspeed: v0, thrusting: false)), 1000.0, 1010.0)!.Value;

            Assert.True(deviation < radius, $"deviation {deviation:F0} m is outside the bound {radius:F0} m");
            Assert.True(radius < 2.0 * v0 * 10.0, "it is tighter than twice the airspeed through the gap");
        }

        [Fact]
        public void ACraftThatOpensAParachuteInTheGapEndsInsideTheBoundAfterASecond()
        {
            // 100 m/s, a canopy that decelerates it at 30 m/s² for the second: 15 m off the coast path, inside 25 m.
            var radius = PositionUncertainty.Bound(Orbiting(LowOrbit, Can(0.0, 0.0, airspeed: 100.0, thrusting: false)), 1000.0, 1001.0)!.Value;

            Assert.True(0.5 * 30.0 * 1.0 < radius);
        }

        [Fact]
        public void OnTheGroundOnlyItsOwnPushMovesItAndWheelsMakeItUnknown()
        {
            var surface = new RotatingGroundStation(new Vector3d(1.0, 0.0, 0.0), 0.0, 21_549.425, 600_000.0, 0.0, new Vector3d(0.0, 0.0, 1.0));
            var landed = CraftState.Landed(Probe, 1000.0, 1, surface, new Dictionary<string, CraftLink>());

            // 100 m/s at 5 m/s² is still burning after 10 s: 5 × 10² / 2 = 250 m.
            Assert.Equal(250.0, PositionUncertainty.Bound(landed.WithCapability(Can(100.0, 5.0)), 1000.0, 1010.0)!.Value, 6);
            Assert.Null(PositionUncertainty.Bound(landed.WithCapability(Can(0.0, 0.0, driven: true)), 1000.0, 1010.0));
            // On the pad with no airspeed yet, and still on the ground with some, the bound is the same push and no air.
            Assert.Equal(250.0, PositionUncertainty.Bound(landed.WithCapability(Can(100.0, 5.0, airspeed: 0.0)), 1000.0, 1010.0)!.Value, 6);
        }

        [Fact]
        public void PastTheInstantItsOrbitCanBeTrustedTheCraftIsUnknown()
        {
            var craft = Orbiting(FarOrbit, Can(0.0, 0.0), validUntilUt: 2000.0);

            Assert.Equal(0.0, PositionUncertainty.Bound(craft, 1000.0, 2000.0));
            Assert.Null(PositionUncertainty.Bound(craft, 1000.0, 2000.5));
        }

        [Fact]
        public void AnAsteroidOnlyEverSeenHasNoEngines()
        {
            var asteroid = CraftState.WithoutARadio(Probe, 1000.0, new Dictionary<string, object?> { ["vesselType"] = (int)VesselType.SpaceObject });
            var debris = CraftState.WithoutARadio(Probe, 1000.0, new Dictionary<string, object?> { ["vesselType"] = (int)VesselType.Debris });

            Assert.Equal(0.0, PositionUncertainty.Bound(asteroid, 1000.0, 90_000.0));
            Assert.Null(PositionUncertainty.Bound(debris, 1000.0, 90_000.0));
        }

        [Fact]
        public void WhatACraftCouldDoIsHeardAndNeverSeen()
        {
            var heard = Orbiting(FarOrbit, Can(300.0, 10.0));
            var place = CraftState.Orbiting(Probe, 1500.0, 1, LowOrbit, null, null, true, new Dictionary<string, CraftLink>()).WithCapability(Can(9.0, 9.0));
            var seen = CraftSighting.Of(Probe, 1500.0, null, place.PlaceOnly());

            var known = CraftSighting.Known(heard, seen)!;

            Assert.Equal(1500.0, known.CapturedUt);
            Assert.Equal(300.0, known.Capability!.DeltaVMs);
            Assert.Null(place.PlaceOnly().Capability);
        }

        [Fact]
        public void EveryReadingAgainOfAStateKeepsWhatTheCraftCouldDo()
        {
            var state = Orbiting(FarOrbit, Can(300.0, 10.0));

            Assert.Equal(300.0, state.ReadAgain(1100.0, null, true, state.Links).Capability!.DeltaVMs);
            Assert.Equal(300.0, state.Unsettled().Capability!.DeltaVMs);
            Assert.Equal(300.0, state.Named("Probe").Listed(null).Capability!.DeltaVMs);
            Assert.Equal(300.0, state.AsCentre(null).WithRetarget(null).Capability!.DeltaVMs);
        }

        [Fact]
        public void WhatACraftCouldDoSurvivesTheSave()
        {
            var state = Orbiting(FarOrbit, Can(300.0, 10.0, airspeed: 42.0, driven: true));
            var bare = Orbiting(FarOrbit, Can(null, null));
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre(Home, new[] { state, bare.WithCapability(null) }, new Dictionary<string, bool>()),
            }));

            var states = HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States;

            var back = states[0].Capability!;
            Assert.Equal(300.0, back.DeltaVMs);
            Assert.Equal(10.0, back.MaxAccelerationMs2);
            Assert.Equal(42.0, back.AirspeedMs);
            Assert.True(back.DrivenWithoutPropellant);
            Assert.Null(states[1].Capability);
        }

        [Fact]
        public void ACentreThatHasLostACraftBoundsItFromTheLastInstantItKnewIt()
        {
            var hearing = new CentreHearing(new Telling());
            hearing.Restore(new HeardSnapshot(new[]
            {
                new HeardAtCentre(Home, new[] { Orbiting(FarOrbit, Can(2000.0, 10.0)) }, new Dictionary<string, bool> { [Probe] = false }),
            }));
            hearing.Listen(new[] { Home }, new[] { "probe" });

            var fix = hearing.FixAt(Home, Probe)!;

            Assert.False(fix.InContact);
            Assert.Equal(1000.0, fix.LastKnownUt);
            Assert.Equal(18_000.0, fix.UncertaintyMAt(1060.0)!.Value, 1);
            Assert.Null(hearing.FixAt(Home, "vessel:unheard"));
        }

        [Fact]
        public void SilenceOnALiveLinkFromACraftHoldingItsCourseIsWordItHasNotMoved()
        {
            var host = new Telling();
            var hearing = new CentreHearing(host);
            hearing.Listen(new[] { Home }, new[] { "probe" });
            var reached = new Dictionary<string, double> { [Home] = 1500.0 };

            host.State!(Orbiting(FarOrbit, Can(2000.0, 10.0)));
            host.Reach!(new CraftReach(Probe, 1500.0, reached));
            Assert.True(hearing.FixAt(Home, Probe)!.InContact);
            Assert.Equal(1500.0, hearing.FixAt(Home, Probe)!.LastKnownUt);
            Assert.True(hearing.FixAt(Home, Probe)!.UncertaintyMAt(1560.0) > 0.0);

            host.Reach!(new CraftReach(Probe, 1600.0, reached));
            var fix = hearing.FixAt(Home, Probe)!;
            Assert.False(fix.InContact);
            Assert.Equal(1500.0, fix.LastKnownUt);
            Assert.Equal(18_000.0, fix.UncertaintyMAt(1560.0)!.Value, 1);

            // Read mid-burn, it is read again only so often, so the link's silence says nothing of where it went.
            host.State!(Orbiting(FarOrbit, Can(2000.0, 10.0), capturedUt: 1100.0).Unsettled());
            Assert.Equal(1100.0, hearing.FixAt(Home, Probe)!.LastKnownUt);
        }

        [Fact]
        public void ACraftInContactIsBoundedFromTheCraftSideInstantOfItsNewestWord()
        {
            var host = new Telling();
            var hearing = new CentreHearing(host);
            hearing.Listen(new[] { Home }, new[] { "probe" });
            host.State!(Orbiting(FarOrbit, Can(2000.0, 10.0)));
            host.Reach!(new CraftReach(Probe, 1500.0, new Dictionary<string, double> { [Home] = 1500.0 }));

            var fix = hearing.FixAt(Home, Probe)!;

            // Word captured at 1500 reaches the centre one delay (say 2 s) later, so the centre's newest fix is 2 s old when it arrives.
            Assert.True(fix.InContact);
            Assert.Equal(1500.0, fix.LastKnownUt);
            // Burning for those 2 s at 10 m/s²: 10 × 2² / 2 = 20 m.
            Assert.Equal(20.0, fix.UncertaintyMAt(1502.0)!.Value, 1);
        }

        private sealed class Telling : ICraftStateHost
        {
            public bool TimelineResetChangedSave => false;

            public void RecordCraftState(string vesselId, CraftState state, double ut)
            {
            }

            public void NoteCraftPresent(string vesselId, double ut)
            {
            }

            public void RecordCraftGone(string vesselId, double ut, CraftEnd end, CrewAtEnd? crew = null)
            {
            }

            public void RecordCraftSighting(string vesselId, CraftSighting sighting, double ut, IReadOnlyDictionary<string, double> lightSeconds)
            {
            }

            public void KeepCraftUntil(string vesselId, double untilUt)
            {
            }

            public Action HearCraftSighting(string vesselId, string centre, Action<CraftSighting> seen) => () => { };

            public Action HearCraftLink(string vesselId, string centre, Action<bool> heard) => () => { };

            public Action<CraftReach>? Reach { get; private set; }

            public Action<CraftState>? State { get; private set; }

            public System.Collections.Generic.IReadOnlyDictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>> MeasuredDelays() =>
                new System.Collections.Generic.Dictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>>();

            public void RecallMeasuredDelays(System.Collections.Generic.IReadOnlyDictionary<string, System.Collections.Generic.IReadOnlyDictionary<string, double>> delays)
            {
            }

            public void RecallCraftReach(string vesselId, string centre, double lastReachedUt, double seconds)
            {
            }

            public double? CraftNewsDueUt(string vesselId) => null;

            public IReadOnlyCollection<string> CraftWhoseEndIsCrossing() => new string[0];

            public CraftEnd? EndOnItsWay(string vesselId, string centre) => null;

            public bool NoRouteOnItsWay(string vesselId, string centre) => false;

            public Action HearCraftReach(string vesselId, string centre, Action<CraftReach> heard)
            {
                Reach = heard;
                return () => { };
            }

            public void RecordCentreReport(string vesselId, CentreReport report, double ut)
            {
            }

            public Action HearCentreReport(string vesselId, string centre, Action<CentreReport> heard) => () => { };

            public Action HearCraftForecast(string vesselId, string centre, Action<CraftForecast> heard) => () => { };

            public void RecordHomeVerdict(string vesselId, HomeVerdict verdict, double ut)
            {
            }

            public Action HearHomeVerdict(string vesselId, string centre, Action<HomeVerdict> heard) => () => { };

            public void RecordCraftRadio(string vesselId, ContactRadio radio, double ut)
            {
            }

            public Action HearCraftRadio(string vesselId, string centre, Action<ContactRadio> heard) => () => { };

            public Action HearCraftState(string vesselId, string centre, Action<CraftState> heard)
            {
                State = heard;
                return () => { };
            }

            public void OnTimelineReset(Action reset)
            {
            }

            public void OnCraftReleased(Action<string> released)
            {
            }
        }
    }
}
